/**
 * hotReload —— 「热重载」的**数据层**（无 Vue、无 DOM 以外的依赖；可单测）。
 *
 * ## 它解决什么
 *
 * 开发期想"改完插件就能在浏览器里看到"，本质上要做一件事：
 * **某个地址上的产物变了 → 把对应的插件重装一遍**。
 *
 * 但地址不止一种，来源也不止一处：
 * - cloud-server 的 **SSE**（`/api/plugin-events`）：它盯着本机插件目录，产物一变就推一条。
 * - **vite dev server** 的 HMR（`/@vite/client`）：插件单独起 dev 时，它自带"有文件变了"的通知。
 *
 * 所以本模块把"来源"抽象成两种，各自能接，且**可以同时接多条**（地址不同源也行）：
 *
 *   type: 'sse'    → 连一条 SSE，收到 plugin-changed 就重装那个插件
 *   type: 'vite'   → 连 vite 的 HMR ws，收到 update/full-reload 就重装**整源的所有模块**
 *                    （vite 的 dev 地址天然支持一个源下多个插件/组件：一次连接覆盖全部）
 *
 * ## 为什么不需要手填"要重装哪个插件"
 *
 * - SSE：事件里直接带 `id / name`，照着重装即可。
 * - vite：HMR 只说"某个模块变了"，不说"那是哪个插件"。做法是**按 dev 地址反查清单** ——
 *   清单里的产物地址若落在同一个 origin 上，就是"这个源里的插件"，全重装一遍。
 *   于是"一个 vite 源支持多个插件"是自然的（一次连接、全源重载）。
 *
 * ## 与 window.PlumePlugin.reload 的关系
 *
 * 本模块**不重复实现重装**，只调用已有的 `window.PlumePlugin.reload`。
 * 这样"怎么卸旧装新 / 怎么查清单 / 怎么纠错"只有一份实现。
 */

export type {
  DebugPluginRow,
  DebugPresenceStatus,
  HotReload,
  HotReloadDeps,
  HotReloadLogEntry,
  HotReloadSource,
  HotReloadState,
  PluginWatchReport,
  PresenceRowLike,
  PresenceSnapshot,
} from './hotReloadTypes'
export {
  PLUGIN_WATCH_PREFIX,
  PRESENCE_KEY,
  SOURCES_KEY,
  guessType,
  looksLikeUrl,
  originOf,
  pathOf,
  presenceStatusOf,
  withAdminToken,
} from './hotReloadTypes'
import type {
  DebugPluginRow,
  HotReload,
  HotReloadDeps,
  HotReloadLogEntry,
  HotReloadSource,
  HotReloadState,
  PluginWatchReport,
  PresenceSnapshot,
} from './hotReloadTypes'
import {
  PLUGIN_WATCH_PREFIX,
  PRESENCE_KEY,
  SOURCES_KEY,
  guessType,
  looksLikeUrl,
  originOf,
  presenceStatusOf,
  withAdminToken,
} from './hotReloadTypes'

/**
 * 建一个热重载管理器（单例语义：宿主只建一个、挂 window）。
 */
export function createHotReload(deps: HotReloadDeps = {}): HotReload {
  const storage = deps.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)

  /** 运行时状态（这里不依赖 Vue；界面用 reactive 包一层即可） */
  const state: HotReloadState = {
    sources: loadSources(),
    logs: [],
    ready: typeof window !== 'undefined',
  }

  let seq = state.sources.reduce((m, s) => Math.max(m, s.id), 0)
  /** id → 已建的连接（便于 reconnect/stop 时精确关掉） */
  const live = new Map<number, () => void>()

  function loadSources(): HotReloadSource[] {
    try {
      const raw = storage?.getItem(SOURCES_KEY)
      const arr = raw ? (JSON.parse(raw) as unknown) : []
      if (!Array.isArray(arr)) return []
      return arr
        .filter((x): x is HotReloadSource => !!x && typeof (x as HotReloadSource).url === 'string')
        .map((x, i) => ({
          id: typeof x.id === 'number' ? x.id : i + 1,
          label: typeof x.label === 'string' ? x.label : '',
          url: x.url,
          type: x.type === 'vite' ? 'vite' : 'sse',
          enabled: x.enabled !== false,
        }))
    } catch {
      return []
    }
  }
  function persist(): void {
    try {
      storage?.setItem(SOURCES_KEY, JSON.stringify(state.sources))
    } catch {
      /* 配额/隐私模式：本次会话仍生效 */
    }
  }

  function log(entry: Omit<HotReloadLogEntry, 'at'>): void {
    state.logs = [{ at: Date.now(), ...entry }, ...state.logs].slice(0, 200)
  }

  /** 调试这一侧的后台基地址（空 = 同源）；拼路径时去掉尾斜杠 */
  function backend(path: string): string {
    const base = (deps.backendUrl ?? '').trim().replace(/\/+$/, '')
    return base ? base + path : path
  }

  /** 默认重装：转发 window.PlumePlugin.reload */
  async function defaultReload(target: string): Promise<void> {
    const w = globalThis as unknown as { PlumePlugin?: { reload(t: string): Promise<unknown> } }
    if (!w.PlumePlugin?.reload) throw new Error('window.PlumePlugin 不在（宿主未挂热重载器）')
    await w.PlumePlugin.reload(target)
  }

  /** 内核里当前装了哪些插件（唯一名字）。缺省读宿主门面。 */
  function installedList(): string[] {
    if (deps.listInstalled) return deps.listInstalled()
    const w = globalThis as unknown as { PlumeUI?: { listPlugins?(): string[] } }
    try {
      return w.PlumeUI?.listPlugins?.() ?? []
    } catch {
      return []
    }
  }

  /** 内核运行态（active / pending / failed） */
  function runtimeStateOf(name: string): string | undefined {
    const w = globalThis as unknown as {
      PlumeUI?: { inspectPlugins?(): Array<{ name: string; state?: string }> }
    }
    try {
      return w.PlumeUI?.inspectPlugins?.().find((p) => p.name === name)?.state
    } catch {
      return undefined
    }
  }

  /** 从内核卸一个插件；缺省走宿主门面（核心插件会抛错，原样透出） */
  function uninstallOne(name: string): boolean {
    if (deps.uninstall) return deps.uninstall(name)
    const w = globalThis as unknown as { PlumeUI?: { uninstallPlugin?(n: string): boolean } }
    if (!w.PlumeUI?.uninstallPlugin) throw new Error('window.PlumeUI 不在（宿主未就绪）')
    return w.PlumeUI.uninstallPlugin(name)
  }

  /**
   * 默认「按地址重装」：把地址交给宿主的 reload，让加载器直接照它拉产物。
   *
   * 为什么要按名字 + 地址分开传：宿主需要知道**卸哪个**（name）与**从哪装**（url）。
   * 只传地址时，宿主也能从产物里读出名字，但那份清单反查就绕回来了 —— 名字由 key 已经给出，没必要。
     * 老宿主不认识这个选项时退回"把地址当 target"的旧用法（它本来就支持按地址重装）。
   */
  async function defaultReloadByUrl(name: string, url: string): Promise<void> {
    const w = globalThis as unknown as {
      PlumePlugin?: {
        reload(t: string, opts?: { url?: string; name?: string }): Promise<unknown>
      }
    }
    if (!w.PlumePlugin?.reload) throw new Error('window.PlumePlugin 不在（宿主未挂热重载器）')
    // 名字 + 地址一起给：名字用来卸旧（内核按名字索引），地址用来拿新产物。
    await w.PlumePlugin.reload(url, { url, name })
  }
  function reloadOne(target: string): Promise<void> {
    return (deps.reload ?? defaultReload)(target)
  }

  /** 自动重装成功后的视觉提示（由宿主注入；缺省只写 console） */
  function notifyReloaded(plugin: string, sourceLabel: string): void {
    if (deps.onReloaded) {
      deps.onReloaded({ plugin, sourceLabel })
      return
    }
    // 数据层不认识具体通知库：没注入就只留一条日志，不影响重装本身。
    console.info('[hot-reload] 已重装 ' + plugin + '（来源：' + (sourceLabel || '未知来源') + '）')
  }

  /** 自动重装失败后的提示（由宿主注入；缺省只写 console） */
  function notifyFailed(plugin: string, error: string, sourceLabel = 'watch'): void {
    if (deps.onReloadFailed) {
      deps.onReloadFailed({ plugin, sourceLabel, error })
      return
    }
    console.warn('[hot-reload] 重装失败 ' + plugin + '：' + error.slice(0, 200))
  }

  /** 默认反查：从 /plugin-catalog.json 里挑出"产物地址落在该 origin"的插件名 */
  async function defaultPluginsOnOrigin(origin: string): Promise<string[]> {
    const res = await fetch('/plugin-catalog.json', { headers: { accept: 'application/json' } })
    if (!res.ok) return []
    const body = (await res.json()) as { plugins?: Array<{ name?: string; url?: string }> }
    return (body.plugins ?? [])
      .filter((p) => typeof p.url === 'string' && p.url && originOf(p.url) === origin)
      .map((p) => p.name ?? '')
      .filter(Boolean)
  }

  /** 连一条源；返回停止函数 */
  function connect(source: HotReloadSource): () => void {
    if (source.type === 'vite') return connectVite(source)
    return connectSse(source)
  }

  /** SSE：收到 plugin-changed 就重装那个插件（事件自带 id/name） */
  function connectSse(source: HotReloadSource): () => void {
    const create =
      deps.createEventSource ??
      ((url: string) => new EventSource(url) as unknown as ReturnType<NonNullable<HotReloadDeps['createEventSource']>>)
    let es: ReturnType<NonNullable<HotReloadDeps['createEventSource']>>
    try {
      es = create(source.url)
    } catch (err) {
      log({ sourceId: source.id, sourceLabel: source.label, action: 'error', detail: String(err) })
      return () => {}
    }
    let closed = false
    let retry: ReturnType<typeof setTimeout> | null = null
    es.onopen = () => log({ sourceId: source.id, sourceLabel: source.label, action: 'connected', detail: source.url })
    es.onmessage = (ev: { data: string }) => {
      let e: { type?: string; id?: string; name?: string }
      try {
        e = JSON.parse(ev.data)
      } catch {
        return
      }
      if (e?.type !== 'plugin-changed') return
      const target = e.name || e.id || ''
      if (!target) return
      void reloadOne(target)
        .then(() => {
          log({ sourceId: source.id, sourceLabel: source.label, action: 'reload', detail: target })
          notifyReloaded(target, source.label)
        })
        .catch((err) => log({ sourceId: source.id, sourceLabel: source.label, action: 'error', detail: String(err) }))
    }
    es.onerror = () => {
      if (closed) return
      if (es.readyState === 2 /* CLOSED */) {
        log({ sourceId: source.id, sourceLabel: source.label, action: 'disconnected', detail: source.url })
        if (retry) clearTimeout(retry)
        retry = setTimeout(() => {
          if (!closed) {
            const next = connectSse(source)
            live.set(source.id, () => {
              next()
              closed = true
            })
          }
        }, 3000)
      }
    }
    return () => {
      closed = true
      if (retry) clearTimeout(retry)
      try {
        es.close()
      } catch {
        /* 忽略 */
      }
    }
  }

  /**
   * vite：连 dev server 的 HMR ws，收到"有更新"就把该源上的插件全重装。
   *
   * 为什么全重装而不是精确到某个：vite 的 HMR 消息只说"某模块变了"，不说插件名；
   * 而"一个 vite 源 = 一个开发中的插件（或一组）"，全重装一遍最简单可靠，
   * 也正好满足"一个源支持多个插件/组件"。
   */
  function connectVite(source: HotReloadSource): () => void {
    const origin = originOf(source.url)
    // vite 的 HMR 客户端连的是 ws://host:port（vite 自己握手时带 token，浏览器端用它的 client 就自动带）
    const wsUrl = origin.replace(/^http/i, 'ws') + '/'
    const create =
      deps.createWebSocket ?? ((url: string) => new WebSocket(url) as unknown as ReturnType<NonNullable<HotReloadDeps['createWebSocket']>>)
    let ws: ReturnType<NonNullable<HotReloadDeps['createWebSocket']>>
    try {
      ws = create(wsUrl)
    } catch (err) {
      log({ sourceId: source.id, sourceLabel: source.label, action: 'error', detail: String(err) })
      return () => {}
    }
    let closed = false
    let debounce: ReturnType<typeof setTimeout> | null = null
    ws.onopen = () => log({ sourceId: source.id, sourceLabel: source.label, action: 'connected', detail: wsUrl })
    ws.onmessage = (ev: { data: unknown }) => {
      // vite HMR 消息形如 {"type":"update","updates":[…]} / {"type":"full-reload"}
      let msg: { type?: string }
      try {
        msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : (ev.data as { type?: string })
      } catch {
        return
      }
      if (msg?.type !== 'update' && msg?.type !== 'full-reload') return
      // 去抖：一次保存会连发好几条 update，等 250ms 一起处理，避免连着重装好几遍
      if (debounce) clearTimeout(debounce)
      debounce = setTimeout(() => {
        if (closed) return
        void reloadAllOnOrigin(source)
      }, 250)
    }
    ws.onerror = () => {
      if (!closed) log({ sourceId: source.id, sourceLabel: source.label, action: 'error', detail: 'vite HMR 连接失败：' + wsUrl })
    }
    return () => {
      closed = true
      if (debounce) clearTimeout(debounce)
      try {
        ws.close()
      } catch {
        /* 忽略 */
      }
    }
  }

  /** 重装某个源（该 origin）上的全部插件 */
  async function reloadAllOnOrigin(source: HotReloadSource): Promise<void> {
    let names: string[] = []
    try {
      names = await (deps.pluginsOnOrigin ?? defaultPluginsOnOrigin)(originOf(source.url))
    } catch (err) {
      log({ sourceId: source.id, sourceLabel: source.label, action: 'error', detail: '查清单失败：' + String(err) })
      return
    }
    if (!names.length) {
      log({ sourceId: source.id, sourceLabel: source.label, action: 'error', detail: '该地址上没有可重装的插件（清单里找不到）' })
      return
    }
    for (const n of names) {
      try {
        await reloadOne(n)
        log({ sourceId: source.id, sourceLabel: source.label, action: 'reload', detail: n })
        notifyReloaded(n, source.label)
      } catch (err) {
        log({ sourceId: source.id, sourceLabel: source.label, action: 'error', detail: n + '：' + String(err) })
      }
    }
  }

  // ===== 公开动作 =====

  function stopSource(id: number): void {
    const stop = live.get(id)
    if (stop) {
      stop()
      live.delete(id)
    }
  }

  function startSource(source: HotReloadSource): void {
    stopSource(source.id)
    if (!source.enabled || !source.url || !looksLikeUrl(source.url)) return
    live.set(source.id, connect(source))
  }

  function addSource(input: Omit<HotReloadSource, 'id'> & { id?: number }): number {
    seq += 1
    const src: HotReloadSource = {
      id: input.id ?? seq,
      label: input.label ?? '',
      url: input.url ?? '',
      type: input.type ?? guessType(input.url ?? ''),
      enabled: input.enabled !== false,
    }
    state.sources = [...state.sources, src]
    persist()
    startSource(src)
    return src.id
  }

  function removeSource(id: number): void {
    stopSource(id)
    state.sources = state.sources.filter((s) => s.id !== id)
    persist()
  }

  function updateSource(id: number, patch: Partial<Omit<HotReloadSource, 'id'>>): void {
    state.sources = state.sources.map((s) => (s.id === id ? { ...s, ...patch } : s))
    persist()
    const next = state.sources.find((s) => s.id === id)
    if (next) startSource(next) // 地址/开关变了就重连
  }

  function reconnect(): void {
    for (const s of state.sources) startSource(s)
  }

  function stopAll(): void {
    for (const id of [...live.keys()]) stopSource(id)
  }

  function clearLogs(): void {
    state.logs = []
  }

  // ==================== 插件产物变更监听（KV 通知通道，最终形态） ====================
  //
  // 用户口径的完整链路（已实测可行）：
  //   watch 工具：盯 src → 变了 build → build 成功后 PUT /api/kv/config/plugin-watch:<插件名>
  //             值 = { t, front, server }（**地址由上报方给出**，见 PLUGIN_WATCH_PREFIX）
  //   后台：      kv 写 → /api/kv/events 推 {type:'config', key:'plugin-watch:<名>'}（现成，零改动）
  //   画布：      这里监听该前缀 → GET 该 key 读值 → 有 front 就按它重装（不再查清单）
  //
  // 为什么不直接信通知：同一个 watch 进程的多次构建可能乱序到达（SSE 无序保证），
  // HEAD 的 Last-Modified 是权威顺序 —— 旧通知到达时对比发现"没变"就静默丢弃。
  // 为什么先 GET 再判断：事件**有意不带值**（见 routes/events.ts，避免大 payload 在通道里搬），
  // 所以地址只能收到通知后现读一次。读回来的值里既有地址也有 t。

  /** 产物签名缓存：插件名 → 上次见到的值（内容哈希，见 signatureOf） */
  const lastModifiedBy = new Map<string, string>()

  /**
   * 产物签名：**内容哈希**（FNV-1a）。
   *
   * 为什么不用 Content-Length：等长修改（v14→v15、改文案不增减字数）长度完全不变，
   * 会被当成「没变」静默跳过 —— 真机表现为「有时有通知有时没有」（用户实测）。
   * 内容哈希对任何字节变化都敏感。成本：只在收到通知时拉一次全文（~百 KB），可接受。
   */
  function signatureOf(text: string): string {
    let h = 0x811c9dc5
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 0x01000193)
    }
    return (h >>> 0).toString(36) + ':' + text.length.toString(36)
  }

  /**
   * 读 watch 上报的那条记录（key = plugin-watch:<插件名>）。
   *
   * 返回 undefined 表示读不到（未保存 / 网络失败）。值里的 front/server 可能是缺省的
   * —— 老版本 watch 只写 t，这里必须能继续跑。
   */
  async function readWatchReport(pluginName: string): Promise<PluginWatchReport | undefined> {
    try {
      const res = await fetch(backend('/api/kv/config/' + encodeURIComponent(PLUGIN_WATCH_PREFIX + pluginName)), {
        headers: { accept: 'application/json' },
        cache: 'no-store',
        credentials: 'include',
      })
      if (!res.ok) return undefined
      const body = (await res.json()) as { value?: unknown }
      const v = body?.value
      if (!v || typeof v !== 'object') return undefined
      const r = v as PluginWatchReport
      const front = typeof r.front === 'string' ? r.front : undefined
      const server = typeof r.server === 'string' ? r.server : undefined
      return {
        ...(typeof r.t === 'number' ? { t: r.t } : {}),
        ...(front ? { front } : {}),
        ...(server ? { server } : {}),
      }
    } catch {
      return undefined
    }
  }

  /** 从清单按名字/目录名找产物地址（reload 的 target 可能是运行名，产物地址在清单里） */
  async function catalogUrlOf(target: string): Promise<string | undefined> {
    try {
      const res = await fetch('/plugin-catalog.json', { headers: { accept: 'application/json' } })
      if (!res.ok) return undefined
      const body = (await res.json()) as { plugins?: Array<{ id?: string; name?: string; url?: string }> }
      const hit = (body.plugins ?? []).find((p) => p.name === target || p.id === target)
      return hit?.url || undefined
    } catch {
      return undefined
    }
  }

  /**
   * 收到某插件的变更通知：先读上报值，再决定按哪个地址重装。
   *
   * 优先级：值里的 `front`（上报方声明的地址）> 清单反查（老格式兼容）。
   * 对比基准是上次**自己拉的**那次（不是通知里的时间戳 —— SSE 无序，通知里的值不可信）。
   */
  async function handlePluginWatchEvent(pluginName: string): Promise<void> {
    const report = await readWatchReport(pluginName)
    // watch 又写入了新上报：解除「已自动卸载」去重标记，后续再失联还能按新状态处理
    if (report) autoUninstalled.delete(pluginName)
    const declared = report?.front?.trim()
    // 有上报地址就用它；没有（老格式 / 读取失败）才退回清单 —— 老插件不受影响。
    const url = declared || (await catalogUrlOf(pluginName))
    if (!url) {
      log({
        sourceId: 0,
        sourceLabel: 'kv-plugin-watch',
        action: 'error',
        detail: pluginName + '：通知里没有地址，清单里也找不到产物地址',
      })
      return
    }
    // 产物签名：**拉全文算内容哈希**。
    // 曾经用 Content-Length 比对，等长修改（v14→v15、改文案不增减字数）会被当成「没变」
    // 静默丢弃 —— 真机表现就是「有时有通知、有时没有」。内容哈希对任何字节变化都敏感。
    // 拿不到内容时**不跳过**：宁可多重装一次，也不要静默吞掉用户的修改。
    try {
      const probe = await fetch(url, { cache: 'no-store' })
      if (probe.ok) {
        const sig = signatureOf(await probe.text())
        const prev = lastModifiedBy.get(pluginName)
        if (prev !== undefined && prev === sig) return // 真的重复通知（没变）：静默丢弃
        lastModifiedBy.set(pluginName, sig)
      }
    } catch (err) {
      // 探测失败不等于产物没变：继续往下重装（加载器自己会报明确的错）
      log({ sourceId: 0, sourceLabel: 'kv-plugin-watch', action: 'error', detail: pluginName + '：探测失败，仍尝试重装 ' + String(err) })
    }
    try {
      // 有上报地址 → 直接照它拉新产物（不看清单、不看名字对应的目录）
      if (declared) {
        if (deps.reloadByUrl) await deps.reloadByUrl(pluginName, declared)
        else if (deps.reload) await reloadOne(declared)
        else await defaultReloadByUrl(pluginName, declared)
      } else {
        await reloadOne(pluginName)
      }
      log({
        sourceId: 0,
        sourceLabel: 'kv-plugin-watch',
        action: 'reload',
        detail: pluginName + (declared ? '（按上报地址）' : '（清单反查）'),
      })
      notifyReloaded(pluginName, declared ? 'watch 上报地址' : 'kv-plugin-watch')
    } catch (err) {
      const msg = String(err)
      log({ sourceId: 0, sourceLabel: 'kv-plugin-watch', action: 'error', detail: pluginName + '：' + msg })
      // 失败也要让用户看见：静默失败 = 以为热重载坏了却不知道原因
      notifyFailed(pluginName, msg)
    }
  }

  /** KV 通知监听状态（幂等：多次 watchPluginChanges 只连一条） */
  let kvWatchStarted = false
  let kvWatchStop: (() => void) | null = null

  function watchPluginChanges(): () => void {
    if (kvWatchStarted && kvWatchStop) return kvWatchStop
    kvWatchStarted = true
    const w = globalThis as unknown as {
      __plumeKvEvents?: { subscribe(path: string, onEvent: (e: { type: string; key: string }) => void): () => void }
    }
    const shared = w.__plumeKvEvents
    const KEY_PREFIX = 'plugin-watch:'
    const onEvent = (e: { type: string; key: string }): void => {
      if (e.type !== 'config') return
      if (!e.key.startsWith(KEY_PREFIX)) return
      const pluginName = e.key.slice(KEY_PREFIX.length)
      if (pluginName) void handlePluginWatchEvent(pluginName)
    }
    const eventsPath = backend('/api/kv/events')
    if (shared && typeof shared.subscribe === 'function') {
      // 复用宿主共享连接（cloud-client 同款做法，防连接爆表）
      kvWatchStop = shared.subscribe(eventsPath, onEvent)
      log({ sourceId: 0, sourceLabel: 'kv-plugin-watch', action: 'connected', detail: '共享 KV 通道' })
    } else if (typeof EventSource !== 'undefined') {
      // 没有共享宿主（独立使用）→ 自己开一条（跨源时要带上登录 cookie）
      const es = new EventSource(eventsPath, { withCredentials: true })
      es.onmessage = (ev) => {
        try {
          const e = JSON.parse((ev as MessageEvent).data) as { type?: string; key?: string }
          if (e?.type && e?.key) onEvent(e as { type: string; key: string })
        } catch { /* 坏帧忽略 */ }
      }
      kvWatchStop = () => es.close()
      log({ sourceId: 0, sourceLabel: 'kv-plugin-watch', action: 'connected', detail: eventsPath })
    } else {
      kvWatchStop = () => {} // Node 测试环境：no-op
    }
    return kvWatchStop
  }

  // ==================== 调试插件清单（设置页） ====================
  //
  // 两个插件各自独立：本清单只看两件事 ——
  //   ① watch 上报了哪些插件（key = plugin-watch:<名字>，值里带地址）；
  //   ② 内核里此刻有没有这个**唯一名字**的插件。
  // 不读插件管理页的名单，也不往那边写。

  /** 拉一份上报记录（缺省读 KV 批量接口；失败返回空，不假装有） */
  async function readWatchReports(): Promise<Array<{ name: string; report: PluginWatchReport }>> {
    try {
      const raw = deps.fetchJson
        ? await deps.fetchJson(backend('/api/kv/config?values=1'))
        : await (await fetch(backend('/api/kv/config?values=1'), { cache: 'no-store' })).json()
      const body = raw as { values?: Record<string, unknown> }
      const values = body?.values ?? {}
      const out: Array<{ name: string; report: PluginWatchReport }> = []
      for (const [key, v] of Object.entries(values)) {
        if (!key.startsWith(PLUGIN_WATCH_PREFIX)) continue
        const name = key.slice(PLUGIN_WATCH_PREFIX.length)
        if (!name || !v || typeof v !== 'object') continue
        const r = v as PluginWatchReport
        out.push({
          name,
          report: {
            ...(typeof r.t === 'number' ? { t: r.t } : {}),
            ...(typeof r.front === 'string' && r.front ? { front: r.front } : {}),
            ...(typeof r.server === 'string' && r.server ? { server: r.server } : {}),
          },
        })
      }
      return out
    } catch {
      return []
    }
  }

  /** 后台在场快照（调试监听接口；没开 / 旧版后台 / 请求失败 → undefined） */
  async function readPresence(): Promise<PresenceSnapshot | undefined> {
    try {
      const raw = deps.fetchJson
        ? await deps.fetchJson(backend('/api/plugin-presence'))
        : await (await fetch(backend('/api/plugin-presence'), { cache: 'no-store' })).json()
      const body = raw as Partial<PresenceSnapshot>
      if (!body || body.ok !== true || !Array.isArray(body.plugins)) return undefined
      return body as PresenceSnapshot
    } catch {
      // 后台没开调试通道 / 连不上：界面显示「未知」，不能假装在线
      return undefined
    }
  }

  async function listDebugPlugins(): Promise<DebugPluginRow[]> {
    const installed = new Set(installedList())
    const [reports, presence] = await Promise.all([readWatchReports(), readPresence()])
    return reports
      .map(({ name, report }) => {
        const live = presence?.plugins.find((p) => p.name === name)
        return {
          name,
          installed: installed.has(name),
          ...(runtimeStateOf(name) ? { state: runtimeStateOf(name) } : {}),
          // 地址优先用「在场快照」（最新）里的，再退回产物记录 —— 两边都可能是空的
          ...(live?.front || report.front ? { front: live?.front || report.front } : {}),
          ...(live?.server || report.server ? { server: live?.server || report.server } : {}),
          ...(report.t ? { at: report.t } : {}),
          presence: presenceStatusOf(live),
          ...(live ? { presenceState: live.state, presenceAgeMs: live.ageMs } : {}),
          ...(live && live.instances > 1 ? { presenceInstances: live.instances } : {}),
          ...(live?.message ? { presenceMessage: live.message } : {}),
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  function watchDebugPresence(onChange: () => void): () => void {
    const w = globalThis as unknown as {
      __plumeKvEvents?: { subscribe(path: string, onEvent: (e: { type: string; key: string }) => void): () => void }
    }
    const KEY = PRESENCE_KEY
    const onEvent = (e: { type: string; key: string }): void => {
      if (e.type !== 'config' || e.key !== KEY) return
      onChange()
      // 开关打开时，在场变化也是「失联了该不该卸」的触发点（否则只能等用户点刷新）
      void sweepStale()
    }
    const shared = w.__plumeKvEvents
    // 订阅地址必须跟「读快照」用同一个后台（配置了调试服务地址就跨源，不能还连页面同源）
    const eventsPath = backend('/api/kv/events')
    if (shared && typeof shared.subscribe === 'function') {
      return shared.subscribe(eventsPath, onEvent)
    }
    if (typeof EventSource === 'undefined') return () => {}
    const es = new EventSource(eventsPath, { withCredentials: true })
    es.onmessage = (ev): void => {
      try {
        const e = JSON.parse((ev as MessageEvent).data) as { type?: string; key?: string }
        if (e?.type && e?.key) onEvent(e as { type: string; key: string })
      } catch {
        /* 坏帧忽略 */
      }
    }
    return () => es.close()
  }

  // ==================== 失联自动卸载（默认关） ====================
  //
  // 用户口径 2026-11-25：开关打开后，watch 停了就自动把那半边卸掉。
  // 判定用**后台的在场快照**（stale + ageMs），不自己数心跳 —— 页面隐藏 / 后台重启时
  // 自己的计时器不可信，服务端收到的时间才是唯一事实源（见 pluginPresence.ts 的说明）。
  // 只卸**前端半**并删上报记录：后台代码可能正被别的进程使用，静默删掉代价太大。
  let autoUninstallOnStale = false
  /** 已经处理过的名字：避免每收到一次在场广播就重复卸一遍（失败的下轮还能重试） */
  const autoUninstalled = new Set<string>()

  /** 扫一遍在场快照：失联超过 staleAfterMs 的，卸前端 + 清记录 */
  async function sweepStale(): Promise<void> {
    if (!autoUninstallOnStale) return
    const presence = await readPresence()
    if (!presence) return
    for (const row of presence.plugins) {
      if (!row.stale || row.ageMs < presence.staleAfterMs) {
        // 重新在线了：清掉去重标记，下次再失联仍可处理
        autoUninstalled.delete(row.name)
        continue
      }
      if (autoUninstalled.has(row.name)) continue
      if (!installedList().includes(row.name)) {
        // 前端本来就没装：只把残留记录清掉，不再假装卸载了一次
        autoUninstalled.add(row.name)
        await deleteWatchReport(row.name)
        continue
      }
      try {
        const removed = uninstallOne(row.name)
        if (!removed) {
          // 卸载没生效（返回 false）：不标记、不删记录，下一轮广播再试
          log({ sourceId: 0, sourceLabel: '自动卸载', action: 'error', detail: row.name + '：卸载未生效（未从内核移除）' })
          continue
        }
        autoUninstalled.add(row.name)
        await deleteWatchReport(row.name)
        log({
          sourceId: 0,
          sourceLabel: '自动卸载',
          action: 'disconnected',
          detail: row.name + '：watch 已失联 ' + Math.round(row.ageMs / 1000) + ' 秒，已自动卸载',
        })
      } catch (err) {
        // 核心插件 / 卸载失败：记下来，下次广播再试（不阻塞其它插件）
        log({ sourceId: 0, sourceLabel: '自动卸载', action: 'error', detail: row.name + '：' + String(err) })
      }
    }
  }

  /** 删掉某个插件的上报记录（卸载时顺手清；失败不致命） */
  async function deleteWatchReport(name: string): Promise<void> {
    try {
      const url = '/api/kv/config/' + encodeURIComponent(PLUGIN_WATCH_PREFIX + name)
      if (deps.fetchJson) await deps.fetchJson(backend(url), { method: 'DELETE' })
      else await fetch(backend(url), { method: 'DELETE' })
    } catch {
      /* 记录删不掉不影响卸载本身 */
    }
  }

  /**
   * 重装一个调试插件。
   *
   * 名字来自上报 key（内核按它索引），地址来自上报值（不从清单猜）。
   * 后台有 server 路径时交给后台的调试安装入口；它没开 → 明确记一条错误，不假装成功。
   */
  async function reinstallDebugPlugin(name: string): Promise<void> {
    const reports = await readWatchReports()
    const hit = reports.find((r) => r.name === name)
    if (!hit) throw new Error('没有这个插件的上报记录：' + name)
    const { front, server } = hit.report
    if (!front) throw new Error(name + '：上报里没有前端地址（front），无法重装')
    // 同名只该有一份：内核里已经有这个**唯一名字**，重装就是「卸旧 → 装新」，
    // 不会出现两份并存（内核按名字索引，第二份会被拒）。
    try {
      if (deps.reloadByUrl) await deps.reloadByUrl(name, front)
      else if (deps.reload) await reloadOne(front)
      else await defaultReloadByUrl(name, front)
      log({ sourceId: 0, sourceLabel: '调试插件', action: 'reload', detail: name + '（按上报地址）' })
      notifyReloaded(name, '调试插件 · 手动重装')
    } catch (err) {
      log({ sourceId: 0, sourceLabel: '调试插件', action: 'error', detail: name + '：' + String(err) })
      throw err
    }
    autoUninstalled.delete(name)
    if (server) await installServerFromPath(name, server)
  }

  /**
   * 调试期后台半 —— 按**绝对路径**直接装（用户口径 2026-11-25）。
   *
   * 交给本插件的后台半 `POST /api/hot-reload/server/install`：它读这个文件、`import` 进内核。
   * 产物留在原地（仓库里的 dist/server.js），**不复制进插件目录**。
   * 失败不抛给调用方（前端那一半可能已经装好）：记一条可读的错误即可。
   */
  async function installServerFromPath(id: string, serverPath: string): Promise<void> {
    const install =
      deps.installServerFromPath ??
      (async (file: string, name: string) => {
        const res = await fetch(backend('/api/hot-reload/server/install'), {
          method: 'POST',
          headers: withAdminToken({ 'content-type': 'application/json' }),
          body: JSON.stringify({ file, id: name }),
        })
        const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
        return { ok: res.ok && body.ok === true, ...(body.error ? { error: body.error } : {}) }
      })
    try {
      const r = await install(serverPath, id)
      log({
        sourceId: 0,
        sourceLabel: '调试插件',
        action: r.ok ? 'reload' : 'error',
        detail: id + '：后台半 ' + (r.ok ? '已按路径装载 ' : '装载失败 ') + serverPath + (r.error ? '（' + r.error + '）' : ''),
      })
    } catch (err) {
      log({
        sourceId: 0,
        sourceLabel: '调试插件',
        action: 'error',
        detail: id + '：后台半装载请求失败 ' + String(err),
      })
    }
  }

  /**
   * 卸载一个调试插件。
   *
   * 顺序：前端（内核按唯一名字卸）→ 后台（有 server 路径才卸）→ 删上报记录。
   * 前端都没装时不算失败（可能刚被别处卸过），最后照样清记录。
   */
  async function uninstallDebugPlugin(name: string): Promise<void> {
    const installed = new Set(installedList())
    if (installed.has(name)) {
      try {
        const removed = uninstallOne(name)
        if (!removed) {
          // 返回 false = 没有真的卸掉：不能删记录（否则插件还在、记录却没了，无法重试）
          throw new Error('内核未卸载该插件（uninstall 返回 false）')
        }
        log({ sourceId: 0, sourceLabel: '调试插件', action: 'disconnected', detail: name + '：已从内核卸载' })
      } catch (err) {
        // 核心插件等不允许卸：明确记错误并停止（不能把记录删了、插件还在）
        log({ sourceId: 0, sourceLabel: '调试插件', action: 'error', detail: name + '：卸载失败 ' + String(err) })
        throw err
      }
    }
    const reports = await readWatchReports()
    if (reports.find((r) => r.name === name)?.report.server) {
      await uninstallServerHalf(name)
    }
    await deleteWatchReport(name)
  }

  /** 卸后台半（按 id；后台没有这个 id 也算成功，因为目标状态已经达成） */
  async function uninstallServerHalf(id: string): Promise<void> {
    const reports = await readWatchReports()
    const serverPath = reports.find((r) => r.name === id)?.report.server
    const uninstall =
      deps.uninstallServerFromPath ??
      (async (file: string, name: string) => {
        const res = await fetch(backend('/api/hot-reload/server/uninstall'), {
          method: 'POST',
          headers: withAdminToken({ 'content-type': 'application/json' }),
          body: JSON.stringify({ file, id: name, name }),
        })
        const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
        return { ok: res.ok && body.ok !== false, ...(body.error ? { error: body.error } : {}) }
      })
    try {
      const r = await uninstall(serverPath ?? '', id)
      log({
        sourceId: 0,
        sourceLabel: '调试插件',
        action: r.ok ? 'disconnected' : 'error',
        detail: id + '：后台半 ' + (r.ok ? '已卸载' : '卸载失败') + (r.error ? '（' + r.error + '）' : ''),
      })
    } catch (err) {
      log({ sourceId: 0, sourceLabel: '调试插件', action: 'error', detail: id + '：后台半卸载请求失败 ' + String(err) })
    }
  }

  return {
    state,
    get autoUninstallOnStale() {
      return autoUninstallOnStale
    },
    setAutoUninstallOnStale(on: boolean) {
      autoUninstallOnStale = on === true
      // 打开的那一刻先扫一遍：之前已经失联的插件不必再等下一次广播
      if (autoUninstallOnStale) void sweepStale()
    },
    addSource,
    removeSource,
    updateSource,
    reload: reloadOne,
    reconnect,
    stopAll,
    clearLogs,
    watchPluginChanges,
    watchDebugPresence,
    sweepStaleDebugPlugins: sweepStale,
    listDebugPlugins,
    reinstallDebugPlugin,
    uninstallDebugPlugin,
  }
}

