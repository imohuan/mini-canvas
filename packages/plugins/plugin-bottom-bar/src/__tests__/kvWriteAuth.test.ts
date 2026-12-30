/**
 * 底栏 KV 写入的鉴权守卫（保存 AI 动作 / 模型配置 / 提示词预设）。
 *
 * 这三处会打到跨源的 Agent 后台（resolveAgentBaseUrl），后台登录开启后写接口是 admin；
 * 漏带 token 或 cookie 的表现是「保存按钮点了没反应 / 预设静默落本地」。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { saveAiActions, saveAiModels, DEFAULT_AI_ACTIONS } from '../aiActions'
import { savePresets } from '../presetStore'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('底栏 KV 写入鉴权', () => {
  it('saveAiActions / saveAiModels / savePresets 带 x-admin-token 与 credentials include', async () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'plume_admin_token' ? 'tok-bar' : null),
      setItem: () => {},
      removeItem: () => {},
    })
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as typeof fetch

    await saveAiActions([...DEFAULT_AI_ACTIONS], { baseUrl: 'https://backend.example', fetchImpl })
    await saveAiModels({ default: null, perAction: {} }, { baseUrl: 'https://backend.example', fetchImpl })
    await savePresets([], { baseUrl: 'https://backend.example', fetchImpl, nodeType: 'image' })

    expect(calls).toHaveLength(3)
    for (const call of calls) {
      expect(call.url.startsWith('https://backend.example/api/kv/config/'), call.url).toBe(true)
      expect(call.init.method).toBe('PUT')
      expect(call.init.credentials).toBe('include')
      expect((call.init.headers as Record<string, string>)['x-admin-token']).toBe('tok-bar')
    }
  })
})
