import { describe, it, expect } from 'vitest'
import { createAgentService } from '../service/agentService'

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('切换画布时清理上一张画布的会话状态', () => {
  it('从有会话的画布切到空画布后，不拿旧会话 id 去新画布查询', async () => {
    const calls: string[] = []
    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      calls.push(url)

      if (url.includes('/api/agent/config')) {
        return json({
          models: [{ provider: 'p', modelId: 'm', hasKey: true }],
          providers: [],
          skills: [],
          mcpServers: [],
          catalog: [],
        })
      }
      if (url.includes('/prompts')) return json({ prompts: [] })
      if (url.includes('/policy')) return json({ policy: { enabled: true, rules: [] } })
      if (url.includes('/branch-info')) return json({ ok: true, points: [] })

      if (url.includes('/canvases/c1/sessions/s1')) {
        return json({
          session: {
            id: 's1',
            title: '旧画布会话',
            createdAt: 1,
            updatedAt: 2,
            turns: [{ role: 'user', text: '旧画布的话', ts: 1 }],
          },
          running: false,
          queue: { paused: false, items: [] },
        })
      }
      if (url.includes('/canvases/c1/sessions')) {
        return json({
          ok: true,
          sessions: [{ id: 's1', title: '旧画布会话', createdAt: 1, updatedAt: 2 }],
          parents: {},
        })
      }
      if (url.includes('/canvases/c2/sessions/s1')) {
        return json({ ok: false, error: '会话不存在' }, 404)
      }
      if (url.includes('/canvases/c2/sessions')) {
        return json({ ok: true, sessions: [], parents: {} })
      }
      return json({ ok: true })
    }) as typeof fetch

    const previousFetch = globalThis.fetch
    globalThis.fetch = fakeFetch
    try {
      const service = createAgentService({ baseUrl: '' })
      service.setCanvasId('c1')
      await service.refresh()
      expect(service.state.sessionId).toBe('s1')
      expect(service.state.turns.length).toBeGreaterThan(0)

      service.setCanvasId('c2')
      await service.refresh()

      expect(service.state.sessionId).toBeNull()
      expect(service.state.turns).toEqual([])
      expect(service.state.sessions).toEqual([])
      expect(service.state.error).toBe('')
      expect(calls.some((url) => url.includes('/canvases/c2/sessions/s1'))).toBe(false)
    } finally {
      globalThis.fetch = previousFetch
    }
  })
})
