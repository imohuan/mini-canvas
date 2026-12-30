import { describe, expect, it, vi } from 'vitest'
import { createHotReload, guessType, looksLikeUrl, originOf, pathOf, type HotReloadDeps } from './hotReload'
import { presenceStatusOf, type PresenceRowLike } from './hotReload'

/** 内存版 storage */
function memStorage(): { getItem(k: string): string | null; setItem(k: string, v: string): void } {
  const m = new Map<string, string>()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }
}

/** 假 EventSource：手动触发 onmessage / onerror */
function fakeES() {
  const made: Array<{ url: string; onmessage: ((e: { data: string }) => void) | null; onerror: (() => void) | null; onopen: (() => void) | null; closed: boolean; readyState: number; close(): void }> = []
  const create = (url: string) => {
    const es = {
      url,
      onmessage: null as ((e: { data: string }) => void) | null,
      onerror: null as (() => void) | null,
      onopen: null as (() => void) | null,
      closed: false,
      readyState: 1,
      close() { this.closed = true; this.readyState = 2 },
    }
    made.push(es)
    return es
  }
  return { made, create }
}

/** 假 WebSocket：手动触发 onmessage */
function fakeWS() {
  const made: Array<{ url: string; onmessage: ((e: { data: unknown }) => void) | null; onopen: (() => void) | null; onerror: (() => void) | null; closed: boolean; readyState: number; close(): void }> = []
  const create = (url: string) => {
    const ws = {
      url,
      onmessage: null as ((e: { data: unknown }) => void) | null,
      onopen: null as (() => void) | null,
      onerror: null as (() => void) | null,
      closed: false,
      readyState: 1,
      close() { this.closed = true; this.readyState = 3 },
    }
    made.push(ws)
    return ws
  }
  return { made, create }
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

describe('hotReload 纯函数', () => {
  it('pathOf 取路径名（去协议/主机/查询/哈希）', () => {
    expect(pathOf('http://h:8865/plugins/x/x.js?v=1')).toBe('/plugins/x/x.js')
    expect(pathOf('/plugins/x/x.js')).toBe('/plugins/x/x.js')
  })
  it('originOf 取源', () => {
    expect(originOf('http://h:5311/src/index.ts')).toBe('http://h:5311')
  })
  it('looksLikeUrl / guessType', () => {
    expect(looksLikeUrl('http://a/b.js')).toBe(true)
    expect(looksLikeUrl('style-library')).toBe(false)
    expect(guessType('http://127.0.0.1:5311')).toBe('vite') // 裸 host:port → vite
    expect(guessType('http://127.0.0.1:8865/api/plugin-events')).toBe('sse')
  })
})

describe('createHotReload', () => {
  function make(over: Partial<HotReloadDeps> = {}) {
    const reload = vi.fn(async () => {})
    const hr = createHotReload({ storage: memStorage(), reload, ...over })
    return { hr, reload }
  }

  it('addSource 存下来、并开始连（SSE）', async () => {
    const es = fakeES()
    const { hr } = make({ createEventSource: es.create })
    hr.addSource({ url: 'http://h:8865/api/plugin-events', label: '本机', type: 'sse', enabled: true })
    expect(es.made).toHaveLength(1)
    expect(es.made[0]!.url).toBe('http://h:8865/api/plugin-events')
    expect(hr.state.sources).toHaveLength(1)
  })

  it('SSE 收到 plugin-changed → 重装那个插件', async () => {
    const es = fakeES()
    const { hr, reload } = make({ createEventSource: es.create })
    hr.addSource({ url: 'http://h:8865/api/plugin-events', label: '本机', type: 'sse', enabled: true })
    es.made[0]!.onmessage!({ data: JSON.stringify({ type: 'plugin-changed', id: 'plugin-x', name: 'x' }) })
    await tick(5)
    expect(reload).toHaveBeenCalledWith('x')
    expect(hr.state.logs[0]!.action).toBe('reload')
  })

  it('SSE 连接中途断开（CLOSED）会自己重连', async () => {
    vi.useFakeTimers()
    const es = fakeES()
    const { hr } = make({ createEventSource: es.create })
    hr.addSource({ url: 'http://h:8865/api/plugin-events', label: '本机', type: 'sse', enabled: true })
    es.made[0]!.readyState = 2
    es.made[0]!.onerror!()
    await vi.advanceTimersByTimeAsync(3200)
    expect(es.made.length).toBeGreaterThanOrEqual(2) // 又连了一次
    vi.useRealTimers()
  })

  it('vite 源收到 update → 把该源上的插件全重装（去抖）', async () => {
    vi.useFakeTimers()
    const ws = fakeWS()
    const reload = vi.fn(async (_t: string) => {})
    const hr = createHotReload({ storage: memStorage(), reload, createWebSocket: ws.create, pluginsOnOrigin: async () => ['a', 'b'] })
    hr.addSource({ url: 'http://localhost:5311', label: 'vite', type: 'vite', enabled: true })
    expect(ws.made).toHaveLength(1)
    expect(ws.made[0]!.url).toBe('ws://localhost:5311/')
    // 连发三条 update → 去抖后只处理一轮
    ws.made[0]!.onmessage!({ data: JSON.stringify({ type: 'update' }) })
    ws.made[0]!.onmessage!({ data: JSON.stringify({ type: 'update' }) })
    ws.made[0]!.onmessage!({ data: JSON.stringify({ type: 'full-reload' }) })
    await vi.advanceTimersByTimeAsync(400)
    expect(reload.mock.calls.map((c) => c[0]).sort()).toEqual(['a', 'b'])
    vi.useRealTimers()
  })

  it('vite 源上查不到插件 → 记一条 error（不装作成功）', async () => {
    vi.useFakeTimers()
    const ws = fakeWS()
    const { hr, reload } = make({ createWebSocket: ws.create, pluginsOnOrigin: async () => [] })
    hr.addSource({ url: 'http://localhost:5311', type: 'vite', enabled: true, label: 'vite' })
    ws.made[0]!.onmessage!({ data: JSON.stringify({ type: 'update' }) })
    await vi.advanceTimersByTimeAsync(400)
    expect(reload).not.toHaveBeenCalled()
    expect(hr.state.logs.some((l) => l.action === 'error')).toBe(true)
    vi.useRealTimers()
  })

  it('停用（enabled=false）不连；启用后才连', () => {
    const es = fakeES()
    const { hr } = make({ createEventSource: es.create })
    const id = hr.addSource({ url: 'http://h:8865/api/plugin-events', type: 'sse', enabled: false, label: '' })
    expect(es.made).toHaveLength(0)
    hr.updateSource(id, { enabled: true })
    expect(es.made).toHaveLength(1)
  })

  it('removeSource 关掉连接并从列表移除', () => {
    const es = fakeES()
    const { hr } = make({ createEventSource: es.create })
    const id = hr.addSource({ url: 'http://h:8865/api/plugin-events', type: 'sse', enabled: true, label: '' })
    expect(es.made[0]!.closed).toBe(false)
    hr.removeSource(id)
    expect(es.made[0]!.closed).toBe(true)
    expect(hr.state.sources).toHaveLength(0)
  })

  it('持久化：新建的实例能读回上次的源', () => {
    const storage = memStorage()
    const a = createHotReload({ storage, reload: async () => {} })
    a.addSource({ url: 'http://h:1/api/plugin-events', label: 'x', type: 'sse', enabled: false })
    const b = createHotReload({ storage, reload: async () => {} })
    expect(b.state.sources).toHaveLength(1)
    expect(b.state.sources[0]!.url).toBe('http://h:1/api/plugin-events')
  })
})

/** 假 KV 通道：模拟宿主挂的 __plumeKvEvents，测试里手动触发一次通知 */
function fakeKvChannel() {
  let handler: ((e: { type: string; key: string }) => void) | undefined
  const registry = {
    subscribe(_path: string, onEvent: (e: { type: string; key: string }) => void) {
      handler = onEvent
      return () => { handler = undefined }
    },
  }
  return {
    registry,
    fire(e: { type: string; key: string }) { handler?.(e) },
  }
}

describe('watch 上报地址（value 里的 front）', () => {
  it('收到通知 → 读 value 的 front → 按地址重装（不再查清单）', async () => {
    const w = globalThis as Record<string, unknown>
    const kv = fakeKvChannel()
    w.__plumeKvEvents = kv.registry
    const calls: Array<{ url: string; name?: string }> = []
    try {
      // 清单：故意给一个**不同**的地址。若代码还在查清单，这里就会被用到 → 测试失败。
      const fetchImpl = (async (input: string | URL) => {
        const u = String(input)
        // key 里的冒号会被 encodeURIComponent 编码成 %3A
        if (decodeURIComponent(u).includes('/api/kv/config/plugin-watch:demo')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ value: { t: 1, front: 'http://other:9000/plugins/demo/dist.js' } }),
            headers: new Headers(),
            text: async () => '',
          } as Response
        }
        if (u.includes('/plugin-catalog.json')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ plugins: [{ id: 'demo', name: 'demo', url: '/plugins/demo/old.js' }] }),
            headers: new Headers(),
            text: async () => '',
          } as Response
        }
        // 产物探测：给一个长度，模拟"确实变了"
        return { ok: true, status: 200, headers: new Headers({ 'content-length': '123' }), json: async () => ({}), text: async () => '' } as Response
      }) as unknown as typeof fetch
      const originalFetch = globalThis.fetch
      globalThis.fetch = fetchImpl
      try {
        const hr = createHotReload({
          storage: memStorage(),
          reloadByUrl: async (name, url) => void calls.push({ name, url }),
          onReloaded: () => {},
        })
        hr.watchPluginChanges()
        kv.fire({ type: 'config', key: 'plugin-watch:demo' })
        await tick(30)
      } finally {
        globalThis.fetch = originalFetch
      }
      expect(calls, '必须用 value 里的 front，而不是清单里的地址').toHaveLength(1)
      expect(calls[0]).toEqual({ name: 'demo', url: 'http://other:9000/plugins/demo/dist.js' })
    } finally {
      delete w.__plumeKvEvents
    }
  })

  it('老格式（value 只有 t，没有地址）→ 退回清单反查，行为不变', async () => {
    const w = globalThis as Record<string, unknown>
    const kv = fakeKvChannel()
    w.__plumeKvEvents = kv.registry
    const calls: string[] = []
    try {
      const fetchImpl = (async (input: string | URL) => {
        const u = String(input)
        if (decodeURIComponent(u).includes('/api/kv/config/plugin-watch:demo')) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ value: { t: 1 } }), text: async () => '' } as Response
        }
        if (u.includes('/plugin-catalog.json')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ plugins: [{ id: 'demo', name: 'demo', url: '/plugins/demo/demo.js' }] }),
            text: async () => '',
          } as Response
        }
        return { ok: true, status: 200, headers: new Headers({ 'content-length': '9' }), json: async () => ({}), text: async () => '' } as Response
      }) as unknown as typeof fetch
      const originalFetch = globalThis.fetch
      globalThis.fetch = fetchImpl
      try {
        const hr = createHotReload({
          storage: memStorage(),
          reload: async (t) => void calls.push(t),
          onReloaded: () => {},
        })
        hr.watchPluginChanges()
        kv.fire({ type: 'config', key: 'plugin-watch:demo' })
        await tick(30)
      } finally {
        globalThis.fetch = originalFetch
      }
      expect(calls).toEqual(['demo'])
    } finally {
      delete w.__plumeKvEvents
    }
  })

  it('value 读取失败（404）→ 退回清单；两者都没有 → 记一条 error，不重装', async () => {
    const w = globalThis as Record<string, unknown>
    const kv = fakeKvChannel()
    w.__plumeKvEvents = kv.registry
    const calls: string[] = []
    try {
      const fetchImpl = (async () => ({ ok: false, status: 404, headers: new Headers(), json: async () => ({}), text: async () => '' } as Response)) as unknown as typeof fetch
      const originalFetch = globalThis.fetch
      globalThis.fetch = fetchImpl
      const hr = createHotReload({ storage: memStorage(), reload: async (t) => void calls.push(t) })
      try {
        hr.watchPluginChanges()
        // 两条都失败：value 404 + 清单 404
        const catalogHit = hr.state.logs.find((l) => l.detail.includes('清单'))
        void catalogHit
        kv.fire({ type: 'config', key: 'plugin-watch:demo' })
        await tick(30)
      } finally {
        globalThis.fetch = originalFetch
      }
      expect(calls).toEqual([])
      expect(hr.state.logs.some((l) => l.action === 'error')).toBe(true)
    } finally {
      delete w.__plumeKvEvents
    }
  })
})

describe('调试插件清单：是否已装只看内核里的唯一名字', () => {
  /** 造一份上报记录 + 假内核状态；不碰网络 */
  function boot(opts: { installed?: string[]; reports?: Record<string, unknown>; states?: Record<string, string> }) {
    const values = opts.reports ?? {}
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => opts.installed ?? [],
      fetchJson: async (url) => {
        const u = String(url)
        if (u.includes('/api/kv/config?values=1')) return { ok: true, type: 'config', keys: Object.keys(values), values }
        return { ok: true }
      },
    })
    return { hr, values }
  }

  it('上报里有、内核里没有 → 未安装', async () => {
    const { hr } = boot({ installed: [], reports: { 'plugin-watch:demo': { front: 'http://h/demo.js' } } })
    const rows = await hr.listDebugPlugins()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.name).toBe('demo')
    expect(rows[0]!.installed).toBe(false)
    expect(rows[0]!.front).toBe('http://h/demo.js')
  })

  it('内核里已有同名 → 已安装（名字就是唯一判据，不看谁装的）', async () => {
    const { hr } = boot({
      installed: ['demo', 'other'],
      reports: { 'plugin-watch:demo': { front: 'http://h/demo.js', t: 1 } },
    })
    const rows = await hr.listDebugPlugins()
    expect(rows[0]!.installed).toBe(true)
    expect(rows[0]!.at).toBe(1)
  })

  it('没有上报记录的插件不出现（调试清单只列上报过的）', async () => {
    const { hr } = boot({ installed: ['builtin-a', 'builtin-b'], reports: {} })
    expect(await hr.listDebugPlugins()).toEqual([])
  })

  it('非 plugin-watch: 前缀的 key 不混进来', async () => {
    const { hr } = boot({
      installed: [],
      reports: {
        'plugin-watch:demo': { front: 'http://h/demo.js' },
        'some-other-setting': { value: 1 },
      },
    })
    const rows = await hr.listDebugPlugins()
    expect(rows.map((r) => r.name)).toEqual(['demo'])
  })

  it('按名字排序（清单稳定，界面不跳来跳去）', async () => {
    const { hr } = boot({
      installed: [],
      reports: { 'plugin-watch:zeta': { front: 'http://h/z.js' }, 'plugin-watch:alpha': { front: 'http://h/a.js' } },
    })
    expect((await hr.listDebugPlugins()).map((r) => r.name)).toEqual(['alpha', 'zeta'])
  })

  it('同名只保留一行（就算上报记录写重了）', async () => {
    const { hr } = boot({ installed: [], reports: { 'plugin-watch:demo': { front: 'http://h/a.js' } } })
    const rows = await hr.listDebugPlugins()
    expect(rows.filter((r) => r.name === 'demo')).toHaveLength(1)
  })

  it('卸载：内核里有 → 先卸内核，再删上报记录', async () => {
    const w = globalThis as Record<string, unknown>
    const calls: string[] = []
    const { hr, values } = boot({ installed: ['demo'], reports: { 'plugin-watch:demo': { front: 'http://h/demo.js' } } })
    // 换一个带卸载钩子的实例（判据仍只看名字）
    const hr2 = createHotReload({
      storage: memStorage(),
      listInstalled: () => (values['plugin-watch:demo'] ? ['demo'] : []),
      uninstall: (n) => {
        calls.push('uninstall:' + n)
        delete values['plugin-watch:demo']
        return true
      },
      fetchJson: async (url, init) => {
        const u = String(url)
        if ((init?.method ?? 'GET') === 'DELETE') {
          calls.push('delete-record')
          delete values['plugin-watch:demo']
          return { ok: true }
        }
        return { ok: true, values }
      },
    })
    void hr
    // 前端卸完再删记录（顺序有意义：先卸再清，失败时记录还在，能重试）
    await hr2.uninstallDebugPlugin('demo')
    expect(calls).toEqual(['uninstall:demo', 'delete-record'])
    void w
  })

  it('卸载：内核里没有 → 不硬卸，也照样清记录（目标状态已达成）', async () => {
    const calls: string[] = []
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => [],
      uninstall: (n) => {
        calls.push('uninstall:' + n)
        return true
      },
      fetchJson: async (url, init) => {
        if ((init?.method ?? 'GET') === 'DELETE') calls.push('delete-record')
        return { ok: true, values: { 'plugin-watch:demo': { front: 'http://h/demo.js' } } }
      },
    })
    await hr.uninstallDebugPlugin('demo')
    expect(calls).toEqual(['delete-record'])
  })

  it('重装：已装同名 → 走「卸旧装新」这一条路（不会装出第二份）', async () => {
    const calls: Array<{ name: string; url: string }> = []
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => ['demo'],
      reloadByUrl: async (name, url) => void calls.push({ name, url }),
      onReloaded: () => {},
      fetchJson: async () => ({ ok: true, values: { 'plugin-watch:demo': { front: 'http://h/demo.js' } } }),
    })
    await hr.reinstallDebugPlugin('demo')
    expect(calls).toEqual([{ name: 'demo', url: 'http://h/demo.js' }])
  })

  it('重装：上报里有 server 绝对路径 → 直接按路径装后台，不复制文件', async () => {
    const installed: Array<{ file: string; id: string }> = []
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => ['demo'],
      reloadByUrl: async () => {},
      installServerFromPath: async (file, id) => {
        installed.push({ file, id })
        return { ok: true }
      },
      fetchJson: async () => ({
        ok: true,
        values: {
          'plugin-watch:demo': {
            front: 'http://localhost:5199/demo.js',
            server: 'D:/work/demo/dist/server.js',
          },
        },
      }),
    })
    await hr.reinstallDebugPlugin('demo')
    expect(installed).toEqual([{ file: 'D:/work/demo/dist/server.js', id: 'demo' }])
  })

  it('卸载：有 server 路径 → 连同后台一起按路径卸载', async () => {
    const calls: string[] = []
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => ['demo'],
      uninstall: () => true,
      uninstallServerFromPath: async (file, id) => {
        calls.push('server:' + id + ':' + file)
        return { ok: true }
      },
      fetchJson: async (_url, init) => {
        if ((init?.method ?? 'GET') === 'DELETE') calls.push('delete-record')
        return {
          ok: true,
          values: { 'plugin-watch:demo': { front: 'http://h/demo.js', server: 'D:/work/demo/dist/server.js' } },
        }
      },
    })
    await hr.uninstallDebugPlugin('demo')
    expect(calls).toEqual(['server:demo:D:/work/demo/dist/server.js', 'delete-record'])
  })

  it('重装：上报里没有前端地址 → 明确报错，不装半成品', async () => {
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => [],
      fetchJson: async () => ({ ok: true, values: { 'plugin-watch:demo': { t: 1 } } }),
    })
    await expect(hr.reinstallDebugPlugin('demo')).rejects.toThrow(/没有前端地址/)
  })

  it('重装：没有上报记录 → 明确报错（不按名字瞎猜）', async () => {
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => ['demo'],
      fetchJson: async () => ({ ok: true, values: {} }),
    })
    await expect(hr.reinstallDebugPlugin('demo')).rejects.toThrow(/没有这个插件的上报记录/)
  })
})

describe('调试监听状态（心跳 / 失联 / 未知）', () => {
  const okRow = (over: Partial<PresenceRowLike> = {}): PresenceRowLike => ({
    name: 'demo',
    instance: 'pid-1',
    state: 'watching',
    front: 'http://h/demo.js',
    lastSeenAt: 1_000_000,
    ageMs: 2_000,
    stale: false,
    instances: 1,
    multiple: false,
    ...over,
  })

  it('快照映射：在线 / 构建中 / 暂停 / 失败 / 失联 / 停止', () => {
    expect(presenceStatusOf(okRow())).toBe('online')
    expect(presenceStatusOf(okRow({ state: 'building' }))).toBe('building')
    expect(presenceStatusOf(okRow({ state: 'paused' }))).toBe('paused')
    expect(presenceStatusOf(okRow({ state: 'failed' }))).toBe('failed')
    expect(presenceStatusOf(okRow({ stale: true }))).toBe('stale')
    expect(presenceStatusOf(okRow({ state: 'stopped' }))).toBe('stopped')
  })

  it('失联优先于最后一条原文状态（进程崩了时最后可能还是 watching）', () => {
    expect(presenceStatusOf(okRow({ state: 'watching', stale: true }))).toBe('stale')
  })

  it('快照里没有这个插件 → unknown（旧版 watch / 没心跳），不能当作在线', () => {
    expect(presenceStatusOf(undefined)).toBe('unknown')
  })

  it('清单合并：有心跳用快照状态；没心跳仍列出来但标 unknown', async () => {
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => ['demo', 'legacy'],
      fetchJson: async (url) => {
        const u = String(url)
        if (u.includes('/api/kv/config?values=1')) {
          return {
            ok: true,
            values: {
              'plugin-watch:demo': { front: 'http://h/demo.js', t: 1 },
              'plugin-watch:legacy': { front: 'http://h/legacy.js', t: 2 },
            },
          }
        }
        if (u.includes('/api/plugin-presence')) {
          return { ok: true, staleAfterMs: 30000, now: 1_000_000, plugins: [okRow()] }
        }
        return { ok: true }
      },
    })
    const rows = await hr.listDebugPlugins()
    const demo = rows.find((r) => r.name === 'demo')!
    const legacy = rows.find((r) => r.name === 'legacy')!
    expect(demo.presence).toBe('online')
    expect(demo.presenceAgeMs).toBe(2000)
    expect(legacy.presence, '旧版 watch 没有心跳').toBe('unknown')
    expect(legacy.installed, '没心跳不影响「已安装」的判断').toBe(true)
  })

  it('后台没开在场通道（快照 404）→ 全部 unknown，不假装在线', async () => {
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => ['demo'],
      fetchJson: async (url) => {
        const u = String(url)
        if (u.includes('/api/kv/config?values=1')) {
          return { ok: true, values: { 'plugin-watch:demo': { front: 'http://h/demo.js' } } }
        }
        throw new Error('404')
      },
    })
    const rows = await hr.listDebugPlugins()
    expect(rows[0]!.presence).toBe('unknown')
  })

  it('多实例：instances>1 时带出来（界面要 warning）', async () => {
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => [],
      fetchJson: async (url) => {
        const u = String(url)
        if (u.includes('/api/kv/config?values=1')) {
          return { ok: true, values: { 'plugin-watch:demo': { front: 'http://h/demo.js' } } }
        }
        return { ok: true, staleAfterMs: 30000, now: 1, plugins: [okRow({ instances: 2, multiple: true })] }
      },
    })
    const row = (await hr.listDebugPlugins())[0]!
    expect(row.presenceInstances).toBe(2)
  })

  it('快照里的地址更新了 → 用快照的（比产物记录新）', async () => {
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => [],
      fetchJson: async (url) => {
        const u = String(url)
        if (u.includes('/api/kv/config?values=1')) {
          return { ok: true, values: { 'plugin-watch:demo': { front: 'http://old/demo.js' } } }
        }
        return { ok: true, staleAfterMs: 30000, now: 1, plugins: [okRow({ front: 'http://new/demo.js' })] }
      },
    })
    expect((await hr.listDebugPlugins())[0]!.front).toBe('http://new/demo.js')
  })

  it('配置了调试服务地址 → 订阅与快照走同一个后台（不能一个跨源、一个同源）', () => {
    const w = globalThis as Record<string, unknown>
    const paths: string[] = []
    w.__plumeKvEvents = {
      subscribe(path: string) {
        paths.push(path)
        return () => {}
      },
    }
    try {
      const hr = createHotReload({
        storage: memStorage(),
        backendUrl: 'http://127.0.0.1:8865',
        fetchJson: async () => ({ ok: true, staleAfterMs: 30000, now: 1, plugins: [] }),
      })
      hr.watchDebugPresence(() => {})
      expect(paths).toEqual(['http://127.0.0.1:8865/api/kv/events'])
    } finally {
      delete w.__plumeKvEvents
    }
  })
})

describe('通知稳定性：等长修改也要触发重装 + 失败要能看见', () => {
  /** 造一个「产物内容可变」的假世界；每次 fire 会读当前 text */
  function boot(content: { text: string }) {
    const w = globalThis as Record<string, unknown>
    let handler: ((e: { type: string; key: string }) => void) | undefined
    w.__plumeKvEvents = {
      subscribe(_p: string, onEvent: (e: { type: string; key: string }) => void) {
        handler = onEvent
        return () => { handler = undefined }
      },
    }
    const reloads: string[] = []
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => ['demo'],
      reloadByUrl: async (name) => void reloads.push(name),
      onReloaded: () => {},
      fetchJson: async (url, init) => {
        const u = String(url)
        if (u.includes('/api/kv/config/plugin-watch')) {
          return { ok: true, value: { front: 'http://h/demo.js', t: Date.now() } }
        }
        void init
        return { ok: true }
      },
    })
    // 覆盖全局 fetch：产物内容从 content.text 读，支持任意内容
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL) => {
      const u = String(input)
      if (u.includes('/api/kv/config/')) {
        return { ok: true, json: async () => ({ value: { front: 'http://h/demo.js' } }), text: async () => '' } as Response
      }
      return { ok: true, json: async () => ({}), text: async () => content.text } as Response
    }) as unknown as typeof fetch
    const fire = () => handler?.({ type: 'config', key: 'plugin-watch:demo' })
    const done = async () => {
      globalThis.fetch = originalFetch
      delete w.__plumeKvEvents
    }
    hr.watchPluginChanges()
    return { hr, reloads, fire, done }
  }

  it('内容等长但不同（v14 → v15）→ 必须重装（旧实现按长度比会静默丢弃）', async () => {
    const content = { text: 'version: v14' }
    const { reloads, fire, done } = boot(content)
    try {
      fire()
      await tick(30)
      expect(reloads, '第一次收到通知要重装').toEqual(['demo'])

      // 等长修改：长度完全相同，只有内容不同
      content.text = 'version: v15'
      expect(content.text.length).toBe('version: v14'.length)
      fire()
      await tick(30)
      expect(reloads, '等长修改也必须重装').toEqual(['demo', 'demo'])
    } finally {
      await done()
    }
  })

  it('内容真没变（重复通知）→ 不重复重装（防抖仍然有效）', async () => {
    const content = { text: 'same' }
    const { reloads, fire, done } = boot(content)
    try {
      fire()
      await tick(30)
      fire()
      await tick(30)
      expect(reloads).toEqual(['demo'])
    } finally {
      await done()
    }
  })

  it('重装失败 → 走 onReloadFailed（不再只写在日志里）', async () => {
    const w = globalThis as Record<string, unknown>
    let handler: ((e: { type: string; key: string }) => void) | undefined
    w.__plumeKvEvents = {
      subscribe(_p: string, onEvent: (e: { type: string; key: string }) => void) {
        handler = onEvent
        return () => { handler = undefined }
      },
    }
    const failures: Array<{ plugin: string; error: string }> = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL) => {
      const u = String(input)
      if (u.includes('/api/kv/config/')) {
        return { ok: true, json: async () => ({ value: { front: 'http://h/demo.js' } }), text: async () => '' } as Response
      }
      return { ok: true, json: async () => ({}), text: async () => 'boom' } as Response
    }) as unknown as typeof fetch
    try {
      const hr = createHotReload({
        storage: memStorage(),
        listInstalled: () => ['demo'],
        reloadByUrl: async () => {
          throw new Error('加载器炸了')
        },
        onReloaded: () => {},
        onReloadFailed: (info) => void failures.push({ plugin: info.plugin, error: info.error }),
        fetchJson: async () => ({ ok: true }),
      })
      hr.watchPluginChanges()
      handler?.({ type: 'config', key: 'plugin-watch:demo' })
      await tick(30)
      expect(failures).toHaveLength(1)
      expect(failures[0]!.plugin).toBe('demo')
      expect(failures[0]!.error).toContain('加载器炸了')
    } finally {
      globalThis.fetch = originalFetch
      delete w.__plumeKvEvents
    }
  })
})

describe('失联自动卸载（开关默认关）', () => {
  /** 造一个只回在场快照 + 记录删除的假后台 */
  function boot(presence: unknown, installed: string[]) {
    const calls: string[] = []
    let values: Record<string, unknown> = {
      'plugin-watch:demo': { front: 'http://h/demo.js' },
      'plugin-watch:other': { front: 'http://h/other.js' },
    }
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => installed,
      uninstall: (n) => {
        calls.push('uninstall:' + n)
        return true
      },
      fetchJson: async (url, init) => {
        const u = String(url)
        if ((init?.method ?? 'GET') === 'DELETE') {
          const tail = u.slice(u.lastIndexOf('plugin-watch') + 'plugin-watch'.length)
          const name = decodeURIComponent(tail.replace(/^%3A|^:/, ''))
          calls.push('delete-record:' + name)
          delete values['plugin-watch:' + name]
          return { ok: true }
        }
        if (u.includes('/api/plugin-presence')) return presence
        return { ok: true, values }
      },
    })
    return { hr, calls }
  }

  const snapshot = (rows: Array<{ name: string; stale: boolean; ageMs: number }>): unknown => ({
    ok: true,
    staleAfterMs: 30_000,
    now: 1,
    plugins: rows.map((r) => ({
      name: r.name,
      instance: 'i',
      state: 'watching',
      lastSeenAt: 1,
      ageMs: r.ageMs,
      stale: r.stale,
      instances: 1,
      multiple: false,
    })),
  })

  it('开关关着：失联也不卸任何东西', async () => {
    const { hr, calls } = boot(snapshot([{ name: 'demo', stale: true, ageMs: 120_000 }]), ['demo'])
    await hr.sweepStaleDebugPlugins()
    expect(calls).toEqual([])
    expect(hr.autoUninstallOnStale).toBe(false)
  })

  it('开关打开：失联的卸前端 + 删记录；在线的完全不碰', async () => {
    const { hr, calls } = boot(
      snapshot([
        { name: 'demo', stale: true, ageMs: 120_000 },
        { name: 'other', stale: false, ageMs: 2_000 },
      ]),
      ['demo', 'other'],
    )
    hr.setAutoUninstallOnStale(true)
    await tick(20) // 开关打开时自己先扫了一遍（异步），等它跑完再显式扫一次
    calls.length = 0
    await hr.sweepStaleDebugPlugins()
    expect(calls).toEqual([]) // 已经处理过，不重复卸
    expect(hr.autoUninstallOnStale).toBe(true)
  })

  it('开关打开后首次扫描：只卸失联那个，并清掉它的记录', async () => {
    const { hr, calls } = boot(
      snapshot([
        { name: 'demo', stale: true, ageMs: 120_000 },
        { name: 'other', stale: false, ageMs: 2_000 },
      ]),
      ['demo', 'other'],
    )
    hr.setAutoUninstallOnStale(true)
    await tick(20)
    expect(calls).toEqual(['uninstall:demo', 'delete-record:demo'])
  })

  it('失联但还没到超时阈值：不动（构建中 / 刚休眠不算）', async () => {
    const { hr, calls } = boot(snapshot([{ name: 'demo', stale: true, ageMs: 5_000 }]), ['demo'])
    hr.setAutoUninstallOnStale(true)
    await tick(20)
    expect(calls).toEqual([])
  })

  it('uninstallOne 返回 false 不标记、不删记录，下次还能重试', async () => {
    let attempts = 0
    let deletes = 0
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => ['demo'],
      uninstall: () => {
        attempts += 1
        return attempts >= 2
      },
      fetchJson: async (url, init) => {
        const u = String(url)
        if ((init?.method ?? 'GET') === 'DELETE') {
          deletes += 1
          return { ok: true }
        }
        if (u.includes('/api/plugin-presence')) {
          return snapshot([{ name: 'demo', stale: true, ageMs: 120_000 }])
        }
        return { ok: true, values: {} }
      },
    })
    hr.setAutoUninstallOnStale(true)
    await tick(30)
    expect(attempts).toBe(1)
    expect(deletes).toBe(0)
    // 第二轮还能再试，这次成功后才删记录
    await hr.sweepStaleDebugPlugins()
    expect(attempts).toBe(2)
    expect(deletes).toBe(1)
  })

  it('重新上报 / 重装后清除已自动卸载标记（后续再失联还能处理）', async () => {
    let uninstalls = 0
    let deletes = 0
    const values: Record<string, unknown> = { 'plugin-watch:demo': { front: 'http://h/demo.js' } }
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => ['demo'],
      uninstall: () => {
        uninstalls += 1
        return true
      },
      reloadByUrl: async () => {},
      onReloaded: () => {},
      fetchJson: async (url, init) => {
        const u = String(url)
        if ((init?.method ?? 'GET') === 'DELETE') {
          deletes += 1
          return { ok: true }
        }
        if (u.includes('/api/plugin-presence')) {
          return snapshot([{ name: 'demo', stale: true, ageMs: 120_000 }])
        }
        return { ok: true, values }
      },
    })
    hr.setAutoUninstallOnStale(true)
    await tick(30)
    expect(uninstalls).toBe(1)
    expect(deletes).toBe(1)

    await hr.reinstallDebugPlugin('demo')
    await hr.sweepStaleDebugPlugins()
    expect(uninstalls).toBe(2)
    expect(deletes).toBe(2)
  })

  it('手动卸载时 uninstallOne 返回 false → 报错且不删记录', async () => {
    let deletes = 0
    const hr = createHotReload({
      storage: memStorage(),
      listInstalled: () => ['demo'],
      uninstall: () => false,
      fetchJson: async (_url, init) => {
        if ((init?.method ?? 'GET') === 'DELETE') {
          deletes += 1
          return { ok: true }
        }
        return { ok: true, values: { 'plugin-watch:demo': { front: 'http://h/demo.js' } } }
      },
    })
    await expect(hr.uninstallDebugPlugin('demo')).rejects.toThrow(/未卸载/)
    expect(deletes).toBe(0)
  })
})

describe('调试服务地址：上报读取与事件流都走 backendUrl', () => {
  it('watchPluginChanges 订阅与 readWatchReport 都用配置的绝对地址（并带 cookie）', async () => {
    const w = globalThis as Record<string, unknown>
    let handler: ((e: { type: string; key: string }) => void) | undefined
    const paths: string[] = []
    w.__plumeKvEvents = {
      subscribe(path: string, onEvent: (e: { type: string; key: string }) => void) {
        paths.push(path)
        handler = onEvent
        return () => { handler = undefined }
      },
    }
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const u = String(input)
      calls.push({ url: u, ...(init ? { init } : {}) })
      if (decodeURIComponent(u).includes('/api/kv/config/plugin-watch:demo')) {
        return { ok: true, json: async () => ({ value: { front: 'http://h/demo.js', t: 1 } }), text: async () => '' } as Response
      }
      return { ok: true, json: async () => ({}), text: async () => 'same' } as Response
    }) as unknown as typeof fetch
    try {
      const hr = createHotReload({
        storage: memStorage(),
        backendUrl: 'http://127.0.0.1:8865',
        reloadByUrl: async () => {},
        onReloaded: () => {},
      })
      hr.watchPluginChanges()
      expect(paths).toEqual(['http://127.0.0.1:8865/api/kv/events'])
      handler?.({ type: 'config', key: 'plugin-watch:demo' })
      await tick(30)
      const reportCall = calls.find((c) => decodeURIComponent(c.url).includes('/api/kv/config/plugin-watch:demo'))
      expect(reportCall, '没有读 watch 上报').toBeTruthy()
      expect(reportCall!.url.startsWith('http://127.0.0.1:8865/api/kv/config/')).toBe(true)
      expect(reportCall!.init?.credentials).toBe('include')
    } finally {
      globalThis.fetch = originalFetch
      delete w.__plumeKvEvents
    }
  })

  it('没有共享通道时 EventSource 也连 backendUrl 并带 withCredentials', () => {
    const w = globalThis as Record<string, unknown>
    delete w.__plumeKvEvents
    const made: Array<{ url: string; opts?: unknown }> = []
    const OriginalES = globalThis.EventSource
    class FakeES {
      onmessage: ((ev: { data: string }) => void) | null = null
      constructor(url: string, opts?: unknown) {
        made.push({ url, opts })
      }
      close(): void {}
    }
    ;(globalThis as unknown as { EventSource: unknown }).EventSource = FakeES
    try {
      const hr = createHotReload({ storage: memStorage(), backendUrl: 'http://127.0.0.1:8865' })
      const stop = hr.watchPluginChanges()
      expect(made).toHaveLength(1)
      expect(made[0]!.url).toBe('http://127.0.0.1:8865/api/kv/events')
      expect(made[0]!.opts).toEqual({ withCredentials: true })
      stop()
    } finally {
      if (OriginalES === undefined) delete (globalThis as unknown as { EventSource?: unknown }).EventSource
      else (globalThis as unknown as { EventSource: unknown }).EventSource = OriginalES
    }
  })
})

