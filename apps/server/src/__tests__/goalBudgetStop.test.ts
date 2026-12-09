/**
 * 目标预算到额后必须直接停（用户 2026-12-09 截图：129k / 50k 还在跑）。
 *
 * 旧 stop.mjs 在预算命中时先写 wrapping_up、再 continue 一轮收尾；
 * 这里直接跑真实 hook 脚本，钉住新口径：
 *   - 预算已到 ⇒ decision=stop、status=budget_limited、ended=true；
 *   - 预算没到 ⇒ 仍然 continue 下一轮；
 *   - 旧文件里遗留的 wrapping_up ⇒ 也直接收成 budget_limited，不再多跑一轮。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STOP_HOOK = path.resolve(
  HERE,
  '../../../../packages/plugins/plugin-agent/vendor-plugins/goal/hooks/stop.mjs',
)

let root: string
let scratch: string

function traceLines(agentState: string, tokens: { total: number; cacheRead?: number }): string {
  return [
    JSON.stringify({
      type: 'session_meta',
      payload: { session_id: 's1', agent_state: agentState },
    }),
    JSON.stringify({
      type: 'model_msg',
      payload: { type: 'text', role: 'user', sender: 'harness', text: 'round input' },
    }),
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'token_usage',
        request: { total: tokens.total, cache_read: tokens.cacheRead ?? 0 },
      },
    }),
    JSON.stringify({
      type: 'event_msg',
      payload: { type: 'request_end', status: 'completed' },
    }),
    JSON.stringify({
      type: 'model_msg',
      payload: { type: 'text', role: 'assistant', text: 'done', stop_reason: 'completed' },
    }),
  ].join('\n') + '\n'
}

async function writeGoal(patch: Record<string, unknown> = {}): Promise<void> {
  await fs.mkdir(scratch, { recursive: true })
  await fs.writeFile(
    path.join(scratch, 'GOAL.json'),
    JSON.stringify({
      objective: '跑一个长任务',
      status: 'active',
      budget: 50_000,
      round: 1,
      tokens_used: 0,
      ...patch,
    }),
    'utf8',
  )
}

function runStop(tracePath: string): {
  decision: string
  reason?: string
  output?: Record<string, unknown>
} {
  const r = spawnSync(process.execPath, [STOP_HOOK], {
    input: JSON.stringify({ hook: 'stop', session_id: 's1', trace_path: tracePath }),
    encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error('stop.mjs 失败：' + (r.stderr || r.status))
  const line = (r.stdout ?? '').trim().split('\n').filter(Boolean).at(-1) ?? ''
  return JSON.parse(line)
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'goal-budget-stop-'))
  scratch = path.join(root, 'scratchpad', 's1')
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('目标预算到额即停', () => {
  it('这一轮用量已经超预算 ⇒ 直接 budget_limited，不再 wrapping_up', async () => {
    await writeGoal()
    const trace = path.join(root, 'trace.jsonl')
    await fs.writeFile(trace, traceLines(path.join(root, 'agent_state'), { total: 60_000 }), 'utf8')

    const decision = runStop(trace)
    expect(decision.decision).toBe('stop')
    expect(decision.output?.status).toBe('budget_limited')
    expect(Number(decision.output?.tokens_used)).toBeGreaterThanOrEqual(50_000)

    const goal = JSON.parse(await fs.readFile(path.join(scratch, 'GOAL.json'), 'utf8'))
    expect(goal.status).toBe('budget_limited')
    expect(goal.ended).toBe(true)
  })

  it('预算没到 ⇒ 仍然 continue 下一轮', async () => {
    await writeGoal()
    const trace = path.join(root, 'trace.jsonl')
    await fs.writeFile(trace, traceLines(path.join(root, 'agent_state'), { total: 40_000 }), 'utf8')

    const decision = runStop(trace)
    expect(decision.decision).toBe('continue')
    expect(decision.output?.status).toBe('active')
    expect(decision.output?.round).toBe(2)
  })

  it('旧文件遗留 wrapping_up ⇒ 直接 budget_limited，不再多跑一轮', async () => {
    await writeGoal({ status: 'wrapping_up', tokens_used: 60_000 })
    const trace = path.join(root, 'trace.jsonl')
    await fs.writeFile(trace, traceLines(path.join(root, 'agent_state'), { total: 0 }), 'utf8')

    const decision = runStop(trace)
    expect(decision.decision).toBe('stop')
    expect(decision.output?.status).toBe('budget_limited')
  })
})
