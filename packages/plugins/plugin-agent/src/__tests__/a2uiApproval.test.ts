/**
 * 保存过 A2UI 的工具必须被拦截（用户口径 2026-12-09）。
 *
 * A2UI 工具标签本身就是「需要确认的清单」：只要保存了界面，运行时就必须弹卡，
 * 不能再依赖审批规则列表里有没有同名规则。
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

function makeSession(decisions: string[]) {
  return {
    sessionId: 's-a2ui',
    provider: 'p',
    modelId: 'm',
    async *run(
      _messages: unknown[],
      opts: { approve: (c: unknown) => Promise<'allow' | 'deny'> },
    ) {
      yield { type: 'session_meta', payload: { session_id: 's-a2ui', model_context_window: 100_000 } }
      const decision = await opts.approve({
        payload: {
          name: 'mcp__vendor__charge',
          arguments: '{"amount":9}',
          tool_call_id: 'call-1',
        },
      })
      decisions.push(decision)
      yield { type: 'model_msg', payload: { type: 'text', text: '完成', role: 'assistant' } }
    },
  }
}

async function runOnce(input: {
  policy: { enabled: boolean; rules: Array<Record<string, unknown>> }
  resolveA2UI?: (toolName: string) => Promise<A2UIToolSpec | undefined>
}) {
  const decisions: string[] = []
  const approvals: Array<Record<string, unknown>> = []
  const session = makeSession(decisions)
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
  return { decisions, approvals }
}

describe('A2UI 工具运行时拦截', () => {
  it('审批列表没有这条规则、总开关也关着 ⇒ 保存过 A2UI 仍然弹卡并等确认', async () => {
    const { decisions, approvals } = await runOnce({
      policy: { enabled: false, rules: [] },
      resolveA2UI: async (name) =>
        name === 'mcp__vendor__charge' ? spec : undefined,
    })

    expect(approvals).toHaveLength(1)
    expect(approvals[0]).toMatchObject({ toolName: 'mcp__vendor__charge', ui: spec })
    expect(decisions).toEqual(['allow'])
  })

  it('没有保存 A2UI、也没有规则 ⇒ 直接放行，不弹卡', async () => {
    const { decisions, approvals } = await runOnce({
      policy: { enabled: false, rules: [] },
      resolveA2UI: async () => undefined,
    })

    expect(approvals).toHaveLength(0)
    expect(decisions).toEqual(['allow'])
  })
})
