/**
 * canvases 路由 —— 画布文件夹的 HTTP 面。
 *
 * 契约：
 *   GET  /api/canvases                        → { ok, canvases: string[] }
 *   GET  /api/canvases/:id                    → { ok, nodes, edges, view }
 *   PUT  /api/canvases/:id                    ← { nodes, edges }（整包保存）
 *   PUT  /api/canvases/:id/view               ← { x, y, zoom }
 *   POST /api/canvases/:id/resources          ← 原始字节（?name= 给扩展名）
 *                                               → { ok, url, hashName, size }
 *                                               url 是**同源 URL**（/api/canvases/<id>/resources/<hash>），
 *                                               直接就能写进节点 data.url
 *   GET  /api/canvases/:id/resources/:name    → 字节
 *
 * 与增量口的分工（两条都要）：
 *   - 整包 PUT 表达「以这份为准」（用户删光节点 / 恢复历史 / 导入画布），
 *     增量口表达不出「删掉你没提到的那些」；
 *   - 增量口 POST /api/canvas/nodes | /api/canvas/edges 表达「我只改这些」，
 *     让网页端与 AI 并发写同一张画布时都不被对方整个盖掉。
 * 两者都收进 CanvasDocument 的同一把写锁，所以混着用也安全。
 */
import { Hono } from 'hono'
import { DEFAULT_CANVAS_ID, isSafeCanvasId, isVirtualCanvasId } from '../store/canvasPaths.js'
import type { CanvasStore } from '../store/canvasStore.js'
import { isSafeResourceName, isSafeSlotId, isSlotName, type CanvasResourceStore } from '../store/canvasResources.js'
import type { CanvasDocument } from '../mcp/canvasDoc.js'
import { mimeFromName } from '../store/mime.js'
import { maxUploadBytes, readBodyLimited, uploadErrorBody } from '../uploads.js'
import { inlineAssetHeaders } from '../inlineAsset.js'
import { normalizeVariantOptions, renderImageVariant, variantCacheKey } from '../media/imageVariant.js'
import { VariantCache } from '../media/variantCache.js'

export function canvasesRoutes(
  store: CanvasStore,
  resources: CanvasResourceStore,
  doc: CanvasDocument,
  /**
   * 按画布 id 取该画布的文档（多画布）。
   *
   * **不传 = 只服务默认画布**（老宿主 / 旧测试）：此时对别的 id 一律 404，
   * 而不是静默写进默认画布 —— 那正是 2026-10-14 真机踩到的坑：
   * `PUT /api/canvases/<别的画布>` 被当成了「写 default」，把用户那张默认画布整份覆盖掉。
   */
  docForCanvas?: (canvasId: string) => CanvasDocument | undefined,
  /**
   * 资源上传的额外放行判定（可选）。
   *
   * 任务脚本（`plugin-node-ui` 的子进程）写产物就是走这条路由；子进程拿不到管理令牌，
   * 也不该拿。所以由宿主注入一个「只允许写本节点槽位」的判定：看 `x-task-token`，
   * 校验它是否等于本节点脚本执行令牌，并且请求必须带 `slot`。
   * 不传 = 不额外放行（行为与旧版一致）。
   */
  allowTaskUpload?: (input: { token: string | undefined; canvasId: string; slot: string | undefined }) => boolean,
): Hono {
  const app = new Hono()
  const variantCache = new VariantCache(resources.dataRoot())

  /** 这个请求该动哪张画布：能取到文档就写它，取不到一律 404（绝不回落默认画布） */
  function docOf(id: string): CanvasDocument | undefined {
    if (id === DEFAULT_CANVAS_ID) return doc
    return docForCanvas?.(id)
  }

  app.get('/api/canvases', async (c) => c.json({ ok: true, canvases: await store.list() }))

  app.get('/api/canvases/:id', async (c) => {
    const id = c.req.param('id')
    if (!isSafeCanvasId(id)) return c.json({ ok: false, error: '非法画布 id' }, 400)
    // nodes / edges / revision 来自**同一次** canvas.json 读取，不能拼缓存或分两次读。
    const data = (await store.readCanvas(id)) ?? { nodes: [], edges: [] }
    const view = (await store.readView(id)) ?? null
    return c.json({ ok: true, nodes: data.nodes, edges: data.edges, view, revision: data.revision ?? 0 })
  })

  /**
   * 只读图版本 —— 前端定时核对（“ping”）用。
   *
   * 为什么要单开一个小接口：正常没事时只需要一个整数，不能为了判断“有没有变”
   * 把整张画布（可能含几十张图的引用）搬一遍。
   * 画布不存在返回 404，**不要**用 revision 0 冒充空画布。
   */
  app.get('/api/canvases/:id/revision', async (c) => {
    const id = c.req.param('id')
    if (!isSafeCanvasId(id)) return c.json({ ok: false, error: '非法画布 id' }, 400)
    const data = await store.readCanvas(id)
    if (!data) return c.json({ ok: false, error: '画布不存在' }, 404)
    c.header('cache-control', 'no-store')
    return c.json({ ok: true, canvasId: id, revision: data.revision ?? 0 })
  })

  app.put('/api/canvases/:id', async (c) => {
    const id = c.req.param('id')
    if (!isSafeCanvasId(id)) return c.json({ ok: false, error: '非法画布 id' }, 400)
    // 虚拟画布（canvas_fn_call 的探针画布）不归用户管：整包写会把它清空，
    // 正在跑的脚本回写产物就全丢了。列表里已过滤，这里挡的是直接打 API 的写。
    if (isVirtualCanvasId(id)) return c.json({ ok: false, error: '虚拟画布不可写' }, 400)
    const body = await readJsonBody(c)
    if (!body.ok) return body.res
    const { nodes, edges } = body.value
    // ★ 必须用 **:id 对应的那份文档**，不能固定用默认画布那份：
    //   固定用 doc 等于「无论请求哪张画布，都写进 default」—— 实测把用户默认画布整份覆盖。
    const target = docOf(id)
    if (!target) return c.json({ ok: false, error: '画布不存在' }, 404)
    // 走 doc 的写锁（与增量口、AI 的写共用同一把锁）
    await target.replaceAll(nodes, edges)
    return c.json({ ok: true })
  })

  app.put('/api/canvases/:id/view', async (c) => {
    const id = c.req.param('id')
    if (!isSafeCanvasId(id)) return c.json({ ok: false, error: '非法画布 id' }, 400)
    let view: unknown
    try {
      view = await c.req.json()
    } catch {
      return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    }
    const target = docOf(id)
    if (!target) return c.json({ ok: false, error: '画布不存在' }, 404)
    await target.writeView(view)
    return c.json({ ok: true })
  })

  app.post('/api/canvases/:id/resources', async (c) => {
    const id = c.req.param('id')
    if (!isSafeCanvasId(id)) return c.json({ ok: false, error: '非法画布 id' }, 400)
    /*
     * 两层放行，缺一不可：
     *   ① 中间件：管理令牌（页面上传）或「脚本令牌预检」（子进程产物）；
     *   ② 这里：如果是靠脚本令牌进来的，必须**确实带 slot**，且令牌对该 canvas+slot 有效。
     * 只有 ① 没有 ② 的话，脚本令牌就能拿来往任意资源目录塞文件（它本来只该写自己那一格）。
     */
    const slotParam = c.req.query('slot')
    const taskToken = c.req.header('x-task-token')
    if (taskToken !== undefined && taskToken !== '') {
      const ok = typeof slotParam === 'string' && slotParam !== '' &&
        allowTaskUpload?.({ token: taskToken, canvasId: id, slot: slotParam }) === true
      if (!ok) return c.json({ ok: false, error: '任务令牌无效，或没有绑定到这个节点的槽位' }, 403)
    }
    const read = await readBodyLimited(
      { header: (n) => c.req.header(n), arrayBuffer: () => c.req.arrayBuffer(), stream: c.req.raw.body },
      maxUploadBytes(),
    )
    if (!read.ok) {
      const e = uploadErrorBody(read)
      return c.json(e.body, e.status)
    }
    const bytes = read.bytes
    const name = c.req.query('name') ?? ''
    const dot = name.lastIndexOf('.')
    const ext = dot >= 0 ? name.slice(dot) : ''
    // 槽位上传：`?slot=<槽位id>` —— 固定命名、原地覆盖（可视化节点的输出走这条）。
    // 不传 slot 就是老行为（内容寻址、只新增）。
    const slot = c.req.query('slot')
    if (slot !== undefined && slot !== '') {
      if (!isSafeSlotId(slot)) return c.json({ ok: false, error: '非法槽位 id' }, 400)
      const saved = await resources.saveSlot(id, slot, bytes, ext)
      return c.json({ ok: true, ...saved })
    }
    const saved = await resources.save(id, bytes, ext)
    return c.json({ ok: true, ...saved })
  })

  app.get('/api/canvases/:id/resources/:name', async (c) => {
    const { id, name } = c.req.param()
    if (!isSafeCanvasId(id) || !isSafeResourceName(name)) {
      return c.json({ ok: false, error: '非法路径' }, 400)
    }
    const stat = await resources.stat?.(id, name)
    const displayVariant = c.req.query('variant') === 'display'

    if (displayVariant && stat) {
      const opts = normalizeVariantOptions({
        max: c.req.query('max'),
        q: c.req.query('q'),
        format: c.req.query('format'),
      })
      const cacheName =
        variantCacheKey({
          canvasId: id,
          sourceName: name,
          sourceSize: stat.size,
          sourceMtimeMs: stat.mtimeMs,
          maxSide: opts.maxSide,
          quality: opts.quality,
          format: opts.format,
        }) +
        '.' +
        opts.format
      const etag = '"v-' + cacheName + '"'
      const cacheControl = isSlotName(name)
        ? 'private, max-age=0, must-revalidate'
        : 'public, max-age=31536000, immutable'
      const inm = c.req.header('if-none-match')
      const notModified =
        !!inm && inm.split(',').map((v) => v.trim()).some((v) => v === '*' || v === etag)
      if (notModified) return c.body(null, 304, { etag, 'cache-control': cacheControl })

      const cached = await variantCache.read(id, cacheName)
      if (cached) {
        return c.body(cached, 200, {
          ...inlineAssetHeaders(opts.format === 'jpeg' ? 'image/jpeg' : 'image/' + opts.format),
          etag,
          'cache-control': cacheControl,
        })
      }

      const source = await resources.read(id, name)
      if (!source) return c.json({ ok: false, error: '资源不存在' }, 404)
      const variant = await renderImageVariant(source, opts)
      if (variant) {
        await variantCache.write(id, cacheName, variant.bytes)
        return c.body(variant.bytes, 200, {
          ...inlineAssetHeaders(variant.mime),
          etag,
          'cache-control': cacheControl,
        })
      }
      // sharp 不支持的格式（GIF/SVG/AVIF）或超大图：回退原图，不显示破图。
      return c.body(source, 200, {
        ...inlineAssetHeaders(mimeFromName(name)),
        'x-variant-fallback': '1',
        ...(stat ? { 'last-modified': new Date(stat.mtimeMs).toUTCString() } : {}),
        'cache-control': isSlotName(name)
          ? 'private, max-age=0, must-revalidate'
          : 'public, max-age=31536000, immutable',
      })
    }

    const bytes = await resources.read(id, name)
    if (!bytes) return c.json({ ok: false, error: '资源不存在' }, 404)
    /*
     * 校验头（用户 2026-12-03：同一张缩略图被反复下载）。
     *
     * 内容寻址（hash）的名字本身就是内容摘要，可以直接拿它当 ETag；
     * 槽位（slot-）内容会变，用「长度 + 修改时间」做弱校验 —— 覆盖写之后必然变，
     * 浏览器就会重新取，不会拿旧图；没变则回 304，省掉整份字节。
     */
    const etag = isSlotName(name)
      ? (stat ? '"slot-' + bytes.byteLength + '-' + Math.round(stat.mtimeMs) + '"' : undefined)
      : '"' + name.replace(/[^A-Za-z0-9._-]/g, '') + '-' + bytes.byteLength + '"'
    const inm = c.req.header('if-none-match')
    function notModified(): boolean {
      if (!etag) return false
      if (!inm) return false
      // If-None-Match 允许逗号分隔多个值，也允许星号
      return inm.split(',').map((v) => v.trim()).some((v) => v === '*' || v === etag)
    }
    if (notModified()) {
      return c.body(null, 304, {
        etag: etag as string,
        'cache-control': isSlotName(name) ? 'private, max-age=0, must-revalidate' : 'public, max-age=31536000, immutable',
      })
    }
    return c.body(bytes, 200, {
      ...inlineAssetHeaders(mimeFromName(name)),
      ...(etag ? { etag } : {}),
      ...(stat ? { 'last-modified': new Date(stat.mtimeMs).toUTCString() } : {}),
      // 缓存策略按命名形态分流：
      //  · 内容寻址（hash）：地址与字节绑定，内容一变地址就变 → 可安全长缓存；
      //  · 覆盖槽位（slot-）：**地址不变而内容会变** → 必须禁缓存，否则一直给旧图
      //    （用户画一笔、下游看到的还是上一张，且刷新也不变 —— 最难查的那种）。
      //    但“no-store”会让同一张缩略图在拖动/缩放时每一帧都重下发（用户 2026-12-03
      //    抓到 vthumb 被反复请求）。折中：允许短时私有缓存 + 每次都要跟服务端确认
      //    （ETag/Last-Modified 由静态层补；内容一变 E-Tag 就变），既是新鲜的，又不会重复搬字节。
      'cache-control': isSlotName(name)
        ? 'private, max-age=0, must-revalidate'
        : 'public, max-age=31536000, immutable',
    })
  })

  return app
}

/** 读 body 并校验成 { nodes, edges }；不合法时回一个 400 响应 */
async function readJsonBody(
  c: { req: { json: () => Promise<unknown> } },
): Promise<{ ok: true; value: { nodes: unknown[]; edges: unknown[] } } | { ok: false; res: Response }> {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return { ok: false, res: Response.json({ ok: false, error: 'body 不是合法 JSON' }, { status: 400 }) }
  }
  // 必须**明确给出** nodes（数组）：缺字段就当成写错了 —— 否则 `{nope:1}` 会被默默当成
  // 「把画布清空」，一次拼错就抹掉整张画布。宁可 400 说清楚。
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray((body as { nodes?: unknown }).nodes)) {
    return {
      ok: false,
      res: Response.json({ ok: false, error: 'body 必须是对象 { nodes: [], edges: [] }（nodes 必给且为数组）' }, { status: 400 }),
    }
  }
  const obj = body as { nodes: unknown[]; edges?: unknown }
  return { ok: true, value: { nodes: obj.nodes, edges: Array.isArray(obj.edges) ? obj.edges : [] } }
}
