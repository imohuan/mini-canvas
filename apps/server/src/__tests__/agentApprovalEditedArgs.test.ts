/**
 * 审批放行时带回用户改过的参数 —— 阶段 0 的可行性锁。
 *
 * 为什么先写它：后续 A2UI 确认卡依赖“审批回调里换掉 payload.arguments，
 * SDK 执行工具时用新值”。这是 SDK 内部行为，不能只靠读代码，必须先让测试
 * 在假 session 上跑通；跑不通就改走“MCP 工具内部挂起确认”的备选方案。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentRuntime } from '@plume-canvas/plugin-agent/server/agent/runtime.js'
import { AgentSessionStore } from '@plume-canvas/plugin-agent/server/agent/sessionStore.js'

let root: string
let store: AgentSessionStore

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'rt-edit-args-'))
  store = new AgentSessionStore(root)
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('审批放行时改 arguments', () => {
  it('工具执行前能看到用户改过的 JSON，而不是模型原来的值', async () => {
    let seen = ''
    const toolCall = {
      type: 'model_msg',
      payload: {
        type: 'tool_call',
        name: 'mcp__canvas__generation_create',
        arguments: '{"actionId":"seedance:2.0","values":{"ratio":"1:1"}}',
        tool_call_id: 'call-edit-1',
      },
    }
    const session = {
      sessionId: 's-edit',
      provider: 'p',
      modelId: 'm',
      async *run(
        _messages: unknown[],
        opts: { approve: (c: unknown) => Promise<'allow' | 'deny'> },
      ) {
        yield { type: 'session_meta', payload: { session_id: 's-edit', model_context_window: 1000 } }
        yield toolCall
        const decision = await opts.approve(toolCall)
        seen = String((toolCall as { payload: { arguments: string } }).payload.arguments)
        yield { type: 'model_msg', payload: { type: 'text', text: '决定 ' + decision, role: 'assistant' } }
      },
    }
    const rt = new AgentRuntime({
      root,
      store,
      agent: async () => ({ createSession: async () => session, resumeSession: async () => session }) as never,
      makeUserMessage: (text: string) => ({ kind: 'user', text }),
      log: () => undefined,
    } as never)
    rt.setPolicy({
      enabled: true,
      rules: [{ id: 'gen', pattern: 'mcp__canvas__generation_create', ask: true }],
    })
    await store.ensure('c1', { id: 's-edit', title: 't', createdAt: 1, provider: 'p', modelId: 'm' })

    const ac = new AbortController()
    const drain = (async () => {
      for await (const ev of rt.run('c1', { canvasId: 'c1', sessionId: 's-edit', text: '生成' }, ac.signal)) {
        void ev
      }
    })()

    for (let i = 0; i < 100 && rt.pendingApprovals('c1', 's-edit').length === 0; i++) {
      await new Promise((r) => setTimeout(r, 5))
    }
    const pending = rt.pendingApprovals('c1', 's-edit')
    expect(pending).toHaveLength(1)

    rt.resolveApproval(
      'c1',
      's-edit',
      pending[0].id,
      'allow',
      '{"actionId":"seedance:2.0","values":{"ratio":"16:9"}}',
    )
    await drain

    expect(seen).toContain('16:9')
    expect(seen).not.toContain('1:1')
  })
})
