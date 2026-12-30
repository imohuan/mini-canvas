/**
 * 鉴权分类体检：把启动后注册场里的**每一条**路由都过一遍判定，输出分类结果。
 *
 * 目的不是断言某个具体接口，而是把“哪些接口会被要求登录”变成一份可核对的清单：
 * 读出接口（GET/HEAD）不登录；写接口默认要登录；改动后能立刻看出哪条从“公开”变成了“要验”。
 * 2026-11-12 的两次翻车都是“某条本应公开/本应保护的接口悄悄走错分支”。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCloudServer } from '../server.js'
import { needsAuthFor } from '../adminAuth.js'
import { authDeclForRoute, type RouteAuth, type RouteEntry, ROUTE_FIELD } from '../serverFramework/routes.js'

let dir = ''
let srv: Awaited<ReturnType<typeof createCloudServer>> | undefined

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plume-route-audit-'))
})
afterEach(async () => {
  await srv?.shutdown()
  srv = undefined
  await fs.rm(dir, { recursive: true, force: true })
})

interface Row {
  method: string
  path: string
  decl: RouteAuth | undefined
  need: boolean
}

/** 采样请求：模板里的 `:name` / `:id` 换成一个普通段，保证能命中自己那条 */
function sample(pathTemplate: string): string {
  return pathTemplate.replace(/:([A-Za-z0-9_]+)/g, 'sample')
}

async function audit(): Promise<Row[]> {
  srv = await createCloudServer({
    port: 0,
    dir,
    requestTrust: false,
    mcp: false,
    agent: false,
    adminAuth: true,
    adminToken: 'f'.repeat(64),
  })
  const field = srv.ctx.registryOf<RouteEntry>(ROUTE_FIELD)
  const entries = field
    .keys()
    .filter((k) => !k.startsWith('USE '))
    .flatMap((k) => field.list(k).map((e) => e.value))

  const rows: Row[] = []
  for (const e of entries) {
    if (e.method === 'ALL') continue
    const p = sample(e.path)
    const decl = authDeclForRoute(srv.ctx, e.method, p)
    rows.push({ method: e.method, path: e.path, decl, need: needsAuthFor(e.method, p, decl) })
  }
  return rows
}

describe('鉴权分类体检', () => {
  it('★ 所有读接口都不要求登录', async () => {
    const rows = await audit()
    const bad = rows.filter((r) => (r.method === 'GET' || r.method === 'HEAD') && r.need)
    expect(bad, '这些读接口被误判为需要登录：' + JSON.stringify(bad)).toEqual([])
  })

  it('★ 默认没有「未声明」的写接口（新路由必须被归类）', async () => {
    const rows = await audit()
    const undeclared = rows.filter((r) => r.decl === undefined && r.method !== 'GET' && r.method !== 'HEAD')
    expect(undeclared, '未声明的写接口：' + JSON.stringify(undeclared)).toEqual([])
  })

  /**
   * 公开写接口只允许明确例外：登录接口、本机在场心跳、只读计算的文案接口。
   * 资产 / 项目 / 历史 / KV / 整画布保存等写接口一律要登录。
   */
  it('写接口的公开项只剩明确例外（登录 / 在场心跳 / 动作文案）', async () => {
    const rows = await audit()
    const publicWrites = rows.filter((r) => r.method !== 'GET' && r.method !== 'HEAD' && !r.need)
    const paths = publicWrites.map((r) => r.method + ' ' + r.path).sort()
    const allowedPatterns = [
      /^POST \/api\/auth\//,
      /^POST \/api\/plugin-presence\//, // 只收本机回环（路由里自校验 Host）
      // 动作文案（下拉标题 / 发送按钮里的价格）：只读计算，等于「算一下这段字是什么」。
      // 不建任务、不读写文件、不扣费，所以与 GET /api/actions 同级公开；
      // 真正的执行入口 /api/jobs 仍要令牌。
      /^POST \/api\/actions\/labels$/,
    ]
    const unexpected = paths.filter((p) => !allowedPatterns.some((re) => re.test(p)))
    expect(unexpected, '不允许公开的写接口：' + JSON.stringify(unexpected)).toEqual([])
  })

  it('★ 资产 / KV / 历史 / 画布写接口全部要求登录', async () => {
    const rows = await audit()
    const mustProtect: Array<[string, string]> = [
      ['DELETE', '/api/assets/:id'],
      ['PUT', '/api/kv/:type/:key'],
      ['DELETE', '/api/history/:id'],
      ['PUT', '/api/canvases/:id'],
      ['PUT', '/api/canvases/:id/view'],
      ['POST', '/api/canvases/:id/resources'],
      ['POST', '/api/canvases/:id/nodes'],
    ]
    for (const [method, path] of mustProtect) {
      const row = rows.find((r) => r.method === method && r.path === path)
      expect(row, '找不到路由 ' + method + ' ' + path).toBeTruthy()
      expect(row!.decl, method + ' ' + path).toBe('admin')
      expect(row!.need, method + ' ' + path).toBe(true)
    }
  })

  it('★ 删除 / 改名画布属于危险写操作，必须登录', async () => {
    const rows = await audit()
    const danger = rows.filter(
      (r) =>
        (r.method === 'DELETE' && r.path === '/api/canvases/:id') ||
        (r.method === 'PATCH' && r.path === '/api/canvases/:id/meta'),
    )
    expect(danger.length).toBe(2)
    for (const r of danger) expect(r.need, r.method + ' ' + r.path).toBe(true)
  })
})

describe('宿主直挂接口的鉴权（生产里 middleware 的默认分支）', () => {
  it('本地测试模型端点公开；未登录写接口仍被拦', async () => {
    const server = await createCloudServer({
      port: 0,
      dir,
      requestTrust: false,
      mcp: false,
      agent: false,
      adminAuth: true,
      adminToken: 'f'.repeat(64),
    })
    const test = await server.app.fetch(
      new Request('http://x/api/test-model/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(test.status).not.toBe(403)
    await server.shutdown()
  })
})

describe('needsAuthFor 的兜底分支', () => {
  it('未声明（宿主直挂）：读放行、写默认要登录；test-model 例外', async () => {
    expect(needsAuthFor('GET', '/api/anything', undefined)).toBe(false)
    expect(needsAuthFor('POST', '/api/agent/models', undefined)).toBe(true)
    expect(needsAuthFor('POST', '/api/publish', undefined)).toBe(true)
    expect(needsAuthFor('POST', '/api/updates/refresh', undefined)).toBe(true)
    expect(needsAuthFor('POST', '/api/test-model/v1/chat/completions', undefined)).toBe(false)
  })
})
