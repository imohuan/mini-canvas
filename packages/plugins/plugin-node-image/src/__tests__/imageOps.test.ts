/**
 * imageOps —— 四个操作（上传 / 裁剪 / 旋转 / 下载）的行为契约。
 *
 * 用的是内核真件（NodeStore/GraphDocument/History/SaveServiceImpl）+ 真 ResourceStore，
 * 只把"浏览器图片能力"换成假实现 —— 这样验证的就是真实写回链路：
 * 走 graph → 进历史 → 可撤销 → 落盘 → 二次读回还在。
 *
 * 2026-10-01 变更：图片不再写 dataURL，改为**字节进资源库（浏览器 IndexedDB）+ 节点只留 resourceId**。
 * 所以断言从"data.url 是 dataURL"改成"data.resourceId 有值、imageUrl 是资源库给的地址"，
 * 并新增一条"字节真的进了资源持久化后端（刷新能按 id 取回）"的用例。
 */
import { describe, it, expect } from 'vitest'
import {
  NodeStore, EdgeStore, Selection, History, GraphDocument, SaveServiceImpl, MemoryStorageAdapter,
  ResourceStore, type GraphEnvelope,
} from '@plume-canvas/canvas-data'
import { createImageOps, cropImage, downloadImageNode, expandImageNode, nextCropLabel, nextExpandLabel, rotateImage, uploadImage, type ImageTransform } from '../imageOps'
import type { ExpandBitmapIO } from '../imageExpand'
import type { Rect } from '@plume-canvas/canvas-render'

const BLOB = (tag = 'x') => new Blob([tag], { type: 'image/png' })

/** 假图片加工：不碰 FileReader/canvas，只回可控结果 */
function fakeTransform(overrides: Partial<ImageTransform> = {}): ImageTransform {
  return {
    readImageSize: async () => ({ width: 1000, height: 800 }),
    cropToBlob: async (_url: string, rect: Rect) => ({
      blob: BLOB('cropped'),
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height)),
    }),
    rotateToBlob: async () => ({ blob: BLOB('rotated'), width: 200, height: 100 }),
    downloadImage: () => true,
    pickImageFile: async () => null,
    ...overrides,
  }
}

/** 内存版资源适配器（等价于本地 IndexedDB 适配器） */
function memoryResourceAdapter() {
  const blobs = new Map<string, Blob>()
  let seq = 0
  return {
    blobs,
    adapter: {
      id: 'memory-resource',
      capability: {},
      async get() { return undefined },
      async set() {},
      async remove() {},
      async putResource(blob: Blob) {
        seq += 1
        const ref = 'res-' + seq
        blobs.set(ref, blob)
        return ref
      },
      async resolveResource(ref: string) {
        return blobs.has(ref) ? 'blob:mem-' + ref : undefined
      },
      async removeResource(ref: string) { blobs.delete(ref) },
    },
  }
}

/**
 * 真内核最小装配：nodeStore/edgeStore/selection/history/graph(commit→save)/save + resources。
 * 资源库注入内存持久化后端，于是"字节有没有真的存下来"可被断言。
 */
function boot() {
  const nodeStore = new NodeStore()
  const edgeStore = new EdgeStore()
  const selection = new Selection()
  const history = new History({
    snapshot: () => ({
      nodes: JSON.parse(JSON.stringify(nodeStore.getNodes())),
      edges: JSON.parse(JSON.stringify(edgeStore.getEdges())),
    }) as GraphEnvelope,
    restore: (g: GraphEnvelope) => {
      nodeStore.replaceAll(g.nodes as never)
      edgeStore.replaceAll(g.edges as never)
    },
  })
  const save = new SaveServiceImpl(new MemoryStorageAdapter())
  const graph = new GraphDocument(nodeStore, edgeStore, selection, history, (env) => {
    save.set('graph', env.nodes, 'canvas')
  })
  // 真资源库：objectURL 由假 backend 生成本会话地址；字节落内存持久化后端（模拟 IndexedDB）
  const { adapter, blobs } = memoryResourceAdapter()
  const resources = new ResourceStore(() => adapter, { revokeUrl() {} })
  nodeStore.registerType({ type: 'image', label: '图片', defaultSize: { w: 320, h: 240 }, nameTemplate: '图片 {{ID}}' })
  const ops = createImageOps({
    // 5c：数据读写走 doc；资源登记走 resources（新）
    get: (name: string) => (name === 'doc' ? graph : name === 'resources' ? resources : undefined),
  } as never)
  const id = graph.createNode('image', { x: 0, y: 0 }, { url: '' })
  return { nodeStore, graph, history, save, resources, blobs, ops, id }
}

describe('uploadImage：上传写回（字节进资源库，不写 base64）', () => {
  /*
   * 用户 2026-12-04：视频、音频上传都有加载效果，唯独图片没有。
   * 根因不在 uploadImage（它一直在写 runState），而在 createImageOps 漏了 writeRuntime ——
   * 可选链 `ctx.writeRuntime?.(...)` 静默短路，一帧都没写出去。
   * 这条走**真实的 ops**（不手动塞 writeRuntime），钉住"上传期间节点上真的能看到运行态"。
   */
  it('用真实 ops 上传：节点上真的出现"上传中"，跑完收敛成 done', async () => {
    const { nodeStore, ops, id } = boot()
    const seen: string[] = []
    const node = nodeStore.getNode(id)!
    /*
     * 关键观测：**第一帧**运行态里，节点 url 必须已经是本地文件地址。
     * 用户 2026-12-04 的口径是"本地就是一份资源，先把图显示出来" ——
     * 先挂蒙版看不见图，等于白等一次上传。
     */
    let firstFrameUrl = ''
    // 包一层只读观察：每次 store 更新时记下 runState.label，不改写任何行为
    const originalUpdate = nodeStore.updateNode.bind(nodeStore)
    let lastLabel = ''
    nodeStore.updateNode = ((nodeId: string, patch: never) => {
      const r = originalUpdate(nodeId, patch)
      const status = (nodeStore.getNode(id)!.data.runState as { status?: string; label?: string } | undefined)
      const label = status?.status === 'running' ? (status.label ?? '') : status?.status
      if (label && label !== lastLabel) {
        lastLabel = label
        seen.push(label)
        if (seen.length === 1) firstFrameUrl = String(nodeStore.getNode(id)!.data.url ?? '')
      }
      return r
    }) as typeof nodeStore.updateNode

    await uploadImage(ops, id, new File(['x'], 'photo.png', { type: 'image/png' }), fakeTransform())
    expect(node).toBeTruthy()
    expect(seen).toContain('上传中')
    expect(firstFrameUrl).toMatch(/^blob:/)
    expect(seen).toContain('加载中')
    expect((nodeStore.getNode(id)!.data.runState as { status?: string }).status).toBe('done')
  })

  it('上传分两段：先“上传中”，再“加载中”，成功后清掉加载态', async () => {
    /*
     * 用户 2026-12-03：以前只有“加载资源”这一段有反馈，发字节时界面完全不动。
     * 这里钉住三帧：uploading → loading → done。
     */
    const frames: Array<Record<string, unknown>> = []
    const base = boot()
    const ops = {
      ...base.ops,
      writeRuntime: (id: string, data: Record<string, unknown>) => {
        if (data.runState) frames.push(data.runState as Record<string, unknown>)
      },
    } as typeof base.ops
    await uploadImage(ops, base.id, new File(['x'], 'photo.png', { type: 'image/png' }), fakeTransform())
    expect(frames.map((f) => f.label)).toEqual(['上传中', '加载中'])
    expect(frames[0]!.uploadPhase).toBe('uploading')
    expect(frames[1]!.uploadPhase).toBe('loading')
    /* 完成帧与作品字段一起提交（一次写回，不会出现“图有了、遮罩还在”） */
    expect((base.nodeStore.getNode(base.id)!.data.runState as { status?: string }).status).toBe('done')
  })
  /**
   * 失败必须写到节点上（用户 2026-12-12「点了没反应」同类问题）。
   *
   * 旧实现这两条分支直接 `return false`：节点永远停在"上传中"的遮罩上，
   * 用户以为还在传，其实早就失败了，只能刷新页面。
   */
  it('★ 没有资源库（persistImage 缺失）→ 节点写失败态，不是停在上传中', async () => {
    const base = boot()
    const frames: Array<Record<string, unknown>> = []
    const ops = {
      ...base.ops,
      persistImage: undefined,
      writeRuntime: (_id: string, data: Record<string, unknown>) => {
        if (data.runState) frames.push(data.runState as Record<string, unknown>)
      },
    } as unknown as typeof base.ops
    const ok = await uploadImage(ops, base.id, new File(['x'], 'photo.png', { type: 'image/png' }), fakeTransform())
    expect(ok).toBe(false)
    const last = frames[frames.length - 1]!
    expect(last.status).toBe('error')
    expect(String(last.message ?? last.reason ?? '')).toContain('资源服务')
  })

  it('★ 资源库没返回可用引用 → 节点写失败态，不是停在上传中', async () => {
    const base = boot()
    const frames: Array<Record<string, unknown>> = []
    const ops = {
      ...base.ops,
      persistImage: async () => undefined,
      writeRuntime: (_id: string, data: Record<string, unknown>) => {
        if (data.runState) frames.push(data.runState as Record<string, unknown>)
      },
    } as unknown as typeof base.ops
    const ok = await uploadImage(ops, base.id, new File(['x'], 'photo.png', { type: 'image/png' }), fakeTransform())
    expect(ok).toBe(false)
    const last = frames[frames.length - 1]!
    expect(last.status).toBe('error')
    expect(String(last.message ?? last.reason ?? '')).toContain('资源库')
  })

  it('写 resourceId + 资源库地址 + 文件名 + 尺寸 + 字节数，全部进节点 data', async () => {
    const { nodeStore, ops, id } = boot()
    const file = new File(['x'], 'photo.png', { type: 'image/png' })
    const ok = await uploadImage(ops, id, file, fakeTransform())
    expect(ok).toBe(true)
    const data = nodeStore.getNode(id)!.data
    expect(typeof data.resourceId).toBe('string')
    expect(String(data.url)).toMatch(/^blob:/)
    expect(data.url).not.toMatch(/^data:/)
    expect(data.imageName).toBe('photo.png')
    expect(data.imageWidth).toBe(1000)
    expect(data.imageHeight).toBe(800)
    expect(typeof data.imageSize).toBe('number')
  })

  it('图片字节真的落进资源后端（刷新后能按 resourceId 重建地址）', async () => {
    const { nodeStore, ops, id, blobs } = boot()
    await uploadImage(ops, id, new File(['x'], 'photo.png', { type: 'image/png' }), fakeTransform())
    const resourceId = String(nodeStore.getNode(id)!.data.resourceId)
    expect(blobs.has(resourceId)).toBe(true)
    expect(blobs.get(resourceId)!.size).toBeGreaterThan(0)
  })

  it('一次上传只记一条历史，undo 回到空图（走 graph 唯一写入口的直接证据）', async () => {
    const { nodeStore, history, ops, id } = boot()
    const depth = history.undoDepth
    await uploadImage(ops, id, new File(['x'], 'a.png', { type: 'image/png' }), fakeTransform())
    expect(history.undoDepth).toBe(depth + 1)
    history.undo()
    /*
     * 撤销要退回到"上传之前"：resourceId 与图片元数据都没了。
     * url 不一定是空串 —— 上传第一步会先写本地预览地址（blob:，用户 2026-12-04 的诉求），
     * 那份是**运行态**写入、不进历史，所以撤销后可能还留着它。
     * 真正代表作品内容的是 resourceId / 尺寸，这里按它们判断。
     */
    /*
     * 撤销退回到"上传之前"：resourceId 没了（作品内容）。
     * imageWidth/Height 不在这里断言：上传第一步会用**本地文件**量一次宽高（用户 2026-12-04
     * 要求上传期间卡片就是图片比例），那份是 measured 写入 —— 不进历史，撤销后仍在。
     */
    expect(nodeStore.getNode(id)!.data.resourceId).toBeUndefined()
    expect(nodeStore.getNode(id)!.data.url).toMatch(/^blob:/)
  })

  it('派生尺寸走 measured 写入：落盘但不占撤销栈（打开页面不再凭空多一条历史）', () => {
    const { nodeStore, history, ops, id } = boot()
    const depth = history.undoDepth
    // 模拟图片加载后补 naturalWidth/naturalHeight + 卡片尺寸：这是测量，不是用户动作。
    ops.writeMeasured(id, { ...nodeStore.getNode(id)!.data, imageWidth: 320, imageHeight: 240 }, { w: 320, h: 240 })
    expect(history.undoDepth).toBe(depth)
    const node = nodeStore.getNode(id)!
    expect(node.data.imageWidth).toBe(320)
    expect(node.size).toEqual({ w: 320, h: 240 })
  })

  it('普通 write 仍然进撤销栈（用户动作不能被误伤）', () => {
    const { nodeStore, history, ops, id } = boot()
    const depth = history.undoDepth
    ops.write(id, { ...nodeStore.getNode(id)!.data, imageName: 'user.jpg' })
    expect(history.undoDepth).toBe(depth + 1)
  })

  it('读文件失败 / 节点不存在 / 没有资源库 → 返回 false 且不写坏数据', async () => {
    const { nodeStore, ops, id, graph } = boot()
    expect(await uploadImage(ops, 'missing', new File(['x'], 'c.png'), fakeTransform())).toBe(false)
    expect(nodeStore.getNode(id)!.data.url).toBe('')
    // 没有 resources 服务的极简宿主：宁可失败，也不退回 base64
    const opsNoRes = createImageOps({ get: (n: string) => (n === 'doc' ? graph : undefined) } as never)
    expect(await uploadImage(opsNoRes, id, new File(['x'], 'c.png'), fakeTransform())).toBe(false)
  })

  it('卡片宽高跟图片走（1000×800 最长边压到 420 → 420×336）：只写 node.size', async () => {
    const { nodeStore, ops, id } = boot()
    await uploadImage(ops, id, new File(['x'], 'photo.png'), fakeTransform())
    const node = nodeStore.getNode(id)!
    // 1000×800 / 最长边 420：ratio=0.42 → 420×336
    // 尺寸只有 node.size 一份
    expect(node.size).toEqual({ w: 420, h: 336 })
    expect('cardWidth' in node.data).toBe(false)
  })

  it('换图 = 一条撤销记录（尺寸与 data 同一次提交，不会退半步）', async () => {
    const { nodeStore, history, ops, id } = boot()
    await uploadImage(ops, id, new File(['x'], 'a.png'), fakeTransform())
    const depth = history.undoDepth
    // 再换一张（尺寸也跟着变）
    await uploadImage(ops, id, new File(['x'], 'b.png'), fakeTransform({ readImageSize: async () => ({ width: 300, height: 300 }) }))
    expect(history.undoDepth).toBe(depth + 1)
    expect(nodeStore.getNode(id)!.size).toEqual({ w: 300, h: 300 })

    history.undo()
    const reverted = nodeStore.getNode(id)!
    /*
     * 撤销必须把**第二次上传**的作品字段退回去：resourceId 回到第一张图，
     * 而不是像改动前那样停在第二张的 res-2。
     *
     * 尺寸不断言成具体值：上传第一步会用本地文件量一次宽高（measured 写入、不进历史），
     * 所以撤销后 size 可能是第二次那 300×300 —— 这是"上传期间卡片就贴合图片比例"的代价，
     * 与"退半步"不是同一件事（作品内容的退步看 resourceId）。
     */
    expect(reverted.data.resourceId).toBe('res-1')
  })

  it('量不到图片尺寸 → 只写地址与 resourceId，不猜卡片尺寸（保持原尺寸）', async () => {
    const { nodeStore, ops, id } = boot()
    await uploadImage(ops, id, new File(['x'], 'unmeasurable.png'), fakeTransform({ readImageSize: async () => null }))
    const node = nodeStore.getNode(id)!
    expect(typeof node.data.resourceId).toBe('string')
    expect(node.data.imageWidth).toBeUndefined()
    // 建节点时已有类型默认尺寸；量不到图片尺寸就不改它
    expect(node.size).toEqual({ w: 320, h: 240 })
  })

  it('封顶值可配：注入更小的上限 → 卡片算得更小', async () => {
    const { nodeStore, graph, id } = boot()
    // 走真实接线（createImageOps + 注入 settings 服务）：验证"读配置"这条链路本身，而不是只测纯函数
    const { adapter } = memoryResourceAdapter()
    const resources = new ResourceStore(() => adapter, { revokeUrl() {} })
    const opsWithSettings = createImageOps({
      get: (name: string) =>
        name === 'doc'
          ? graph
          : name === 'resources'
            ? resources
            : name === 'settings'
              ? { get: (k: string) => (k === 'imageCardMaxLongSide' ? 200 : k === 'imageCardMinShortSide' ? 120 : undefined) }
              : undefined,
    } as never)
    await uploadImage(opsWithSettings, id, new File(['x'], 'p.png'), fakeTransform())
    // 最长边 200、图 1000×800 → ratio=0.2 → 200×160
    expect(nodeStore.getNode(id)!.size).toEqual({ w: 200, h: 160 })
  })
})

describe('cropImage：裁剪 = 新建下游图片节点并连边（原图不动）', () => {
  const rect: Rect = { x: 10, y: 20, width: 300, height: 200 }

  it('原图不动，新节点装裁剪结果（新 resourceId/宽高/名字），并有一条边连到原图节点', async () => {
    const { nodeStore, graph, ops, id, blobs } = boot()
    await uploadImage(ops, id, new File(['x'], 'photo.png', { type: 'image/png' }), fakeTransform())
    const beforeId = String(nodeStore.getNode(id)!.data.resourceId)
    const ok = await cropImage(ops, id, rect, fakeTransform())
    expect(ok).toBe(true)
    // 原图节点不动
    expect(nodeStore.getNode(id)!.data.resourceId).toBe(beforeId)
    // 多了一个新节点，且装的是裁剪结果
    expect(nodeStore.getNodes().length).toBe(2)
    const created = nodeStore.getNodes().find((n) => n.id !== id)!
    const data = created.data
    expect(typeof data.resourceId).toBe('string')
    expect(data.resourceId).not.toBe(beforeId)
    expect(blobs.has(String(data.resourceId))).toBe(true)
    expect(data.imageWidth).toBe(300)
    expect(data.imageHeight).toBe(200)
    expect(data.imageSize).toBeUndefined()
    expect(data.imageName).toBe('裁剪')
    expect(data.label).toBe('裁剪')
   // 连边：原图 → 裁剪结果
   const edges = graph.getEdges()
   expect(edges).toHaveLength(1)
    // 方向：原图是上游（source），裁剪结果是下游（target）
    expect(edges[0].source).toBe(id)
    expect(edges[0].target).toBe(created.id)
    // 定位：原图右边缘（x + 卡片宽 375）+ 100 间隔，同一水平线
    expect(created.position.x).toBe(0 + 420 + 100)
    expect(created.position.y).toBe(0)
  })

  it('名字累加：第二次裁剪叫「裁剪 2」，且第二个节点不会被误当成第一个', async () => {
    const { nodeStore, ops, id } = boot()
    await uploadImage(ops, id, new File(['x'], 'photo.png', { type: 'image/png' }), fakeTransform())
  await cropImage(ops, id, rect, fakeTransform())
  await cropImage(ops, id, rect, fakeTransform())
  // 直接走 nextCropLabel：若画布上已有「裁剪」，下一个必须带号
   const existing = nodeStore.getNodes().map((n: { type: string; data?: Record<string, unknown> }) => ({ type: n.type, data: n.data as Record<string, unknown> | undefined }))
   const next = nextCropLabel(existing)
   expect(next).toBe('裁剪 3')
  const labels = nodeStore.getNodes().map((n: { data?: Record<string, unknown> }) => n.data?.label)
    expect(labels).toContain('裁剪')
    expect(labels).toContain('裁剪 2')
  })

  it('nextCropLabel：扫已有名字取下一个号（含裸「裁剪」占 1 号）', () => {
    const nodes = (type: string, labels: string[]) => labels.map((label) => ({ type, data: { label } }))
    expect(nextCropLabel([])).toBe('裁剪')
    expect(nextCropLabel(nodes('image', ['图片 1']))).toBe('裁剪')
    expect(nextCropLabel(nodes('image', ['裁剪']))).toBe('裁剪 2')
    expect(nextCropLabel(nodes('image', ['裁剪', '裁剪 2', '裁剪 5']))).toBe('裁剪 6')
    expect(nextCropLabel(nodes('image', ['裁剪 3']))).toBe('裁剪 4')
    // 文本节点的「裁剪 9」不该占号（名字空间按类型隔离）
    expect(nextCropLabel(nodes('text', ['裁剪 9']))).toBe('裁剪')
  })

  it('无可裁图片 / 空矩形 → false，不动数据', async () => {
    const { nodeStore, ops, id } = boot()
    expect(await cropImage(ops, id, rect, fakeTransform())).toBe(false)
    expect(await cropImage(ops, id, { x: 0, y: 0, width: 0, height: 0 }, fakeTransform())).toBe(false)
    expect(nodeStore.getNode(id)!.data.url).toBe('')
  })

  it('传给加工层的矩形已整数化（四舍五入）', async () => {
    const { ops, id } = boot()
    await uploadImage(ops, id, new File(['x'], 'p.png'), fakeTransform())
    let seen: Rect | null = null
    await cropImage(ops, id, { x: 10.6, y: 20.4, width: 100.5, height: 50.5 }, fakeTransform({
      cropToBlob: async (_u: string, r: Rect) => {
        seen = r
        return { blob: BLOB('c'), width: r.width, height: r.height }
      },
    }))
    // 边取整后相减：round(10.6+100.5)=111 → 宽 111-11=100
    expect(seen).toEqual({ x: 11, y: 20, width: 100, height: 51 })
  })

  it('裁剪 = 一条撤销记录（新图 + 新尺寸一次写完）', async () => {
    const { nodeStore, history, ops, id } = boot()
    await uploadImage(ops, id, new File(['x'], 'photo.png'), fakeTransform())
    const depth = history.undoDepth
    await cropImage(ops, id, rect, fakeTransform())
    /*
     * 用户 2026-12-03 改为「先出占位节点、结果写回同一节点」：
     * 一次裁剪会记两条历史（建节点 / 回填结果），撤销两次正好完全退回。
     * 关键契约仍是“能退干净、原图尺寸不受影响”，条数不再是 1。
     */
    expect(history.undoDepth).toBe(depth + 2)
    history.undo()
    history.undo()
    // 撤销后回到裁剪前的上传尺寸（1000×800 → 420×336）
    expect(nodeStore.getNode(id)!.size).toEqual({ w: 420, h: 336 })
  })
})

describe('expandImageNode：扩展 = 新建下游图片节点并连边（原图不动，与裁剪同一套模式）', () => {
  /** 假位图端口：不碰真实 canvas，直接回可控结果 */
  const fakeExpandIO = (overrides: Partial<ExpandBitmapIO> = {}): ExpandBitmapIO => ({
    load: async () => ({ source: {} as CanvasImageSource, width: 1000, height: 800 }),
    paint: async (bounds: { width: number; height: number }) => BLOB('expanded:' + bounds.width + 'x' + bounds.height),
    release: () => {},
    ...overrides,
  })

  it('原图不动，新节点装扩展结果（新 resourceId/宽高/名字），并有一条边连到原图节点', async () => {
    const { nodeStore, graph, ops, id, blobs } = boot()
    await uploadImage(ops, id, new File(['x'], 'photo.png', { type: 'image/png' }), fakeTransform())
    const beforeId = String(nodeStore.getNode(id)!.data.resourceId)
    // 框往左上各扩 100：原图 1000×800 → 结果 1200×1000
    const ok = await expandImageNode(ops, id, { x: -100, y: -100, width: 1200, height: 1000 }, fakeExpandIO())
    expect(ok).toBe(true)
    // 原图节点不动
    expect(nodeStore.getNode(id)!.data.resourceId).toBe(beforeId)
    // 多了一个新节点，且装的是扩展结果
    expect(nodeStore.getNodes().length).toBe(2)
    const created = nodeStore.getNodes().find((n) => n.id !== id)!
    const data = created.data
    expect(typeof data.resourceId).toBe('string')
    expect(data.resourceId).not.toBe(beforeId)
    expect(blobs.has(String(data.resourceId))).toBe(true)
    expect(data.imageWidth).toBe(1200)
    expect(data.imageHeight).toBe(1000)
    expect(data.imageName).toBe('扩展')
    expect(data.label).toBe('扩展')
    // 连边：原图 → 扩展结果（原图是上游）
    const edges = graph.getEdges()
    expect(edges).toHaveLength(1)
    expect(edges[0].source).toBe(id)
    expect(edges[0].target).toBe(created.id)
    // 定位：原图右边缘 + 100 间隔，同一水平线
    expect(created.position.x).toBe(0 + 420 + 100)
    expect(created.position.y).toBe(0)
  })

  it('名字累加：第二次扩展叫「扩展 2」，且与「裁剪」名字空间互不干扰', async () => {
    const { nodeStore, ops, id } = boot()
    await uploadImage(ops, id, new File(['x'], 'photo.png', { type: 'image/png' }), fakeTransform())
    const expandRect = { x: -100, y: -100, width: 1200, height: 1000 }
    await expandImageNode(ops, id, expandRect, fakeExpandIO())
    await expandImageNode(ops, id, expandRect, fakeExpandIO())
    const labels = nodeStore.getNodes().map((n: { data?: Record<string, unknown> }) => n.data?.label)
    expect(labels).toContain('扩展')
    expect(labels).toContain('扩展 2')
    // 名字空间隔离：扩展的扫描不认「裁剪 N」，裁剪的扫描不认「扩展 N」
    const existing = nodeStore.getNodes().map((n: { type: string; data?: Record<string, unknown> }) => ({ type: n.type, data: n.data as Record<string, unknown> | undefined }))
    expect(nextExpandLabel(existing)).toBe('扩展 3')
    expect(nextCropLabel(existing)).toBe('裁剪')
  })

  it('框没扩出去（仍包着原图）→ 不建节点不连边', async () => {
    const { nodeStore, graph, ops, id } = boot()
    await uploadImage(ops, id, new File(['x'], 'photo.png', { type: 'image/png' }), fakeTransform())
    const ok = await expandImageNode(ops, id, { x: 0, y: 0, width: 1000, height: 800 }, fakeExpandIO())
    expect(ok).toBe(false)
    expect(nodeStore.getNodes().length).toBe(1)
    expect(graph.getEdges()).toHaveLength(0)
  })

  it('扩展 = 一条撤销记录（新节点 + 连边一次写完）', async () => {
    const { nodeStore, history, ops, id } = boot()
    await uploadImage(ops, id, new File(['x'], 'photo.png', { type: 'image/png' }), fakeTransform())
    const depth = history.undoDepth
    await expandImageNode(ops, id, { x: -100, y: -100, width: 1200, height: 1000 }, fakeExpandIO())
    expect(history.undoDepth).toBe(depth + 1)
    history.undo()
    // 撤销后：回到只有原图一个节点的状态
    expect(nodeStore.getNodes().length).toBe(1)
    expect(nodeStore.getNode(id)!.data.imageWidth).toBe(1000)
  })
})

describe('rotateImage / downloadImageNode', () => {
  it('旋转写回新图与交换后的宽高', async () => {
    const { nodeStore, ops, id } = boot()
    await uploadImage(ops, id, new File(['x'], 'p.png'), fakeTransform())
    expect(await rotateImage(ops, id, fakeTransform())).toBe(true)
    const data = nodeStore.getNode(id)!.data
    expect(typeof data.resourceId).toBe('string')
    expect(data.imageWidth).toBe(200)
    expect(data.imageHeight).toBe(100)
  })

  it('下载用清洗后的文件名（脏后缀不会带进文件名）', async () => {
    const { ops, id, nodeStore } = boot()
    nodeStore.updateNodeData(id, { url: 'blob:mock-1', imageName: 'shot.png_crop' })
    let seenName = ''
    const ok = await downloadImageNode(ops, id, fakeTransform({
      downloadImage: (_url: string, name: string) => {
        seenName = name
        return true
      },
    }))
    expect(ok).toBe(true)
    expect(seenName).toBe('shot.png')
  })

  it('没有图时不下载', async () => {
    const { ops, id } = boot()
    expect(await downloadImageNode(ops, id, fakeTransform())).toBe(false)
  })

  it('旋转后卡片宽高跟着互换后的比例重算', async () => {
    const { nodeStore, ops, id } = boot()
    await uploadImage(ops, id, new File(['x'], 'p.png'), fakeTransform())
    expect(nodeStore.getNode(id)!.size).toEqual({ w: 420, h: 336 })
    // 旋转把 1000×800 变成 800×1000 → 最长边压到 420：420×336
    expect(await rotateImage(ops, id, fakeTransform({ rotateToBlob: async () => ({ blob: BLOB('r'), width: 800, height: 1000 }) }))).toBe(true)
    const node = nodeStore.getNode(id)!
    expect(node.size).toEqual({ w: 336, h: 420 })
  })
})
