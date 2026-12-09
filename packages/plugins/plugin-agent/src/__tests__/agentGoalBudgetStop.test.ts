/**
 * 目标预算在轮中生效（用户 2026-12-09 截图：129k / 50k 还在跑）。
 *
 * stop hook 只能在一轮结束时刹车；这里钉住运行时的**轮中**保护：
 * - 本轮用量超过预算后，后续工具调用一律拒绝；
 * - 广播一条「预算已用完」提示；
 * - 通知宿主把目标写成 budget_limited；
 * - 没有目标 / 预算没到时，工具照常放行，不能误伤普通对话。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentRuntime } from '@plume-canvas/plugin-agent/server/agent/runtime.js'
import { AgentSessionStore } from '@plume-canvas/plugin-agent/server/agent/sessionStore.js'

let root: string
let store: AgentSessionStore

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'rt-goal-budget-'))
  store = new AgentSessionStore(root)
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

function makeSession(decisions: string[], totalTokens: number) {
  return {
    sessionId: 's-budget',
    provider: 'p',
    modelId: 'm',
    async *run(
      _messages: unknown[],
      opts: { approve: (c: unknown) => Promise<'allow' | 'deny'> },
    ) {
      yield { type: 'session_meta', payload: { session_id: 's-budget', model_context_window: 100_000 } }
      yield {
        type: 'event_msg',
        payload: { type: 'token_usage', request: { total: totalTokens, cache_read: 0 } },
      }
      const decision = await opts.approve({
        payload: { name: 'read_file', arguments: '{"path":"a.txt"}', tool_call_id: 'call-1' },
      })
      decisions.push(decision)
      yield { type: 'model_msg', payload: { type: 'text', text: '决定 ' + decision, role: 'assistant' } }
    },
  }
}

async function runOnce(input: {
  decisions: string[]
  totalTokens: number
  goal: { budget: number; tokensUsed: number; status: string } | null
}) {
  const session = makeSession(input.decisions, input.totalTokens)
  const finishGoalForBudget = vi.fn(async (_canvasId: string, _sessionId: string, _tokens: number) => null)
  const rt = new AgentRuntime({
    root,
    store,
    agent: async () =>
      ({ createSession: async () => session, resumeSession: async () => session }) as never,
    makeUserMessage: (text: string) => ({ kind: 'user', text }),
    goalStateOf: async () => input.goal,
    finishGoalForBudget,
    log: () => undefined,
  } as never)
  await store.ensure('c1', {
    id: 's-budget',
    title: 't',
    createdAt: 1,
    provider: 'p',
    modelId: 'm',
  })
  const ac = new AbortController()
  const events: Array<{ type: string; message?: string }> = []
  for await (const ev of rt.run('c1', { canvasId: 'c1', sessionId: 's-budget', text: '跑' }, ac.signal)) {
    events.push(ev as { type: string; message?: string })
  }
  return { events, finishGoalForBudget }
}

describe('运行时目标预算保护', () => {
  it('本轮用量超过预算 ⇒ 拒绝后续工具 + 写 budget_limited + 发提示', async () => {
    const decisions: string[] = []
    const { events, finishGoalForBudget } = await runOnce({
      decisions,
      totalTokens: 60_000,
      goal: { budget: 50_000, tokensUsed: 0, status: 'active' },
    })

    expect(decisions).toEqual(['deny'])
    expect(finishGoalForBudget).toHaveBeenCalledTimes(1)
    expect(Number(finishGoalForBudget.mock.calls[0]?.[2])).toBeGreaterThanOrEqual(50_000)
    expect(events.some((e) => e.type === 'notice' && /预算/.test(e.message ?? ''))).toBe(true)
    expect(events.some((e) => e.type === 'error' && /流意外结束/.test(e.message ?? ''))).toBe(false)
  })

  it('预算没到 ⇒ 工具照常放行，不写目标终态', async () => {
    const decisions: string[] = []
    const { events, finishGoalForBudget } = await runOnce({
      decisions,
      totalTokens: 40_000,
      goal: { budget: 50_000, tokensUsed: 0, status: 'active' },
    })

    expect(decisions).toEqual(['allow'])
    expect(finishGoalForBudget).not.toHaveBeenCalled()
    expect(events.some((e) => e.type === 'notice' && /预算/.test(e.message ?? ''))).toBe(false)
  })

  it('没有目标 ⇒ 不启用预算保护', async () => {
    const decisions: string[] = []
    const { finishGoalForBudget } = await runOnce({
      decisions,
      totalTokens: 60_000,
      goal: null,
    })

    expect(decisions).toEqual(['allow'])
    expect(finishGoalForBudget).not.toHaveBeenCalled()
  })

  it('轮末状态已经超预算 ⇒ 直接刹车，不再开下一轮', async () => {
    const decisions: string[] = []
    const session = {
      sessionId: 's-budget',
      provider: 'p',
      modelId: 'm',
      async *run(
        _messages: unknown[],
        opts: { approve: (c: unknown) => Promise<'allow' | 'deny'> },
      ) {
        yield { type: 'session_meta', payload: { session_id: 's-budget', model_context_window: 100_000 } }
        // 旧 hook 的轮末信号：它已经写了 wrapping_up / 超预算
        yield { type: 'event_msg', payload: { type: 'hook', hook: 'stop', name: 'goal', decision: 'continue' } }
        const decision = await opts.approve({
          payload: { name: 'read_file', arguments: '{"path":"a.txt"}', tool_call_id: 'call-1' },
        })
        decisions.push(decision)
        yield { type: 'model_msg', payload: { type: 'text', text: '决定 ' + decision, role: 'assistant' } }
      },
    }
    let calls = 0
    const finishGoalForBudget = vi.fn(async (_c: string, _s: string, _tokens: number) => null)
    const rt = new AgentRuntime({
      root,
      store,
      agent: async () =>
        ({ createSession: async () => session, resumeSession: async () => session }) as never,
      makeUserMessage: (text: string) => ({ kind: 'user', text }),
      goalStateOf: async () => {
        calls += 1
        return calls === 1
          ? { budget: 100, tokensUsed: 0, status: 'active' }
          : { budget: 100, tokensUsed: 1000, status: 'wrapping_up' }
      },
      finishGoalForBudget,
      log: () => undefined,
    } as never)
    await store.ensure('c1', {
      id: 's-budget',
      title: 't',
      createdAt: 1,
      provider: 'p',
      modelId: 'm',
    })
    const events: Array<{ type: string; message?: string }> = []
    for await (const ev of rt.run('c1', { canvasId: 'c1', sessionId: 's-budget', text: '跑' }, new AbortController().signal)) {
      events.push(ev as { type: string; message?: string })
    }
    expect(finishGoalForBudget).toHaveBeenCalledTimes(1)
    expect(finishGoalForBudget.mock.calls[0]?.[2]).toBe(1000)
    expect(events.some((e) => e.type === 'notice' && /预算/.test(e.message ?? ''))).toBe(true)
    expect(decisions).toEqual(['deny'])
  })
})
