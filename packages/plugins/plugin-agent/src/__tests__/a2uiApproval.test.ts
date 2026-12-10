/**
 * 审核模式三态（用户口径 2026-12-11）：
 *
 * 1. `rules`：按规则清单拦，**A2UI 也拦**；
 * 2. `a2ui`：只拦 A2UI 与 ask，规则清单不生效；
 * 3. `off` ：全放行；ask 会被 preToolUse 直接打回并说明原因。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentRuntime } from '@plume-canvas/plugin-agent/server/agent/runtime.js'
import { AgentSessionStore } from '@plume-canvas/plugin-agent/server/agent/sessionStore.js'
import type { A2UIToolSpec } from '../model/a2ui.js'

let root: string
let store: AgentSessionStore

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'rt-a2ui-approval-'))
  store = new AgentSessionStore(root)
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

const spec: A2UIToolSpec = {
  version: 1,
  toolName: 'mcp__vendor__charge',
  kind: 'component',
  title: '确认扣费',
  fields: [{ key: 'amount', label: '金额', type: 'number' }],
  schemaHash: 'x',
  runtimeVersion: '1',
  updatedAt: 1,
}

type Policy = { enabled: boolean; mode?: 'rules' | 'a2ui' | 'off'; rules: Array<Record<string, unknown>> }

/** 记录 approve 与 preToolUse 各自被问到了什么（deny 文案由 SDK 负责，这里只验决策） */
function makeSession(
  decisions: string[],
  hooks: Array<{ name: string; outcome: Record<string, unknown> | null }> = [],
  toolName = 'mcp__vendor__charge',
) {
  return {
    sessionId: 's-a2ui',
    provider: 'p',
    modelId: 'm',
    async *run(
      _messages: unknown[],
      opts: {
        approve: (c: unknown) => Promise<'allow' | 'deny'>
        preToolUse?: (c: unknown) => Promise<Record<string, unknown> | null>
      },
    ) {
      yield { type: 'session_meta', payload: { session_id: 's-a2ui', model_context_window: 100_000 } }
      const call = {
        payload: {
          name: toolName,
          arguments: '{"amount":9}',
          tool_call_id: 'call-1',
        },
      }
      if (opts.preToolUse) {
        const outcome = await opts.preToolUse(call)
        hooks.push({ name: toolName, outcome })
        // SDK 语义：deny 时不再问 approve，工具返回里带 reason
        if (outcome?.decision === 'deny') {
          decisions.push('hook-deny')
          yield { type: 'model_msg', payload: { type: 'text', text: '完成', role: 'assistant' } }
          return
        }
      }
      const decision = await opts.approve(call)
      decisions.push(decision)
      yield { type: 'model_msg', payload: { type: 'text', text: '完成', role: 'assistant' } }
    },
  }
}

async function runOnce(input: {
  policy: Policy
  resolveA2UI?: (toolName: string) => Promise<A2UIToolSpec | undefined>
  toolName?: string
}) {
  const decisions: string[] = []
  const approvals: Array<Record<string, unknown>> = []
  const hooks: Array<{ name: string; outcome: Record<string, unknown> | null }> = []
  const session = makeSession(decisions, hooks, input.toolName)
  const rt = new AgentRuntime({
    root,
    store,
    initialPolicy: input.policy,
    resolveA2UI: input.resolveA2UI,
    agent: async () => ({ createSession: async () => session, resumeSession: async () => session }) as never,
    makeUserMessage: (text: string) => ({ kind: 'user', text }),
    log: () => undefined,
  } as never)
  await store.ensure('c1', {
    id: 's-a2ui',
    title: 't',
    createdAt: 1,
    provider: 'p',
    modelId: 'm',
  })
  const ac = new AbortController()
  for await (const _ev of rt.run(
    'c1',
    { canvasId: 'c1', sessionId: 's-a2ui', text: '扣费' },
    ac.signal,
    (event) => {
      if (event.type !== 'approval_request') return
      approvals.push(event.approval as unknown as Record<string, unknown>)
      rt.resolveApproval('c1', 's-a2ui', String((event.approval as { id?: unknown }).id), 'allow')
    },
  )) {
    // 消费生成器，让这一轮跑完
  }
  return { decisions, approvals, hooks }
}

describe('审核模式三态', () => {
  /** 模式一：按规则清单拦 —— 清单里没有这条，但保存过 A2UI，仍然要拦 */
  it('rules：清单里没有这条规则，但保存过 A2UI ⇒ 仍然弹卡并等确认', async () => {
    const { decisions, approvals } = await runOnce({
      policy: { enabled: true, mode: 'rules', rules: [] },
      resolveA2UI: async (name) =>
        name === 'mcp__vendor__charge' ? spec : undefined,
    })

    expect(approvals).toHaveLength(1)
    expect(approvals[0]).toMatchObject({ toolName: 'mcp__vendor__charge', ui: spec })
    expect(decisions).toEqual(['allow'])
  })

  /** 模式一：清单命中 ⇒ 拦（与 A2UI 无关） */
  it('rules：清单里命中这条规则 ⇒ 弹卡', async () => {
    const { approvals } = await runOnce({
      policy: {
        enabled: true,
        mode: 'rules',
        rules: [{ id: 'r1', pattern: 'mcp__vendor__charge', ask: true }],
      },
      resolveA2UI: async () => undefined,
    })

    expect(approvals).toHaveLength(1)
  })

  /** 模式二：只拦 A2UI —— A2UI 拦，规则清单不生效 */
  it('a2ui：保存过 A2UI ⇒ 弹卡', async () => {
    const { approvals } = await runOnce({
      policy: { enabled: false, mode: 'a2ui', rules: [] },
      resolveA2UI: async (name) =>
        name === 'mcp__vendor__charge' ? spec : undefined,
    })

    expect(approvals).toHaveLength(1)
    expect(approvals[0]).toMatchObject({ ui: spec })
  })

  it('a2ui：清单命中这条规则、但没保存过 A2UI ⇒ 直接放行（清单不生效）', async () => {
    const { decisions, approvals } = await runOnce({
      policy: {
        enabled: false,
        mode: 'a2ui',
        rules: [{ id: 'r1', pattern: 'mcp__vendor__charge', ask: true }],
      },
      resolveA2UI: async () => undefined,
    })

    expect(approvals).toHaveLength(0)
    expect(decisions).toEqual(['allow'])
  })

  /** 模式三：完全不拦 —— A2UI 也不拦 */
  it('off：保存过 A2UI ⇒ 也不弹卡，直接放行', async () => {
    const { decisions, approvals } = await runOnce({
      policy: { enabled: false, mode: 'off', rules: [] },
      resolveA2UI: async (name) =>
        name === 'mcp__vendor__charge' ? spec : undefined,
    })

    expect(approvals).toHaveLength(0)
    expect(decisions).toEqual(['allow'])
  })

  /** 老数据没有 mode：enabled=false 按 off 推（兼容口径） */
  it('老数据没有 mode、enabled=false ⇒ 按完全不拦处理', async () => {
    const { decisions, approvals } = await runOnce({
      policy: { enabled: false, rules: [] },
      resolveA2UI: async (name) =>
        name === 'mcp__vendor__charge' ? spec : undefined,
    })

    expect(approvals).toHaveLength(0)
    expect(decisions).toEqual(['allow'])
  })

  it('没有保存 A2UI、也没有规则 ⇒ 直接放行，不弹卡', async () => {
    const { decisions, approvals } = await runOnce({
      policy: { enabled: true, mode: 'rules', rules: [] },
      resolveA2UI: async () => undefined,
    })

    expect(approvals).toHaveLength(0)
    expect(decisions).toEqual(['allow'])
  })
})

describe('ask 工具', () => {
  /** 完全不拦时 ask 会阻塞任务：直接打回，并在工具返回里说明原因 */
  it('off：ask 被 preToolUse 打回，带原因，不弹卡', async () => {
    const { decisions, approvals, hooks } = await runOnce({
      policy: { enabled: false, mode: 'off', rules: [] },
      resolveA2UI: async () => undefined,
      toolName: 'mcp__canvas__ask',
    })

    expect(approvals).toHaveLength(0)
    expect(decisions).toEqual(['hook-deny'])
    expect(hooks[0]?.outcome).toMatchObject({
      decision: 'deny',
      reason: '当前模式下禁止使用 ask',
    })
  })

  /** 另外两档照常弹卡，preToolUse 不表态 */
  it('a2ui：ask 照常弹卡，preToolUse 不拦', async () => {
    const { decisions, approvals, hooks } = await runOnce({
      policy: { enabled: false, mode: 'a2ui', rules: [] },
      resolveA2UI: async () => undefined,
      toolName: 'mcp__canvas__ask',
    })

    expect(hooks[0]?.outcome).toBeNull()
    expect(approvals).toHaveLength(1)
    expect(decisions).toEqual(['allow'])
  })

  it('rules：ask 照常弹卡，preToolUse 不拦', async () => {
    const { approvals, hooks } = await runOnce({
      policy: { enabled: true, mode: 'rules', rules: [] },
      resolveA2UI: async () => undefined,
      toolName: 'mcp__canvas__ask',
    })

    expect(hooks[0]?.outcome).toBeNull()
    expect(approvals).toHaveLength(1)
  })
})
