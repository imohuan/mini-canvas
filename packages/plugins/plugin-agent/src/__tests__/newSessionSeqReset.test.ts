/**
 * 新建对话后，SSE 帧级水位必须归零 —— 回归测试（真机 2026-12-01）。
 *
 * 真缺陷：点「新建对话」发第一条消息，界面上助手那一侧一直是空的（只有「正在思考」），
 * 刷新页面后回答才冒出来。根因不是渲染：SSE 的 seq 是**每个会话各自从 1 开始**的，
 * 而 newSession() 清了 sessionId 却没有把帧级水位归零 —— 新会话每条事件的 seq 都小于
 * 上一条会话留下的水位，被 acceptSeq 判成「已应用」整批丢掉。
 * openSession 早就有这处重置，新建这条路径漏了。
 *
 * 这里用真实的 AgentService + 假 fetch 模拟：上一条会话把水位推到 500，
 * 新建对话后发一句，服务端回 seq=1 的正文 —— 必须被应用。
 */
import { describe, it, expect } from 'vitest'
import { createAgentService } from '../service/agentService'

const NL = String.fromCharCode(10)
const SEP = String.fromCharCode(10, 10)
const frame = (seq: number, ev: unknown): string => 'data: ' + JSON.stringify(ev) + NL + 'id: ' + seq + SEP

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

describe('新建对话后帧级水位归零', () => {
  it('上一条会话的水位很高时，新会话 seq=1 的正文仍然被应用', async () => {
    const applied: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/agent/config')) {
        return json({ models: [{ provider: 'p', modelId: 'm', hasKey: true }], providers: [], skills: [], mcpServers: [], catalog: [] })
      }
      if (url.includes('/prompts')) return json({ prompts: [] })
      if (url.includes('/policy')) return json({ policy: { enabled: true, rules: [] } })
      if (url.includes('/branch-info')) return json({ ok: true, points: [] })
      // 注意顺序：/sessions/new-1/messages 也包含 "/sessions"，必须先匹配它
      if (url.endsWith('/messages')) {
        // 新会话的第一帧：seq 从 1 重新开始
        const body = frame(1, { type: 'text', text: '新会话的回答', final: true }) + frame(2, { type: 'done' })
        return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      if (url.includes('/sessions') && (init?.method ?? 'GET') === 'POST') {
        return json({ id: 'new-1', title: '新会话' })
      }
      // 打开一条「已经跑过很多帧」的历史会话：它的 seq 是 500
      if (url.includes('/sessions/old-1')) {
        return json({
          session: { id: 'old-1', title: '老会话', createdAt: 1, updatedAt: 9, turns: [] },
          running: false,
          queue: { paused: false, items: [] },
          seq: 500,
        })
      }
      if (url.includes('/sessions')) return json({ ok: true, sessions: [], parents: {} })
      return json({ ok: true })
    }) as typeof fetch

    const orig = globalThis.fetch
    globalThis.fetch = fetchImpl
    try {
      const svc = createAgentService({ baseUrl: '' })
      await svc.refresh()

      // ① 打开一条已跑过很多帧的历史会话：openSession 会把水位推到 500
      await svc.openSession('old-1')
      expect(svc.state.sessionId).toBe('old-1')

      // ② 用户点「新建对话」
      await svc.newSession()
      expect(svc.state.sessionId).toBeNull()

      // ③ 新会话发出第一句：如果水位没归零，seq=1 会被当成重复丢掉
      await svc.send('第一句')
      const text = svc.state.turns
        .filter((t) => t.kind === 'assistant')
        .map((t) => t.text)
        .join('')
      applied.push(text)
      expect(text).toContain('新会话的回答')
    } finally {
      globalThis.fetch = orig
    }
  })
})
