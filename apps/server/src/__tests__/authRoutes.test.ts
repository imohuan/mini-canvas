/**
 * 登录接口：最短 5 位、会话 cookie 能过受保护写接口、恢复通道仍然可用。
 *
 * 两个层面分开测，避免“裸 Request 没有 TCP 对端”把「首设只限本机」和
 * 「登录后能写」混在一起：
 *   ① authRoutes 直连，注入 isLocal（本机语义）；
 *   ② 真实 createCloudServer，账号预先建好，验中间件与 cookie 接线。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCloudServer } from '../server.js'
import { createAuthAccount } from '../authAccount.js'
import { createAuthSession } from '../authSession.js'
import { authRoutes } from '../routes/auth.js'
import { LoginRateLimiter } from '../routes/loginLimiter.js'

let dir: string

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plume-auth-route-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

async function routes(opts: {
  local?: boolean
  auto?: boolean
  trustProxy?: boolean
  loginLimit?: { max: number; windowMs: number; maxKeys?: number }
} = {}) {
  const account = await createAuthAccount({ dataDir: dir })
  const session = await createAuthSession(() => account.secret())
  const app = authRoutes({
    account,
    session,
    enabled: true,
    autoLoginLocal: opts.auto !== false,
    isLocal: () => opts.local === true,
    ...(opts.trustProxy ? { trustProxy: true } : {}),
    ...(opts.loginLimit ? { loginLimit: opts.loginLimit } : {}),
  })
  const post = async (p: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
    await app.fetch(
      new Request('http://x' + p, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
    )
  return { app, post, account }
}

describe('authRoutes', () => {
  it('少于 5 位拒绝，5 位成功并当场发会话', async () => {
    const { post } = await routes({ local: true })
    expect((await post('/api/auth/setup', { token: 'abcd' })).status).toBe(400)
    const ok = await post('/api/auth/setup', { token: 'abcde' })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('set-cookie') ?? '').toContain('plume_session=')
  })

  it('非本机不能抢先设置令牌', async () => {
    const { post } = await routes({ local: false })
    expect((await post('/api/auth/setup', { token: 'abcde' })).status).toBe(403)
  })

  it('设置过以后再 setup 一律 409（不会被人改掉）', async () => {
    const { post } = await routes({ local: true })
    await post('/api/auth/setup', { token: 'abcde' })
    expect((await post('/api/auth/setup', { token: 'other' })).status).toBe(409)
  })

  it('令牌不对 → 401；对了 → 发 HttpOnly cookie', async () => {
    const { post } = await routes({ local: true })
    await post('/api/auth/setup', { token: 'abcde' })
    expect((await post('/api/auth/login', { token: 'wrong' })).status).toBe(401)
    const good = await post('/api/auth/login', { token: 'abcde' })
    expect(good.status).toBe(200)
    expect(good.headers.get('set-cookie') ?? '').toContain('HttpOnly')
  })

  it('连续输错会被暂时拦住', async () => {
    const { post } = await routes({ local: true })
    await post('/api/auth/setup', { token: 'abcde' })
    for (let i = 0; i < 5; i++) expect((await post('/api/auth/login', { token: 'wrong' })).status).toBe(401)
    expect((await post('/api/auth/login', { token: 'abcde' })).status).toBe(429)
  })

  it('★ 默认不信任 x-forwarded-for：每次换伪造 IP 也绕不过限速', async () => {
    const { post } = await routes({ local: true })
    await post('/api/auth/setup', { token: 'abcde' })
    for (let i = 0; i < 5; i++) {
      expect(
        (await post('/api/auth/login', { token: 'wrong' }, { 'x-forwarded-for': `203.0.113.${i + 1}` })).status,
      ).toBe(401)
    }
    // 再换一个伪造 IP 并带正确密码：仍然被拦（同一个连接来源）
    expect(
      (await post('/api/auth/login', { token: 'abcde' }, { 'x-forwarded-for': '198.51.100.9' })).status,
    ).toBe(429)
  })

  it('显式 trustProxy 时才按 x-forwarded-for 分桶', async () => {
    const { post } = await routes({ local: true, trustProxy: true })
    await post('/api/auth/setup', { token: 'abcde' })
    for (let i = 0; i < 5; i++) {
      expect(
        (await post('/api/auth/login', { token: 'wrong' }, { 'x-forwarded-for': '203.0.113.1, 10.0.0.1' })).status,
      ).toBe(401)
    }
    expect(
      (await post('/api/auth/login', { token: 'abcde' }, { 'x-forwarded-for': '203.0.113.1' })).status,
    ).toBe(429)
    // 另一个代理来源不受影响
    expect(
      (await post('/api/auth/login', { token: 'abcde' }, { 'x-forwarded-for': '203.0.113.2' })).status,
    ).toBe(200)
  })

  it('本机回环自动签发会话（已设置令牌时）', async () => {
    const { app, post } = await routes({ local: true })
    await post('/api/auth/setup', { token: 'abcde' })
    const res = await app.fetch(new Request('http://x/api/auth/status'))
    const body = (await res.json()) as { authed?: boolean; configured?: boolean }
    expect(body.configured).toBe(true)
    expect(body.authed).toBe(true)
    expect(res.headers.get('set-cookie') ?? '').toContain('plume_session=')
  })

  it('退出登录会清 cookie', async () => {
    const { post } = await routes({ local: true })
    await post('/api/auth/setup', { token: 'abcde' })
    const out = await post('/api/auth/logout', {})
    expect(out.status).toBe(200)
    expect(out.headers.get('set-cookie') ?? '').toContain('Max-Age=0')
  })
})

describe('LoginRateLimiter 有界与过期清理', () => {
  it('过期条目会被清理（不长期占内存）', () => {
    const limiter = new LoginRateLimiter({ max: 2, windowMs: 1000, maxKeys: 10 })
    limiter.noteFailure('a', 1000)
    limiter.noteFailure('a', 1000)
    expect(limiter.blockedMs('a', 1500)).toBeGreaterThan(0)
    // 窗口过期后再次失败：旧条目被清掉，只留下新的 b
    limiter.noteFailure('b', 5000)
    expect(limiter.size).toBe(1)
    expect(limiter.blockedMs('a', 5000)).toBeUndefined()
  })

  it('key 数量到上限后淘汰最旧条目（有界）', () => {
    const limiter = new LoginRateLimiter({ max: 2, windowMs: 60_000, maxKeys: 2 })
    limiter.noteFailure('a', 1000)
    limiter.noteFailure('a', 1000)
    expect(limiter.blockedMs('a', 1000)).toBeGreaterThan(0)
    limiter.noteFailure('b', 1001)
    limiter.noteFailure('c', 1002)
    expect(limiter.size).toBeLessThanOrEqual(2)
    // 最旧的 a 被淘汰（不再处于封禁态）
    expect(limiter.blockedMs('a', 1002)).toBeUndefined()
  })
})

describe('登录后能过真实服务的受保护写接口', () => {
  let srv: Awaited<ReturnType<typeof createCloudServer>> | undefined

  async function boot() {
    const account = await createAuthAccount({ dataDir: dir })
    await account.setup('abcde')
    srv = await createCloudServer({
      port: 0,
      dir,
      requestTrust: false,
      mcp: false,
      agent: false,
      adminAuth: true,
      adminToken: 'f'.repeat(64),
    })
    return srv
  }

  afterEach(async () => {
    await srv?.shutdown()
    srv = undefined
  })

  it('没有会话 / 没有头 → 403；有会话 cookie → 放行', async () => {
    const server = await boot()
    const login = await server.app.fetch(
      new Request('http://x/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'abcde' }),
      }),
    )
    expect(login.status).toBe(200)
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!

    const write = async (headers: Record<string, string>): Promise<Response> =>
      await server.app.fetch(
        new Request('http://x/api/agent/models', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: '{}',
        }),
      )
    expect((await write({})).status).toBe(403)
    expect((await write({ cookie })).status).not.toBe(403)
  }, 20_000)

  it('恢复通道：x-admin-token 仍然能用', async () => {
    const server = await boot()
    const res = await server.app.fetch(
      new Request('http://x/api/agent/models', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-token': 'f'.repeat(64) },
        body: '{}',
      }),
    )
    expect(res.status).not.toBe(403)
  }, 20_000)

  /*
   * ★ 用户实测回归：登录成功后 Agent 仍报「需要登录」。
   * 根因是“未声明的写接口默认要验”把宿主直挂的本地测试模型端点
   * （`/api/test-model/v1/chat/completions`，Agent 对话走它）一起拦掉了。
   */
  it('★ 本地测试模型端点是公开的（不登录也要能过鉴权）', async () => {
    const server = await boot()
    const res = await server.app.fetch(
      new Request('http://x/api/test-model/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(res.status).not.toBe(403)
  }, 20_000)

  it('★ 读了就不用登录：GET 的模型清单不会被令牌挡住', async () => {
    const server = await boot()
    const res = await server.app.fetch(new Request('http://x/api/agent/models'))
    expect(res.status).not.toBe(403)
  }, 20_000)

  it('★ GET /api/auth/status 也带 no-store（ALL 中间件按 use 注册，而不是被当成 POST 路由）', async () => {
    const server = await boot()
    const res = await server.app.fetch(new Request('http://x/api/auth/status'))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control') ?? '').toContain('no-store')
  }, 20_000)
})
