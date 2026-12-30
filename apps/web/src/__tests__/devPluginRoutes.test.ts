/**
 * dev 插件路由守卫 —— 锁住「ui 单独起 dev 时，宿主也要能装到外部插件」。
 *
 * 背景（真实踩到）：生产形态下 /plugin-manifest.json 由 cloud-server 提供，应用冷启动靠它
 * 装载后台客户端 plugin-cloud-client。而在 dev（vite :5288）里只有 /plugin-catalog.json 与
 * /plugins/**，缺这条清单 —— 请求回落到 index.html，宿主把 HTML 当 JSON 解析失败 → 拿到空清单
 * → **云端客户端永远装不上**，表现为「改了前端看到的是连不上后台的画布」，只能整包重来。
 *
 * 这类"路由少了一条"的缺陷靠肉眼看代码守不住（缺的是一条 anyone 都不会碰的路径），
 * 所以把口径钉成测试：dev 的清单判定必须与 cloud-server 的 buildManifest 一致
 * （只收非自带、且是 ESM 的产物；自带件与 UMD 产物都不进）。
 */
import { describe, it, expect } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error -- 本包 vite 插件是 .mjs（无类型声明）；这里按它的真实运行时口径断言
import { buildCatalog, buildManifest, catalogPlugin } from '../../catalogPlugin.mjs'

/** catalogPlugin.mjs 的清单条目（无类型声明，这里按实际形状收口） */
interface ManifestEntry {
  id: string
  url: string
}

interface CatalogEntry {
  id: string
  name: string
  url: string
  format?: string
  globalName?: string
  builtin?: boolean
}

const here = dirname(fileURLToPath(import.meta.url))
const PLUGINS_DIR = resolve(here, '../../../../packages/plugins')

/** 起一个只收中间件的假 dev server，返回"请求 → 响应"的探针 */
function probe(pluginsDir: string) {
  const plugin = catalogPlugin({ pluginsDir })
  let handler: ((req: unknown, res: unknown, next: () => void) => void) | undefined
  const server = {
    middlewares: { use: (fn: typeof handler) => { handler = fn } },
  }
  plugin.configureServer(server as never)

  return function request(url: string): Promise<{ status: number; type?: string; body: string; fellThrough: boolean }> {
    return new Promise((done) => {
      const headers: Record<string, string> = {}
      let status = 200
      let body = ''
      const res = {
        setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v },
        set statusCode(v: number) { status = v },
        get statusCode() { return status },
        end: (chunk?: unknown) => { if (chunk !== undefined) body = String(chunk); done({ status, type: headers['content-type'], body, fellThrough: false }) },
      }
      handler?.({ url }, res, () => done({ status, type: headers['content-type'], body, fellThrough: true }))
    })
  }
}

describe('dev 插件路由（apps/web 的 catalogPlugin）', () => {
  it('清单只收非自带、且是 ESM 的产物（与 cloud-server 的 buildManifest 同口径）', async () => {
    const entries = (await buildManifest(PLUGINS_DIR)) as ManifestEntry[]
    const ids = entries.map((e) => e.id)

    // 后台客户端必须在内：它是"dev 也能连后台"的唯一入口，少它这条链就断
    expect(ids).toContain('plugin-cloud-client')

    // 自带件不进外部清单：它们由应用源码冷启动装配，产物多 external 掉 @plume-canvas/*，
    // 走 data: URL 装会在浏览器里直接炸（"Failed to resolve module specifier"）
    expect(ids).not.toContain('plugin-node-text')
    expect(ids).not.toContain('plugin-theme-components')
    expect(ids).not.toContain('plugin-theme-canvas')

    // UMD 产物不进：没有顶层 export，靠 <script> 全局注入，data: URL 加载必失败。
    // 样例用**仍是可装卸**的插件（align-guide 未改自带）—— 早前这里是 multi-select，
    // 它 2026-10-12 改成自带件后，这条断言即便成立也不再是"UMD 被拒"的证据了。
    expect(ids).not.toContain('plugin-align-guide')
    // hot-reload 的 dist 里同时有 web.js（UMD 前端）与 server.js（ESM 后台半）：
    // 按 plume.web.entry 取前端入口后，manifest（只收 ESM）不该把它列进来。
    expect(ids).not.toContain('plugin-hot-reload')

    // 每条都得带一个同源产物地址，宿主才能 fetch 到
    for (const e of entries) {
      expect(e.url.startsWith('/plugins/'), e.id + ' 的地址不是 /plugins/ 下').toBe(true)
    }
    // 入口解析：按 plume.web.entry 选中 dist 里的前端产物，URL 按 dist 内相对路径拼
    // （与 cloud-server 的 buildManifest 同一实现）
    expect(entries.find((e) => e.id === 'plugin-cloud-client')?.url).toBe(
      '/plugins/plugin-cloud-client/plugin-cloud-client.js',
    )
  })

  it('GET /plugin-manifest.json 直接回清单 JSON（不回落到 index.html）', async () => {
    const request = probe(PLUGINS_DIR)
    const res = await request('/plugin-manifest.json')

    expect(res.fellThrough, '这条请求必须被本插件接管，否则 dev 下会被 SPA 回落吃掉').toBe(false)
    expect(res.type).toContain('application/json')
    const parsed = JSON.parse(res.body) as { plugins: Array<{ id: string; url: string }> }
    expect(Array.isArray(parsed.plugins)).toBe(true)
    expect(parsed.plugins.map((p) => p.id)).toContain('plugin-cloud-client')
  })

  it('带查询串也认（宿主可能加时间戳破缓存）', async () => {
    const request = probe(PLUGINS_DIR)
    const res = await request('/plugin-manifest.json?t=123')
    expect(res.fellThrough).toBe(false)
    expect(res.type).toContain('application/json')
  })

  it('cdn/其它路径不被劫持（照常交给后续中间件）', async () => {
    const request = probe(PLUGINS_DIR)
    expect((await request('/src/main.ts')).fellThrough).toBe(true)
    expect((await request('/api/kv/config')).fellThrough).toBe(true)
  })
})

describe('dev 插件管理清单（buildCatalog，与 server catalog.ts 同口径）', () => {
  it('按 plume.web.entry 取前端入口：hot-reload 取 web.js，而不是排序第一的 server.js', async () => {
    const c = (await buildCatalog(PLUGINS_DIR)) as { plugins: CatalogEntry[]; skipped: Array<{ file: string }> }
    const hot = c.plugins.find((p) => p.id === 'plugin-hot-reload')
    expect(hot, 'plugin-hot-reload 不在 dev 清单里').toBeTruthy()
    expect(hot!.url).toBe('/plugins/plugin-hot-reload/dist/web.js')
    expect(hot!.format).toBe('umd')
    expect(hot!.globalName).toBe('PlumePluginHotReload')
  })

  it('自带归属跟随 server BUILTIN_PLUGINS：shortcut-manager / cursor-effect / cloud-client 都是 builtin', async () => {
    const c = (await buildCatalog(PLUGINS_DIR)) as { plugins: CatalogEntry[] }
    const byId = new Map(c.plugins.map((p) => [p.id, p]))
    expect(byId.get('plugin-shortcut-manager')?.builtin).toBe(true)
    expect(byId.get('plugin-cursor-effect')?.builtin).toBe(true)
    expect(byId.get('plugin-cloud-client')?.builtin).toBe(true)
    // 自带件也按声明的 plume.web.entry 给出产物地址（与 server catalog 同一套规则；面板对自带件只读展示）
    expect(byId.get('plugin-cursor-effect')?.url).toBe(
      '/plugins/plugin-cursor-effect/dist/plugin-cursor-effect.js',
    )
    // 可装卸件仍带按 web.entry 拼出的产物地址
    const ext = byId.get('plugin-align-guide')
    expect(ext?.builtin).toBeUndefined()
    expect(ext?.url).toBe('/plugins/plugin-align-guide/dist/plugin-align-guide.js')
  })

  it('没有 plume.web.entry 的包被跳过并给出原因', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'plume-catalog-'))
    try {
      const pkgDir = join(dir, 'plugin-no-entry')
      await mkdir(pkgDir)
      await writeFile(
        join(pkgDir, 'package.json'),
        JSON.stringify({ name: '@plume-canvas/plugin-no-entry', version: '1.0.0' }),
        'utf8',
      )
      const c = (await buildCatalog(dir)) as { plugins: CatalogEntry[]; skipped: Array<{ file: string; reason: string }> }
      expect(c.plugins).toEqual([])
      expect(c.skipped).toHaveLength(1)
      expect(c.skipped[0]!.file).toBe('plugin-no-entry')
      expect(c.skipped[0]!.reason).toContain('plume.web.entry')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('GET /plugin-catalog.json 直接回清单 JSON', async () => {
    const request = probe(PLUGINS_DIR)
    const res = await request('/plugin-catalog.json')
    expect(res.fellThrough, '这条请求必须被本插件接管').toBe(false)
    expect(res.type).toContain('application/json')
    const parsed = JSON.parse(res.body) as { plugins: CatalogEntry[] }
    expect(parsed.plugins.some((p) => p.id === 'plugin-cursor-effect' && p.builtin === true)).toBe(true)
  })

  it('产物路由同时认 /plugins/<pkg>/dist/<file> 与旧的扁平 /plugins/<pkg>/<file>', async () => {
    const request = probe(PLUGINS_DIR)
    const a = await request('/plugins/plugin-hot-reload/dist/web.js')
    expect(a.status).toBe(200)
    expect(a.body.length).toBeGreaterThan(0)
    const b = await request('/plugins/plugin-hot-reload/web.js')
    expect(b.status).toBe(200)
    expect(b.body).toBe(a.body)
  })
})
