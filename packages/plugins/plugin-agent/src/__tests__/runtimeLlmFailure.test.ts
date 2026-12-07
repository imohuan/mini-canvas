import { describe, it, expect } from 'vitest'
import { AgentRuntime } from '../server/agent/runtime.js'
import type { AgentRuntimeDeps } from '../server/agent/runtimeTypes.js'

describe('AgentRuntime 的 SDK 最终失败翻译', () => {
  it('run() 返回 llm_failure 时立刻报错、落转录并写 lastError', async () => {
    const turns: Array<{ role: string; text: string; error?: boolean; ts: number }> = []
    let lastError: string | undefined
    const hubEvents: Array<{ canvasId: string; sessionId: string; ev: unknown }> = []
    const hubErrors: Array<{ canvasId: string; sessionId: string; message: string }> = []
    const deps: AgentRuntimeDeps = {
      root: '',
      store: {
        ensure: async () => ({ id: 's', title: '', createdAt: 1, updatedAt: 1, provider: 'p', modelId: 'm', turns: [] }),
        appendTurn: async (_canvasId: string, _sessionId: string, turn: unknown) => { turns.push(turn as never) },
        setLastError: async (_canvasId: string, _sessionId: string, message: string | null) => { lastError = message ?? undefined },
        finishTools: async () => undefined,
      } as never,
      agent: async () => {
        throw new Error('should not create')
      },
      makeUserMessage: (text) => [{ sender: 'human', payload: { text } }],
      hub: {
        append: (canvasId: string, sessionId: string, ev: unknown) => {
          hubEvents.push({ canvasId, sessionId, ev })
          const candidate = ev as { type?: string; message?: string }
          if (candidate.type === 'error' && typeof candidate.message === 'string') {
            hubErrors.push({ canvasId, sessionId, message: candidate.message })
          }
        },
        start: async () => undefined,
        isRunning: () => false,
        abort: () => false,
      },
    }
    const runtime = new AgentRuntime(deps)
    const session = {
      sessionId: 's',
      async *run() {
        yield { type: 'user_message', payload: { text: 'hi' } }
        return { kind: 'llm_failure', errorCode: 'network', errorMessage: 'boom' }
      },
    } as never
    ;(runtime as unknown as { live: Map<string, { id: string; session: unknown; running?: boolean; abort?: AbortController; generation?: number; pending?: Map<unknown, unknown>; pendingInfo?: Map<unknown, unknown>; compacting?: boolean; lastUsageSavedAt?: number }> })
      .live
      .set('canvas/s', { id: 's', session, pending: new Map(), pendingInfo: new Map() })

    const events = []
    for await (const event of runtime.run('canvas', { canvasId: 'canvas', sessionId: 's', text: 'hi' }, new AbortController().signal)) {
      events.push(event)
    }

    expect(events.map((event) => event.type)).toContain('error')
    expect(hubErrors.some((item) => item.canvasId === 'canvas' && item.sessionId === 's' && item.message.includes('boom'))).toBe(true)
    expect(events.find((event) => event.type === 'error')?.message).toContain('boom')
    expect(turns.some((turn) => turn.error)).toBe(true)
    expect(lastError).toContain('boom')
  })

  it('真实事件流在 retryable 重试耗尽时报错、落转录并写 lastError', async () => {
    const turns: Array<{ role: string; text: string; error?: boolean; ts: number }> = []
    let lastError: string | undefined
    const hubEvents: Array<{ canvasId: string; sessionId: string; ev: unknown }> = []
    const hubErrors: Array<{ canvasId: string; sessionId: string; message: string }> = []
    const deps: AgentRuntimeDeps = {
      root: '',
      store: {
        ensure: async () => ({ id: 's', title: '', createdAt: 1, updatedAt: 1, provider: 'p', modelId: 'm', turns: [] }),
        appendTurn: async (_canvasId: string, _sessionId: string, turn: unknown) => { turns.push(turn as never) },
        setLastError: async (_canvasId: string, _sessionId: string, message: string | null) => { lastError = message ?? undefined },
        finishTools: async () => undefined,
      } as never,
      agent: async () => {
        throw new Error('should not create')
      },
      makeUserMessage: (text) => [{ sender: 'human', payload: { text } }],
      hub: {
        append: (canvasId: string, sessionId: string, ev: unknown) => {
          hubEvents.push({ canvasId, sessionId, ev })
          const candidate = ev as { type?: string; message?: string }
          if (candidate.type === 'error' && typeof candidate.message === 'string') {
            hubErrors.push({ canvasId, sessionId, message: candidate.message })
          }
        },
        start: async () => undefined,
        isRunning: () => false,
        abort: () => false,
      },
    }
    const runtime = new AgentRuntime(deps)
    const session = {
      sessionId: 's',
      async *run() {
        yield { type: 'event_msg', payload: { type: 'request_end', status: 'retryable', error_code: 'network', error_message: 'connect ECONNREFUSED 127.0.0.1:3000' } }
        return undefined
      },
    } as never
    ;(runtime as unknown as { live: Map<string, { id: string; session: unknown; running?: boolean; abort?: AbortController; generation?: number; pending?: Map<unknown, unknown>; pendingInfo?: Map<unknown, unknown>; compacting?: boolean; lastUsageSavedAt?: number; state: unknown }> })
      .live
      .set('canvas/s', { id: 's', session, pending: new Map(), pendingInfo: new Map(), state: { contextWindow: null, sawFinalFailure: false } })

    const events = []
    for await (const event of runtime.run('canvas', { canvasId: 'canvas', sessionId: 's', text: 'hi' }, new AbortController().signal)) {
      events.push(event)
    }

    expect(events.find((event) => event.type === 'error')?.message).toContain('connect ECONNREFUSED')
    expect(hubErrors.some((item) => item.canvasId === 'canvas' && item.sessionId === 's' && item.message.includes('connect ECONNREFUSED'))).toBe(true)
    expect(turns.some((turn) => turn.error)).toBe(true)
    expect(lastError).toContain('connect ECONNREFUSED')
  })
})
