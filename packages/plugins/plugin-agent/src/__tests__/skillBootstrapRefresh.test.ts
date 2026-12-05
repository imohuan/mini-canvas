/**
 * 重试启动任务后，技能页要立即刷新当前 Agent 的技能清单。
 *
 * 后台重试成功时会把目录链接写进 Agent 目录；界面如果只刷新启动任务和共享库，
 * 用户仍会看到旧的“未挂载”状态，必须再拉一次 Agent 配置。
 */
import { describe, expect, it, vi } from 'vitest'
import { createAgentService } from '../service/agentService'

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

describe('启动任务重试后的界面刷新', () => {
  it('重试成功后重新读取 Agent 配置，立即显示新挂载的技能', async () => {
    let configReads = 0
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/agent/skills/bootstrap/') && url.endsWith('/run?owner=agent%2Fbuiltin')) {
        expect(method).toBe('POST')
        return json({ ok: true, tasks: [] })
      }
      if (url.endsWith('/api/agent/skills/bootstrap')) return json({ ok: true, tasks: [] })
      if (url.endsWith('/api/agent/skills/status')) return json({ ok: true, skills: [] })
      if (url.endsWith('/api/agent/skills/shared')) return json({ ok: true, skills: [] })
      if (url.endsWith('/api/agent/config')) {
        configReads++
        return json({
          ok: true,
          models: [],
          providers: [],
          skills: [{ name: 'seedance-2_0', description: '已挂载' }],
          mcpServers: [],
          catalog: [],
        })
      }
      if (url.endsWith('/api/agent/profiles')) return json({ ok: true, profiles: [] })
      if (url.endsWith('/api/agent/prompts')) return json({ ok: true, prompts: [] })
      if (url.includes('/policy')) return json({ ok: true, policy: { enabled: true, rules: [] } })
      if (url.includes('/sessions')) return json({ ok: true, sessions: [], parents: {} })
      return json({ ok: true })
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = fetchImpl as typeof fetch
    try {
      const svc = createAgentService({ baseUrl: '' })
      svc.state.skills = []

      await svc.runSkillBootstrap('agent/builtin/seedance-2.0', 'agent/builtin')

      expect(configReads).toBe(1)
      expect(svc.state.skills).toEqual([
        { name: 'seedance-2_0', description: '已挂载' },
      ])
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
