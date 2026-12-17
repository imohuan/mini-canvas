import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentSessionStore } from '@plume-canvas/plugin-agent/server/agent/sessionStore.js'
import { branchStore } from '@plume-canvas/plugin-agent/server/agent/branchStore.js'
import { createCloudServer, type CloudServer } from '../server'
import { rmTempDir } from './helpers/rmTempDir'

let dir: string
let srv: CloudServer

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cloud-branch-'))
  srv = await createCloudServer({ dir, watchProviders: false })
})

afterEach(async () => {
  await srv.shutdown()
  await rmTempDir(dir)
})

async function call(method: string, url: string, body?: unknown) {
  const res = await srv.app.fetch(
    new Request('http://localhost' + url, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(body !== undefined ? { headers: { 'content-type': 'application/json' } } : {}),
    }),
  )
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, json, text }
}

describe('AgentSessionStore.forkFrom', () => {
  it('从某条用户消息之前拷贝转录成新会话（分支从那里继续）', async () => {
    const store = new AgentSessionStore(dir)
    await store.ensure('c1', { id: 's1', title: '原会话', createdAt: 1, provider: 'p', modelId: 'm' })
    await store.appendTurn('c1', 's1', { role: 'user', text: '第一条', ts: 1 })
    await store.appendTurn('c1', 's1', { role: 'assistant', text: '答一', ts: 2 })
    await store.appendTurn('c1', 's1', { role: 'user', text: '第二条', ts: 3 })
    await store.appendTurn('c1', 's1', { role: 'assistant', text: '答二', ts: 4 })

    // 编辑「第二条」重发 → 新会话只带它**之前**的回合（第一条 + 答一）
    const fork = await store.forkFrom('c1', 's1', '第二条')
    expect(fork.parentId).toBe('s1')
    const rec = await store.get('c1', fork.sessionId)
    expect(rec?.turns.map((t) => t.role + ':' + t.text)).toEqual(['user:第一条', 'assistant:答一'])
    // 新会话进索引（历史列表可见），标题标注被编辑的那条（分支来源）
    const list = await store.list('c1')
    expect(list.map((x) => x.id)).toContain(fork.sessionId)
    expect(list.find((x) => x.id === fork.sessionId)?.title).toContain('第二条')
  })

  it('找不到那条消息 → 明确报错（不静默建一个空分支）', async () => {
    const store = new AgentSessionStore(dir)
    await store.ensure('c1', { id: 's1', title: 't', createdAt: 1, provider: 'p', modelId: 'm' })
    await expect(store.forkFrom('c1', 's1', '不存在')).rejects.toThrow('不存在')
  })

  /**
   * 同一句话说了两遍时，编辑**第一条**必须分叉在第一条之前（用户 2026-12-01 截图：
   * 编辑第 1 个「123」，却挂在第 2 个「123」上，成了第二个消息的分支）。
   * 只按文本找「最后一条」匹配必然分错，所以要带时间戳精确定位。
   */
  it('同一文本出现两次：按 afterTs 定位到被编辑的那一条（第一条）', async () => {
    const store = new AgentSessionStore(dir)
    await store.ensure('c1', { id: 's1', title: 't', createdAt: 1, provider: 'p', modelId: 'm' })
    await store.appendTurn('c1', 's1', { role: 'user', text: '123', ts: 100 })
    await store.appendTurn('c1', 's1', { role: 'assistant', text: '答一', ts: 200 })
    await store.appendTurn('c1', 's1', { role: 'user', text: '123', ts: 300 })
    await store.appendTurn('c1', 's1', { role: 'assistant', text: '答二', ts: 400 })

    const first = await store.forkFrom('c1', 's1', '123', 100)
    expect(first.point).toBe('turn:0')
    expect((await store.get('c1', first.sessionId))?.turns).toEqual([])

    const second = await store.forkFrom('c1', 's1', '123', 300)
    expect(second.point).toBe('turn:2')
    expect((await store.get('c1', second.sessionId))?.turns.map((t) => t.text)).toEqual(['123', '答一'])
  })

  it('afterTs 有几毫秒偏差（前端 ts 与落盘 ts 不一致）也能命中正确那条', async () => {
    const store = new AgentSessionStore(dir)
    await store.ensure('c1', { id: 's3', title: 't', createdAt: 1, provider: 'p', modelId: 'm' })
    await store.appendTurn('c1', 's3', { role: 'user', text: '123', ts: 100000 })
    await store.appendTurn('c1', 's3', { role: 'assistant', text: '答一', ts: 100100 })
    await store.appendTurn('c1', 's3', { role: 'user', text: '123', ts: 105000 })
    const fork = await store.forkFrom('c1', 's3', '123', 100040)
    expect(fork.point).toBe('turn:0')
  })

  it('不给 afterTs 时保持旧行为（最后一条匹配），老数据仍能分支', async () => {
    const store = new AgentSessionStore(dir)
    await store.ensure('c1', { id: 's2', title: 't', createdAt: 1, provider: 'p', modelId: 'm' })
    await store.appendTurn('c1', 's2', { role: 'user', text: '123', ts: 100 })
    await store.appendTurn('c1', 's2', { role: 'assistant', text: '答一', ts: 200 })
    await store.appendTurn('c1', 's2', { role: 'user', text: '123', ts: 300 })
    const fork = await store.forkFrom('c1', 's2', '123')
    expect(fork.point).toBe('turn:2')
  })
})

describe('分支注册表', () => {
  it('登记兄弟分支 + 查询（按画布 + 会话 + 消息）', async () => {
    const root = path.join(dir, 'br')
    const bs = branchStore(root)
    await bs.register('c1', 's1', 'turn-1', 'child-a')
    await bs.register('c1', 's1', 'turn-1', 'child-b')
    expect(await bs.siblingsOf('c1', 's1', 'turn-1')).toEqual(['child-a', 'child-b'])
    // 换画布隔离
    expect(await bs.siblingsOf('c2', 's1', 'turn-1')).toEqual([])
  })
})

  describe('分支 HTTP 面', () => {
  it('POST fork → 转录拷贝进新会话（用 store 直接造父会话，绕开 SDK 凭据）', async () => {
    const { AgentSessionStore: S } = await import('@plume-canvas/plugin-agent/server/agent/sessionStore.js')
    const st = new S(dir)
    await st.ensure('default', { id: 's1', title: '父', createdAt: 1, provider: 'p', modelId: 'm' })
    await st.appendTurn('default', 's1', { role: 'user', text: '要编辑的那句', ts: 1 })
    const r = await call('POST', '/api/agent/canvases/default/sessions/s1/fork', { afterText: '要编辑的那句' })
    expect(r.status).toBe(200)
    expect(typeof r.json.sessionId).toBe('string')
    // 新会话转录 = 空回合（消息本身之前的部分）+ 注册表里有兄弟
    const rec = await st.get('default', r.json.sessionId)
    expect(rec?.turns.map((t) => t.text) ?? []).toEqual([])
  })

  /**
   * HTTP 层必须把 afterTs 透传给 store（用户 2026-12-01 截图：编辑第 1 个「123」
   * 却成了第 2 个的分支）。只测 store 不够 —— 路由忘了转交参数，界面照样分错。
   */
  it('POST fork 带 afterTs：同一文本两条消息时，分叉点是第 1 条（turn:0）', async () => {
    /**
     * 直接用 Hono 路由 + 同一个 store，避免"测试自建 store"与"服务端 store"
     * 用不同数据根导致断言看到的是另一份文件。
     */
    const { Hono } = await import('hono')
    const { agentSessionRoutes } = await import('@plume-canvas/plugin-agent/server/routes/agentSessions.js')
    const { AgentSessionStore: S } = await import('@plume-canvas/plugin-agent/server/agent/sessionStore.js')
    const root = path.join(dir, 'fork-ts')
    const st = new S(root)
    await st.ensure('c1', { id: 'sd', title: '父', createdAt: 1, provider: 'p', modelId: 'm' })
    await st.appendTurn('c1', 'sd', { role: 'user', text: '123', ts: 1000 })
    await st.appendTurn('c1', 'sd', { role: 'assistant', text: '答一', ts: 2000 })
    await st.appendTurn('c1', 'sd', { role: 'user', text: '123', ts: 3000 })
    const app = new Hono()
    app.route('/', agentSessionRoutes(
      st,
      { isRunning: () => false, isCompactActive: () => false } as never,
      { dataDir: root } as never,
      branchStore(root),
      undefined, undefined, undefined, undefined,
    ))
    const res = await app.request('/api/agent/canvases/c1/sessions/sd/fork', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ afterText: '123', afterTs: 1000 }),
    })
    expect(res.status).toBe(200)
    const forked = (await res.json()) as { sessionId: string }
    const created = await st.get('c1', forked.sessionId)
    expect(created?.turns ?? []).toEqual([])
    const info = await app.request('/api/agent/canvases/c1/sessions/sd/branch-info')
    const points = (await info.json() as { points: Array<{ point: string; userOrdinal?: number }> }).points
    expect(points).toHaveLength(1)
    expect(points[0].point).toBe('turn:0')
    expect(points[0].userOrdinal).toBe(0)
  })

  it('GET branch-info → 返回分支点 + 全画布分叉点全表', async () => {
    const { AgentSessionStore: S } = await import('@plume-canvas/plugin-agent/server/agent/sessionStore.js')
    const st = new S(dir)
    await st.ensure('default', { id: 's1', title: '父', createdAt: 1, provider: 'p', modelId: 'm' })
    await st.appendTurn('default', 's1', { role: 'user', text: '编辑点', ts: 1 })
    const f1 = await call('POST', '/api/agent/canvases/default/sessions/s1/fork', { afterText: '编辑点' })
    const f2 = await call('POST', '/api/agent/canvases/default/sessions/s1/fork', { afterText: '编辑点' })
    expect(f1.status).toBe(200)
    expect(f2.status).toBe(200)

    const info = await call('GET', '/api/agent/canvases/default/sessions/' + f1.json.sessionId + '/branch-info')
    expect(info.status).toBe(200)
    expect(info.json.parentSessionId).toBe('s1')
    // 全表：一个分叉点，子列表含两条分支（前端按它算 < N / M >）
    expect(info.json.points).toHaveLength(1)
    expect(info.json.points[0].parentId).toBe('s1')
    expect(info.json.points[0].children).toContain(f1.json.sessionId)
    expect(info.json.points[0].children).toContain(f2.json.sessionId)
    // 拿父会话来问：同一个全表也能拿到（分页器需要「父 + 子」都在场）
    const plain = await call('GET', '/api/agent/canvases/default/sessions/s1/branch-info')
    expect(plain.json.points).toHaveLength(1)
    expect(plain.json.points[0].parentId).toBe('s1')
  })
  })
