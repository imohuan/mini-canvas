/**
 * 场景脚本的**真实产出**（不是形状检查）：把假端点跑一遍，确认
 *   · 场景模型名被认出来；
 *   · 多工具场景**每轮只发一条** read_file（逐轮发，才能看到组内逐条出结果）；
 *   · 三条都发过之后只回正文（不会无限循环）；
 *   · 图片场景真的 read_file 一张图，且素材文件真写到了磁盘；
 *   · 路由模型输入一句话能触发同一个场景；
 *   · 断流场景首帧之后立刻结束。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { testModelRoutes, ensureScenarioAssets, sampleImagePath } from './testModel.js'
import { TEST_SCENARIOS, ROUTER_MODEL_ID } from './testScenarios.js'

let dir: string
let app: ReturnType<typeof testModelRoutes>

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scenario-probe-'))
  app = testModelRoutes({ dataRoot: dir })
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

interface ToolCallFrame { index?: number; id?: string; function?: { name?: string; arguments?: string } }
interface ChunkFrame { choices?: Array<{ delta?: { content?: string; tool_calls?: ToolCallFrame[] } }> }

interface ProbeResult {
  status: number
  tools: Array<{ id: string; name: string; args: string }>
  text: string
  done: boolean
}

/**
 * **这一轮**里已发过几条工具调用的对话（模拟 SDK 的回灌：assistant.tool_calls + tool 结果）。
 *
 * 形状必须是「user → (assistant.tool_calls → tool) × N」：假端点按
 * 「最近一条 user 之后有没有 tool 结果」判断是不是收尾轮（2026-12-01 修正），
 * 缺了开头那条 user，就等于声明「本轮已收到结果」。
 */
function historyWithTools(rounds: number): unknown[] {
  const out: unknown[] = [{ role: 'user', content: '跑一下' }]
  for (let i = 1; i <= rounds; i++) {
    out.push({
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'c' + i, type: 'function', function: { name: 'read_file', arguments: '{}' } }],
    })
    out.push({ role: 'tool', tool_call_id: 'c' + i, content: 'ok' })
  }
  return out
}

/** 上一个**已经跑完**的轮次（全部工具都已结果回灌），后面接一条新的 user 消息 */
function historyAfterFinishedTurn(): unknown[] {
  return [
    { role: 'user', content: '第一轮' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'p1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'p1', content: 'ok' },
    { role: 'assistant', content: '上一轮的收尾说明' },
    { role: 'user', content: '第二轮：再来一次' },
  ]
}

async function probe(model: string, messages: unknown[]): Promise<ProbeResult> {
  const res = await app.request('http://localhost/api/test-model/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages }),
  })
  const raw = await res.text()
  const frames = raw
    .split('\n')
    .filter((l) => l.startsWith('data: ') && !l.includes('[DONE]'))
    .map((l) => JSON.parse(l.slice(6)) as ChunkFrame)
  return {
    status: res.status,
    tools: frames.flatMap((f) =>
      (f.choices?.[0]?.delta?.tool_calls ?? []).map((t) => ({
        id: t.id ?? '',
        name: t.function?.name ?? '',
        args: t.function?.arguments ?? '',
      })),
    ),
    text: frames.map((f) => f.choices?.[0]?.delta?.content ?? '').join(''),
    done: raw.includes('data: [DONE]'),
  }
}

describe('场景脚本真实产出', () => {
  it('多工具第 1 轮：一次发三条 read_file，路径都在场景素材目录里', async () => {
    const s = TEST_SCENARIOS.find((x) => x.key === 'multi-tool')!
    const r = await probe(s.name, [{ role: 'user', content: '随便说一句' }])
    expect(r.status).toBe(200)
    expect(r.tools).toHaveLength(3)
    for (const t of r.tools) {
      expect(t.name).toBe('read_file')
      expect(t.args).toContain('_test_scenarios')
    }
  }, 20000)

  it('多工具带结果回灌后：不再发工具，只回复一行说明（不会重复发）', async () => {
    const s = TEST_SCENARIOS.find((x) => x.key === 'multi-tool')!
    const r = await probe(s.name, historyWithTools(1))
    expect(r.tools).toHaveLength(0)
    expect(r.done).toBe(true)
  }, 20000)

  it('多工具三条都发过之后：只回正文，不再发工具（不会无限循环）', async () => {
    const s = TEST_SCENARIOS.find((x) => x.key === 'multi-tool')!
    const r = await probe(s.name, historyWithTools(3))
    expect(r.tools).toHaveLength(0)
    expect(r.done).toBe(true)
    expect(r.text.length).toBeGreaterThan(0)
  }, 20000)

  /**
   * 同一会话里**第二次**发消息，必须重新完整跑一遍场景（用户口径 2026-12-01）。
   *
   * 真缺陷：第一次正常跑多工具，第二次只回一句「工具执行完了」。
   * 根因是「有没有工具结果」查的是**整段历史** —— 上一轮的结果让新一轮一上来
   * 就被误判成收尾轮。现在只看最近一条 user 之后那一段。
   */
  it('同一会话第二次发送：仍然发三条工具（不被上一轮的结果影响）', async () => {
    const s = TEST_SCENARIOS.find((x) => x.key === 'multi-tool')!
    const r = await probe(s.name, historyAfterFinishedTurn())
    expect(r.tools).toHaveLength(3)
  }, 20000)

  it('读取图片 / 工具失败：同一会话第二轮同样重新跑', async () => {
    for (const key of ['image-read', 'tool-failure']) {
      const s = TEST_SCENARIOS.find((x) => x.key === key)!
      const r = await probe(s.name, historyAfterFinishedTurn())
      expect(r.tools.length).toBe(1)
      expect(r.tools[0].name).toBe('read_file')
    }
  }, 20000)

  it('工具失败场景：读一个不存在的路径（真的会失败，而不是只回一段说明）', async () => {
    const s = TEST_SCENARIOS.find((x) => x.key === 'tool-failure')!
    const r = await probe(s.name, [{ role: 'user', content: '失败一下' }])
    expect(r.tools).toHaveLength(1)
    expect(r.tools[0].args).toContain('not-exists.txt')
  }, 20000)

  it('读取图片：素材图真的写进磁盘，且 read_file 指向它', async () => {
    const s = TEST_SCENARIOS.find((x) => x.key === 'image-read')!
    const r = await probe(s.name, [{ role: 'user', content: '看图' }])
    expect(r.tools).toHaveLength(1)
    expect(r.tools[0].name).toBe('read_file')
    expect(r.tools[0].args).toContain('sample.png')
    const stat = await fs.stat(sampleImagePath(dir))
    expect(stat.size).toBeGreaterThan(100)
  }, 20000)

  it('路由模型：输入里点名场景就能播放同一个脚本', async () => {
    const r = await probe(ROUTER_MODEL_ID, [{ role: 'user', content: '跑一下多工具连续执行' }])
    expect(r.tools).toHaveLength(3)
    expect(r.tools[0].name).toBe('read_file')
  }, 20000)

  it('断流：首帧之后没有 [DONE]（流被掐断）', async () => {
    const s = TEST_SCENARIOS.find((x) => x.key === 'stream-cut')!
    const r = await probe(s.name, [{ role: 'user', content: '断流' }])
    expect(r.done).toBe(false)
    expect(r.text.length).toBeGreaterThan(0)
  }, 20000)

  it('ensureScenarioAssets 幂等：重复调用结果一致', async () => {
    const a = await ensureScenarioAssets(dir)
    const b = await ensureScenarioAssets(dir)
    expect(a.image).toBe(b.image)
    expect((await fs.stat(a.image)).size).toBeGreaterThan(100)
  })
})
