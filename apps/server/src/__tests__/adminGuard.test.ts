import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { createAdminAuth, needsAuthFor, type AdminAuth } from '../adminAuth'
import { createCloudServer, type CloudServer } from '../server.js'
import { createAuthAccount } from '../authAccount.js'
import { rmTempDir } from './helpers/rmTempDir'

let dir: string
let auth: AdminAuth

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'admin-guard-'))
  auth = await createAdminAuth({ dataDir: dir })
})

afterEach(async () => {
  if (dir) await rmTempDir(dir)
})

/** 按 server.ts 的接线方式装一个最小中间件：只做路径判定 + 令牌校验。 */
function buildApp(): Hono {
  const app = new Hono()
  app.use('/api/*', async (c, next) => {
    // 未声明 = 宿主直挂路由：读放行、写默认要登录（test-model 是显式例外）。
    if (!needsAuthFor(c.req.method, c.req.path, undefined)) return next()
    if (auth.verify(c.req.header('x-admin-token')) !== 'ok') {
      return c.json({ ok: false, error: '需要管理令牌（x-admin-token）' }, 403)
    }
    return next()
  })
  app.all('/api/*', (c) => c.json({ ok: true, method: c.req.method }))
  return app
}

describe('needsAuthFor 与最小中间件', () => {
  it('GET 不需要令牌（读接口放行）', async () => {
    const res = await buildApp().request('/api/task/events')
    expect(res.status).toBe(200)
  })

  it('写接口四种方法无令牌都 403，且处理器没执行', async () => {
    const app = buildApp()
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await app.request('/api/agent/prompts', { method })
      expect(res.status).toBe(403)
      const body = await res.json() as { ok: boolean }
      expect(body.ok).toBe(false)
    }
  })

  it('错误令牌与缺令牌同样 403（不区分，避免探测）', async () => {
    const app = buildApp()
    const missing = await app.request('/api/task/call', { method: 'POST' })
    const bad = await app.request('/api/task/call', {
      method: 'POST',
      headers: { 'x-admin-token': '0'.repeat(64) },
    })
    expect(missing.status).toBe(403)
    expect(bad.status).toBe(403)
    expect(await bad.json()).toEqual(await missing.json())
  })

  it('带正确令牌放行', async () => {
    const app = buildApp()
    const res = await app.request('/api/task/call', {
      method: 'POST',
      headers: { 'x-admin-token': auth.token },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, method: 'POST' })
  })

  it('★ 写接口一律要令牌：画布整包 PUT、资产 / KV / 历史写都要登录', async () => {
    const app = buildApp()
    for (const [method, p] of [
      ['POST', '/api/canvases/d/nodes'],
      ['PUT', '/api/canvases/d'],
      ['POST', '/api/assets'],
      ['PUT', '/api/kv/config'],
      ['DELETE', '/api/history/h1'],
    ] as const) {
      expect((await app.request(p, { method })).status, method + ' ' + p).toBe(403)
      expect(
        (await app.request(p, { method, headers: { 'x-admin-token': auth.token } })).status,
        method + ' ' + p,
      ).toBe(200)
    }
    expect((await app.request('/api/canvases/d/nodes', { method: 'GET' })).status).toBe(200)
  })

  it('本地 test-model 写端点保持公开', async () => {
    const res = await buildApp().request('/api/test-model/v1/chat/completions', { method: 'POST' })
    expect(res.status).toBe(200)
  })

  it('OPTIONS 预检不被令牌拦住', async () => {
    const res = await buildApp().request('/api/server-plugins/install', {
      method: 'OPTIONS',
      headers: { origin: 'http://127.0.0.1:8865' },
    })
    expect(res.status).toBe(200)
  })
})

describe('真实服务：写接口必须登录（adminAuth 开启）', () => {
  const TOKEN = 'f'.repeat(64)
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  let srv: CloudServer | undefined

  afterEach(async () => {
    await srv?.shutdown()
    srv = undefined
  })

  function historyEntry(id: string): Record<string, unknown> {
    return {
      id,
      jobId: 'j-' + id,
      canvasId: 'default',
      nodeId: 'n1',
      actionId: 'probe:image',
      title: 'probe',
      kind: 'image',
      status: 'done',
      rating: 'passed',
      createdAt: 1000,
      finishedAt: 2000,
    }
  }

  async function bootAndLogin(): Promise<{ server: CloudServer; cookie: string }> {
    const account = await createAuthAccount({ dataDir: dir })
    await account.setup('abcde')
    await fs.mkdir(path.join(dir, 'canvases', 'default'), { recursive: true })
    await fs.writeFile(
      path.join(dir, 'canvases', 'default', 'history.json'),
      JSON.stringify([historyEntry('h-token'), historyEntry('h-cookie')]),
      'utf8',
    )
    const server = await createCloudServer({
      port: 0,
      dir,
      requestTrust: false,
      mcp: false,
      agent: false,
      adminAuth: true,
      adminToken: TOKEN,
    })
    srv = server
    const login = await server.app.fetch(
      new Request('http://x/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'abcde' }),
      }),
    )
    expect(login.status).toBe(200)
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!
    expect(cookie).toContain('plume_session=')
    return { server, cookie }
  }

  async function req(
    server: CloudServer,
    method: string,
    p: string,
    headers: Record<string, string> = {},
    body?: string | Uint8Array,
  ): Promise<Response> {
    const init: RequestInit = { method, headers }
    if (body !== undefined) init.body = body as never
    return await server.app.fetch(new Request('http://x' + p, init))
  }

  it('★ 未登录 403；带 x-admin-token 或会话 cookie 都成功', async () => {
    const { server, cookie } = await bootAndLogin()

    // 未登录：资产 / KV / 历史 / 整画布写全部 403
    for (const [method, p, headers, body] of [
      ['DELETE', '/api/assets/none', {}, undefined],
      ['PUT', '/api/kv/config/theme', { 'content-type': 'application/json' }, JSON.stringify({ value: 'dark' })],
      ['DELETE', '/api/history/h-token', {}, undefined],
      ['PUT', '/api/canvases/default', { 'content-type': 'application/json' }, JSON.stringify({ nodes: [], edges: [] })],
    ] as const) {
      const res = await req(server, method, p, headers as Record<string, string>, body as string | undefined)
      expect(res.status, method + ' ' + p).toBe(403)
    }

    // x-admin-token：四类写都能进入路由并成功
    const up1 = await req(
      server,
      'POST',
      '/api/assets?name=a.png',
      { 'content-type': 'application/octet-stream', 'x-admin-token': TOKEN },
      PNG,
    )
    expect(up1.status).toBe(200)
    const asset1 = ((await up1.json()) as { asset: { id: string } }).asset
    expect(
      (await req(server, 'DELETE', '/api/assets/' + asset1.id, { 'x-admin-token': TOKEN })).status,
    ).toBe(200)
    expect(
      (
        await req(
          server,
          'PUT',
          '/api/kv/config/theme',
          { 'content-type': 'application/json', 'x-admin-token': TOKEN },
          JSON.stringify({ value: 'dark' }),
        )
      ).status,
    ).toBe(200)
    expect(
      (await req(server, 'DELETE', '/api/history/h-token', { 'x-admin-token': TOKEN })).status,
    ).toBe(200)
    expect(
      (
        await req(
          server,
          'PUT',
          '/api/canvases/default',
          { 'content-type': 'application/json', 'x-admin-token': TOKEN },
          JSON.stringify({ nodes: [], edges: [] }),
        )
      ).status,
    ).toBe(200)

    // 会话 cookie：同样能写
    const up2 = await req(
      server,
      'POST',
      '/api/assets?name=b.png',
      { 'content-type': 'application/octet-stream', cookie },
      PNG,
    )
    expect(up2.status).toBe(200)
    const asset2 = ((await up2.json()) as { asset: { id: string } }).asset
    expect((await req(server, 'DELETE', '/api/assets/' + asset2.id, { cookie })).status).toBe(200)
    expect(
      (
        await req(
          server,
          'PUT',
          '/api/kv/config/theme',
          { 'content-type': 'application/json', cookie },
          JSON.stringify({ value: 'light' }),
        )
      ).status,
    ).toBe(200)
    expect((await req(server, 'DELETE', '/api/history/h-cookie', { cookie })).status).toBe(200)
    expect(
      (
        await req(
          server,
          'PUT',
          '/api/canvases/default',
          { 'content-type': 'application/json', cookie },
          JSON.stringify({ nodes: [], edges: [] }),
        )
      ).status,
    ).toBe(200)
  }, 30_000)
})
