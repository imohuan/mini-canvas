/**
 * NPM 镜像路由：设置页增删改查 / 选择当前镜像，以及切换后下载请求真的换到新镜像。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import type { Hono } from 'hono'
import { createServerFramework } from '../serverFramework/index.js'
import { createNpmPluginsRoutes } from '../routes/npmPlugins.js'
import { createNpmMirrorStore, DEFAULT_ACTIVE_MIRROR_ID, DEFAULT_NPM_MIRRORS } from '../npm/mirrorStore.js'

let dir: string
let pluginsDir: string

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-mirror-route-'))
  pluginsDir = path.join(dir, 'plugins')
  await fs.mkdir(pluginsDir, { recursive: true })
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

async function startRegistry(readme: string): Promise<{ url: string; hits: string[]; close(): void }> {
  const hits: string[] = []
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? '')
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({
      name: '@plume-canvas/plugin-demo',
      'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { version: '1.0.0', dist: { tarball: 'http://127.0.0.1:1/x.tgz' }, plume: { pluginName: 'demo', web: { entry: 'dist/web.js' } } } },
      time: { '1.0.0': '2026-01-01T00:00:00.000Z' },
      readme,
    }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  return { url: 'http://127.0.0.1:' + port, hits, close: () => server.close() }
}

async function boot(mirrorFile: string): Promise<{ host: ReturnType<typeof createServerFramework>; app: Hono }> {
  const routes = createNpmPluginsRoutes({
    pluginsDir,
    mirrors: createNpmMirrorStore(mirrorFile),
    recordFile: path.join(dir, '.npm-installed.json'),
    scopeAllowlist: ['@plume-canvas/'],
  })
  const host = createServerFramework({ root: dir })
  host.ctx.routes.adopt(routes)
  await host.start()
  return { host, app: host.app }
}

const call = (app: Hono, p: string, method = 'GET', body?: unknown) =>
  app.fetch(new Request('http://x' + p, {
    method,
    ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  }))
const j = async (r: Response) => (await r.json()) as Record<string, unknown>

describe('NPM 镜像管理路由与动态切换', () => {
  it('GET 返回默认镜像列表与当前选择', async () => {
    const { app } = await boot(path.join(dir, 'npm-mirrors.json'))
    const res = await call(app, '/api/npm-plugins/mirrors')
    expect(res.status).toBe(200)
    const json = await j(res)
    expect(json.ok).toBe(true)
    expect(json.activeId).toBe(DEFAULT_ACTIVE_MIRROR_ID)
    expect((json.mirrors as Array<{ id: string }>).map((m) => m.id)).toEqual(DEFAULT_NPM_MIRRORS.map((m) => m.id))
    expect(json.envOverride).toBe(false)
  })

  it('增删改查 + 设为当前 + 恢复默认', async () => {
    const { app } = await boot(path.join(dir, 'npm-mirrors.json'))
    const created = await j(await call(app, '/api/npm-plugins/mirrors', 'POST', {
      name: '我的镜像',
      url: 'https://mirror.example.com/npm/',
    }))
    expect(created.ok).toBe(true)
    const mirror = created.mirror as { id: string; name: string; url: string }
    expect(mirror.url).toBe('https://mirror.example.com/npm')
    expect((created.mirrors as Array<{ id: string }>).some((m) => m.id === mirror.id)).toBe(true)

    const updated = await j(await call(app, '/api/npm-plugins/mirrors/' + mirror.id, 'PUT', {
      name: '改名镜像',
      url: 'https://mirror2.example.com',
    }))
    expect(updated.ok).toBe(true)
    expect((updated.mirror as { name: string }).name).toBe('改名镜像')

    const selected = await j(await call(app, '/api/npm-plugins/mirrors/active', 'POST', { id: mirror.id }))
    expect(selected.ok).toBe(true)
    expect(selected.activeId).toBe(mirror.id)
    expect(selected.activeUrl).toBe('https://mirror2.example.com')

    const removed = await j(await call(app, '/api/npm-plugins/mirrors/' + mirror.id, 'DELETE'))
    expect(removed.ok).toBe(true)
    expect((removed.mirrors as Array<{ id: string }>).some((m) => m.id === mirror.id)).toBe(false)
    expect(removed.activeId).not.toBe(mirror.id)

    const reset = await j(await call(app, '/api/npm-plugins/mirrors/reset', 'POST', {}))
    expect(reset.ok).toBe(true)
    expect(reset.activeId).toBe(DEFAULT_ACTIVE_MIRROR_ID)
    expect((reset.mirrors as unknown[]).length).toBe(DEFAULT_NPM_MIRRORS.length)
  })

  it('非法输入返回 400 与可读错误', async () => {
    const { app } = await boot(path.join(dir, 'npm-mirrors.json'))
    const bad = await call(app, '/api/npm-plugins/mirrors', 'POST', { name: 'bad', url: 'not-a-url' })
    expect(bad.status).toBe(400)
    expect((await j(bad)).error).toContain('合法 URL')

    const dup = await call(app, '/api/npm-plugins/mirrors', 'POST', { name: 'dup', url: 'https://registry.npmjs.org/' })
    expect(dup.status).toBe(400)
    expect((await j(dup)).error).toContain('已经在列表里')

    const missing = await call(app, '/api/npm-plugins/mirrors/active', 'POST', { id: 'nope' })
    expect(missing.status).toBe(404)
  })

  it('PLUME_REGISTRY 环境变量优先于设置页镜像，并在返回里标记 envOverride', async () => {
    const envRegistry = await startRegistry('readme from ENV')
    const prev = process.env.PLUME_REGISTRY
    process.env.PLUME_REGISTRY = envRegistry.url
    try {
      const { app } = await boot(path.join(dir, 'npm-mirrors.json'))
      const list = await j(await call(app, '/api/npm-plugins/mirrors'))
      expect(list.envOverride).toBe(true)
      const r = await j(await call(app, '/api/npm-plugins/readme?pkg=' + encodeURIComponent('@plume-canvas/plugin-demo')))
      expect(r.ok).toBe(true)
      expect(r.readme).toBe('readme from ENV')
      expect(envRegistry.hits.length).toBe(1)
    } finally {
      if (prev === undefined) delete process.env.PLUME_REGISTRY
      else process.env.PLUME_REGISTRY = prev
      envRegistry.close()
    }
  })

  it('切换当前镜像后，搜索/详情请求随即走新镜像（无需重启）', async () => {
    const a = await startRegistry('readme from A')
    const b = await startRegistry('readme from B')
    try {
      const store = createNpmMirrorStore(path.join(dir, 'npm-mirrors.json'))
      const mirrorA = await store.add({ name: 'A', url: a.url })
      const mirrorB = await store.add({ name: 'B', url: b.url })
      const { app } = await boot(store.file)

      await call(app, '/api/npm-plugins/mirrors/active', 'POST', { id: mirrorA.id })
      const r1 = await j(await call(app, '/api/npm-plugins/readme?pkg=' + encodeURIComponent('@plume-canvas/plugin-demo')))
      expect(r1.ok).toBe(true)
      expect(r1.readme).toBe('readme from A')
      expect(a.hits.length).toBe(1)
      expect(b.hits.length).toBe(0)

      await call(app, '/api/npm-plugins/mirrors/active', 'POST', { id: mirrorB.id })
      const r2 = await j(await call(app, '/api/npm-plugins/readme?pkg=' + encodeURIComponent('@plume-canvas/plugin-demo')))
      expect(r2.ok).toBe(true)
      expect(r2.readme).toBe('readme from B')
      expect(b.hits.length).toBe(1)
      expect(a.hits.length).toBe(1)
    } finally {
      a.close()
      b.close()
    }
  })
})
