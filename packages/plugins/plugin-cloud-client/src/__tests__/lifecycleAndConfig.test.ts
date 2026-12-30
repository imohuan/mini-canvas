import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@plume-canvas/canvas-data'
import { cloudClientPlugin, onCanvasReady } from '../plugin'
import type { BarActionLike } from '../actions'

const SERVER_ACTION = { id: 'cloud:demo', title: '云端演示', nodeTypes: ['image'], needsPrompt: true }

function docStub() {
  return {
    getNodes: () => [] as unknown[],
    getEdges: () => [] as unknown[],
    getNode: () => undefined,
    replaceAll: () => {},
    types: { has: () => true },
  }
}

function saveStub() {
  const original = {
    canvas: { id: 'local-canvas' },
    resource: { id: 'local-resource' },
    config: { id: 'local-config' },
    shortcut: { id: 'local-shortcut' },
  }
  const current = new Map<string, unknown>(Object.entries(original))
  const history: Array<{ type: string; adapter: unknown }> = []
  return {
    original,
    current,
    history,
    save: {
      useAdapter(type: string, adapter: unknown) {
        current.set(type, adapter)
        history.push({ type, adapter })
      },
      get: async () => undefined,
      adapterOf: (type: string) => current.get(type),
      onAdapterChange: () => ({ dispose() {} }),
    },
  }
}

/** 真正落到 root ctx 的 node/bar 注册场（与真实 NodeBarService 同语义） */
function barService() {
  return {
    register(scope: unknown, a: BarActionLike) {
      const ctx = scope as { registryOf<T>(k: string): { add(k: string, v: T, o: { id: string }): void } }
      ctx.registryOf<BarActionLike>('node/bar').add(`actions/${a.id}`, a, { id: a.id })
    },
    registerApplier(scope: unknown, kind: string, fn: unknown) {
      const ctx = scope as { registryOf<T>(k: string): { has(k: string): boolean; add(k: string, v: T, o: { id: string }): void } }
      const field = ctx.registryOf<unknown>('node/bar')
      const key = `appliers/${kind}`
      if (field.has(key)) throw new Error('already registered')
      field.add(key, fn, { id: kind })
    },
  }
}

function installFakeGlobals() {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const u = String(url)
    calls.push({ url: u, ...(init ? { init } : {}) })
    const body = (() => {
      if (u.includes('/api/auth/status')) return { enabled: true, configured: true, authed: true, local: true }
      if (u.includes('/api/actions')) return { ok: true, version: 1, changed: true, actions: [SERVER_ACTION] }
      if (u.includes('/api/canvases/')) return { ok: true, nodes: [], edges: [], view: null, revision: 0 }
      return { ok: true }
    })()
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const RealES = globalThis.EventSource
  class FakeES {
    onmessage: ((ev: unknown) => void) | null = null
    onerror: (() => void) | null = null
    addEventListener(): void {}
    close(): void {}
  }
  ;(globalThis as unknown as { EventSource: unknown }).EventSource = FakeES
  return {
    calls,
    restore: () => {
      globalThis.fetch = realFetch
      if (RealES === undefined) delete (globalThis as unknown as { EventSource?: unknown }).EventSource
      else (globalThis as unknown as { EventSource: unknown }).EventSource = RealES
    },
  }
}

async function waitFor(pred: () => boolean, tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, 2))
  }
}

let restoreGlobals: (() => void) | null = null
afterEach(() => {
  restoreGlobals?.()
  restoreGlobals = null
  vi.restoreAllMocks()
})

function barKeys(ctx: Context): string[] {
  const field = ctx.registryOf<unknown>('node/bar')
  return field.keys().sort()
}

describe('cloud-client 画布会话生命周期：node/bar 条目归自己、退出/卸载时清理', () => {
  it('onCanvasReady 注册的动作/写入器在离开画布时被摘掉，adapter 恢复本地', async () => {
    const g = installFakeGlobals()
    restoreGlobals = g.restore
    const ctx = new Context()
    const { save, original, current } = saveStub()
    ctx.inject('save', save as never)
    ctx.inject('doc', docStub() as never)
    ctx.inject('nodeBar', barService() as never)
    ctx.plugin(cloudClientPlugin as never)
    await ctx.start()
    try {
      const off = onCanvasReady(ctx as never)
      await waitFor(() => barKeys(ctx).includes('actions/cloud:demo'))
      expect(barKeys(ctx)).toContain('actions/cloud:demo')
      expect(barKeys(ctx)).toContain('appliers/video')
      expect(barKeys(ctx)).toContain('appliers/audio')

      off?.()
      expect(barKeys(ctx), '离开画布后本插件的动作/写入器应全部摘掉').toEqual([])
      expect(current.get('config')).toBe(original.config)
      expect(current.get('shortcut')).toBe(original.shortcut)
    } finally {
      ctx.stop()
    }
  })

  it('插件卸载（ctx.stop）也会清理已注册的条目与模块级 shared', async () => {
    const g = installFakeGlobals()
    restoreGlobals = g.restore
    const ctx = new Context()
    const { save } = saveStub()
    ctx.inject('save', save as never)
    ctx.inject('doc', docStub() as never)
    ctx.inject('nodeBar', barService() as never)
    ctx.plugin(cloudClientPlugin as never)
    await ctx.start()
    onCanvasReady(ctx as never)
    await waitFor(() => barKeys(ctx).includes('actions/cloud:demo'))
    expect(barKeys(ctx)).toContain('actions/cloud:demo')

    ctx.stop()
    expect(barKeys(ctx), '插件卸载后不该残留 node/bar 条目').toEqual([])
  })
})

describe('cloud-client 设置变更：cfg 单一真源，适配器与轮询跟着换', () => {
  it('改 cloudClientBaseUrl 重建 config/shortcut KV 适配器并走新地址；改 pollMs 重启定时器', async () => {
    const g = installFakeGlobals()
    restoreGlobals = g.restore
    const intervals: Array<{ delay: unknown; handle: unknown }> = []
    const clears: unknown[] = []
    const realSetInterval = globalThis.setInterval
    const realClearInterval = globalThis.clearInterval
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
      const handle = realSetInterval(fn as never, delay as never, ...(args as never[]))
      intervals.push({ delay, handle })
      return handle
    }) as unknown as typeof setInterval)
    vi.spyOn(globalThis, 'clearInterval').mockImplementation(((handle?: unknown) => {
      clears.push(handle)
      return realClearInterval(handle as never)
    }) as unknown as typeof clearInterval)

    const ctx = new Context()
    const { save, current, history } = saveStub()
    ctx.inject('save', save as never)
    ctx.inject('doc', docStub() as never)
    ctx.inject('nodeBar', barService() as never)
    ctx.plugin(cloudClientPlugin as never)
    await ctx.start()
    const off = onCanvasReady(ctx as never)
    try {
      await waitFor(() => barKeys(ctx).includes('actions/cloud:demo'))
      const cfgBefore = current.get('config')
      const shortcutBefore = current.get('shortcut')
      expect(intervals.some((i) => i.delay === 8000)).toBe(true)

      const store = ctx.get<{ set(key: string, value: string | number | boolean): boolean }>('settings')
      store.set('cloudClientBaseUrl', 'http://new.example:9000')
      expect(current.get('config'), 'config KV 适配器应重建').not.toBe(cfgBefore)
      expect(current.get('shortcut'), 'shortcut KV 适配器应重建').not.toBe(shortcutBefore)
      expect(history.filter((h) => h.type === 'config').length).toBeGreaterThanOrEqual(2)
      expect(ctx.get<{ status(): { baseUrl: string } }>('cloud-client').status().baseUrl).toBe('http://new.example:9000')

      // 新适配器真的按新地址请求
      const cfgAdapter = current.get('config') as { set(k: string, v: unknown): Promise<void> }
      const beforeCalls = g.calls.length
      await cfgAdapter.set('config:probe', 1)
      const kvCall = g.calls.slice(beforeCalls).find((c) => c.url.includes('/api/kv/config/probe'))
      expect(kvCall?.url).toBe('http://new.example:9000/api/kv/config/probe')
      expect(kvCall?.init?.credentials).toBe('include')

      const timerBefore = intervals.filter((i) => i.delay === 8000).at(-1)?.handle
      store.set('cloudClientPollMs', 2000)
      expect(intervals.some((i) => i.delay === 2000), '改 pollMs 后应按新间隔重启定时器').toBe(true)
      expect(clears).toContain(timerBefore)
    } finally {
      off?.()
      ctx.stop()
    }
  })
})
