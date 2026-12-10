import { describe, expect, it } from 'vitest'
import { a2uiRoutes } from '../server/routes/a2ui.js'
import { A2UIStore } from '../server/agent/a2uiStore.js'
import type { AgentKvPort } from '../server/ports.js'
import { GenerationDefaultsStore } from '../server/agent/generationDefaultsStore.js'

function fakeKv(): AgentKvPort {
  const data = new Map<string, unknown>()
  return {
    async get<T>(type: string, key: string): Promise<T | undefined> {
      return data.get(type + '/' + key) as T | undefined
    },
    async set(type: string, key: string, value: unknown): Promise<void> {
      data.set(type + '/' + key, value)
    },
  }
}

const schema = {
  type: 'object',
  properties: {
    ratio: { type: 'string', enum: ['1:1', '16:9'] },
    count: { type: 'integer', minimum: 1, maximum: 4 },
  },
}

describe('A2UI 路由', () => {
  it('component 模式生成、保存、读取、删除', async () => {
    const store = new A2UIStore(fakeKv(), () => 'canvas-agent')
    const app = a2uiRoutes(store, {} as never)

    const generated = await app.request('http://localhost/api/agent/a2ui/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ toolName: 'mcp__x__demo', schema, mode: 'component', title: '示例' }),
    })
    const genBody = (await generated.json()) as { ok: boolean; spec?: { fields?: unknown[] } }
    expect(genBody.ok).toBe(true)
    expect(genBody.spec?.fields).toHaveLength(2)

    const saved = await app.request('http://localhost/api/agent/a2ui', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(genBody.spec),
    })
    expect((await saved.json()) as { specs?: unknown[] }).toMatchObject({ ok: true, specs: [expect.any(Object)] })

    const listed = (await (await app.request('http://localhost/api/agent/a2ui')).json()) as {
      specs?: Array<{ toolName?: string }>
    }
    expect(listed.specs?.[0]?.toolName).toBe('mcp__x__demo')

    const removed = await app.request('http://localhost/api/agent/a2ui/mcp__x__demo', { method: 'DELETE' })
    expect((await removed.json()) as { specs?: unknown[] }).toEqual({ ok: true, specs: [] })
  })

  it('没有 SDK 时 HTML 生成明确报错，不写半成品', async () => {
    const store = new A2UIStore(fakeKv(), () => 'canvas-agent')
    const app = a2uiRoutes(store, {} as never)
    const res = await app.request('http://localhost/api/agent/a2ui/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ toolName: 'mcp__x__demo', schema, mode: 'html' }),
    })
    expect(res.status).toBe(503)
    expect(await store.list()).toEqual([])
  })

  /**
   * 「AI 翻译文案」开关（用户口径 2026-12-10）。
   *
   * 不勾「HTML 整页」时界面直接用 inputSchema，全是给 AI 看的英文。
   * 开了这个开关就**必须**走模型 —— 没装 SDK 要明确报错，不能悄悄给一份英文界面。
   */
  it('组件模式开「AI 翻译文案」但没装 SDK：明确报错，不给英文界面', async () => {
    const store = new A2UIStore(fakeKv(), () => 'canvas-agent')
    const app = a2uiRoutes(store, {} as never)
    const res = await app.request('http://localhost/api/agent/a2ui/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ toolName: 'mcp__x__demo', schema, mode: 'component', localize: true }),
    })
    expect(res.status).toBe(503)
    expect(await store.list()).toEqual([])
  })

  it('组件模式不开「AI 翻译文案」：不调用模型，直接按 schema 生成', async () => {
    const store = new A2UIStore(fakeKv(), () => 'canvas-agent')
    const app = a2uiRoutes(store, {} as never)
    const res = await app.request('http://localhost/api/agent/a2ui/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ toolName: 'mcp__x__demo', schema, mode: 'component' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; spec?: { fields?: unknown[]; title?: string } }
    expect(body.ok).toBe(true)
    expect(body.spec?.fields).toHaveLength(2)
  })

  it('生成默认参数可读可写', async () => {
    const store = new A2UIStore(fakeKv(), () => 'canvas-agent')
    const defaults = new GenerationDefaultsStore(fakeKv(), () => 'canvas-agent')
    const app = a2uiRoutes(store, {} as never, undefined, defaults)
    const body = {
      version: 1,
      byType: { image: { actionId: 'img', values: { ratio: '16:9' } } },
      byAction: {},
    }
    const put = await app.request('http://localhost/api/agent/generation-defaults', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    expect(((await put.json()) as { defaults?: { byType?: { image?: { actionId?: string } } } }).defaults?.byType?.image?.actionId).toBe('img')
    const get = await app.request('http://localhost/api/agent/generation-defaults')
    expect(((await get.json()) as { defaults?: { byType?: { image?: { values?: { ratio?: string } } } } }).defaults?.byType?.image?.values?.ratio).toBe('16:9')
  })
})
