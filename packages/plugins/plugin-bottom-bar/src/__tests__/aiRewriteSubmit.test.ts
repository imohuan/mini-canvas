/**
 * AI 按钮的下单契约（用户 2026-12-18：点完就把任务交给后台）。
 *
 * 钉住三件事：
 * 1. 走 POST /api/jobs、动作 agent:rewrite，结果字段由 values.aiTargetField 指定；
 * 2. 提示词是渲染好的模板（变量已在前端展开），模型与渠道放 values；
 * 3. 409（该节点已有任务）要有一句人话，不能静默失败。
 */
import { describe, it, expect } from 'vitest'
import { ADMIN_TOKEN_HEADER, ADMIN_TOKEN_KEY } from '@plume-canvas/plugin-sdk'
import { AI_REWRITE_ACTION_ID, submitAiRewriteJob } from '../node-bottom-bar/aiRewriteSubmit'

class MemoryStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, v) }
  removeItem(k: string) { this.m.delete(k) }
}

function okCalls(body: unknown = { ok: true, jobId: 'job-r1' }): { f: typeof fetch; calls: Array<{ url: string; body: Record<string, unknown> }> } {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = []
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)) as Record<string, unknown> })
    return new Response(JSON.stringify(body), { status: 200 })
  }) as unknown as typeof fetch
  return { f, calls }
}

describe('submitAiRewriteJob：AI 按钮下单给后台', () => {
  it('POST /api/jobs，动作 agent:rewrite，目标字段走 values.aiTargetField', async () => {
    (globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage()
    localStorage.setItem(ADMIN_TOKEN_KEY, 'tok-rewrite')
    const { f, calls } = okCalls()
    const r = await submitAiRewriteJob({
      baseUrl: 'http://127.0.0.1:8865',
      nodeId: 'n1',
      canvasId: 'canvas-a',
      prompt: '把下面的内容翻译成中文',
      targetField: 'barPrompt',
      model: { provider: 'local', modelId: 'hy3' },
      retryRounds: 2,
      fetchImpl: f,
    })
    expect(r.ok).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('http://127.0.0.1:8865/api/jobs')
    const body = calls[0]!.body
    expect(body.actionId).toBe(AI_REWRITE_ACTION_ID)
    expect(body.actionId).toBe('agent:rewrite')
    expect(body.nodeId).toBe('n1')
    expect(body.canvasId).toBe('canvas-a')
    const prompts = body.prompts as Array<{ type: string; value: string }>
    expect(prompts).toEqual([{ type: 'prompt', value: '把下面的内容翻译成中文' }])
    const values = body.values as Record<string, unknown>
    expect(values.aiTargetField).toBe('barPrompt')
    expect(values.agentModel).toBe('hy3')
    expect(values.agentProvider).toBe('local')
    expect(values.aiRetries).toBe(2)
  })

  it('没选模型时不带 provider / model（后台用 Agent 的默认）', async () => {
    (globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage()
    const { f, calls } = okCalls()
    await submitAiRewriteJob({
      baseUrl: 'http://x',
      nodeId: 'n1',
      canvasId: 'c',
      prompt: 'x',
      targetField: 'text',
      fetchImpl: f,
    })
    const values = calls[0]!.body.values as Record<string, unknown>
    expect(values.agentModel).toBeUndefined()
    expect(values.agentProvider).toBeUndefined()
  })

  it('409 = 该节点已有任务：给一句人话，不当静默失败', async () => {
    (globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage()
    const f = (async () =>
      new Response(JSON.stringify({ ok: false, error: '该节点已有任务在进行中' }), { status: 409 })) as unknown as typeof fetch
    const r = await submitAiRewriteJob({
      baseUrl: 'http://x',
      nodeId: 'n1',
      canvasId: 'c',
      prompt: 'x',
      targetField: 'barPrompt',
      fetchImpl: f,
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('已有任务在跑')
  })

  it('请求头带管理令牌，并带上登录 cookie（漏了就是后台 403）', async () => {
    (globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage()
    localStorage.setItem(ADMIN_TOKEN_KEY, 'tok-rewrite-2')
    const headers: Record<string, string> = {}
    let credentials: RequestCredentials | undefined
    const f = (async (_url: string, init: RequestInit) => {
      Object.assign(headers, init.headers as Record<string, string>)
      credentials = init.credentials
      return new Response(JSON.stringify({ ok: true, jobId: 'j2' }), { status: 200 })
    }) as unknown as typeof fetch
    await submitAiRewriteJob({
      baseUrl: 'http://x',
      nodeId: 'n1',
      canvasId: 'c',
      prompt: 'x',
      targetField: 'barPrompt',
      fetchImpl: f,
    })
    expect(headers[ADMIN_TOKEN_HEADER]).toBe('tok-rewrite-2')
    expect(credentials).toBe('include')
  })
})
