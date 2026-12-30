// plugin-cloud-client 主体 —— 与 cloud-server 对接的唯一前端插件。
//
// 它把四件事并在一起（都是"连后台"这一类，合并后共用一条 SSE）：
//   1. 画布存档 + 实时跟随（AI 改画布 / 后台推进任务进度，本地跟着变）
//   2. 拉后台的动作清单注册进底栏（后台加平台 → 前端菜单自动多一项，前端一行不用改）
//   3. 下单 / 看进度 / 取消（复用底栏既有的轮询流程，只换"问谁"）
//   4. 生成历史（读后台账本，供 ui 的历史弹窗渲染）
//
// 零 Vue、零工作区 import：它一行界面都不画 ——
// 底栏的皮由 plugin-bottom-bar 提供（它自己订阅了 node/bar 场，一广播就重画），
// 历史弹窗由 apps/web 提供（读这里挂的服务）。
import type { Context, PluginModule } from './shims.js'
import { CloudApi } from './api.js'
import { toBarAction, type BarActionLike } from './actions.js'
import { CanvasDiffAdapter } from './canvasDiffAdapter.js'
import { createRemoteSync, toSnapshot } from './remoteSync.js'
import { submitJob, type PromptSegmentLike, type ResourceLike, type RunDeps } from './jobRunner.js'
import { createJobsWatcher } from './jobsWatcher.js'
import { writeAudioResult, writeVideoResult } from './appliers.js'
import { applyMergePlan, type DocLike } from './applyMerge.js'
import { restoreOrSeed } from './restore.js'
import { Config, configFrom, normalizeApiBase as normalizeConfiguredBase } from './config.js'
import { CANVAS_ID, canvasId, restoreMediaUrls as restoreMediaUrlsList } from './keys.js'
import { createCloudResourceAdapter } from './cloudResourceAdapter.js'
import { createCloudKvAdapter } from './cloudKvAdapter.js'
import type { ServerAction, ServerHistoryPage } from './apiTypes.js'
import { CloudAuth, type AuthStatus } from './auth.js'
import { createAuthGate, type AuthGateHandle } from './authGate.js'

export const name = 'cloud-client'
/**
 * 应用级常驻：不再硬依赖 doc。
 *
 * 项目页也要能用云端连接（历史查询、动作清单）；doc 只在画布内存在，
 * 所以连接部分不能等 doc。画布同步由 mountCanvas 在装完服务后调 onCanvasReady 挂上。
 */
export const inject = [] as string[]
export { Config }

/** 挂在 ctx 上的历史服务（前端只读；ui 的历史弹窗读它渲染） */
export interface GenHistoryService {
  query(q?: {
    page?: number
    pageSize?: number
    kind?: string
    status?: string
    rating?: string
    order?: 'asc' | 'desc'
    canvasId?: string
  }): Promise<ServerHistoryPage>
  /** 历史变化通知（ui 侧用 ref 接住重拉） */
  subscribe(fn: () => void): () => void
}

export interface CloudClientStatus {
  active: boolean
  baseUrl: string
  actions: number
  /** 装载时的同步阶段：restored（用云端覆盖本地）/ seeded（首次上云）/ empty */
  phase?: 'restored' | 'seeded' | 'empty'
  error?: string
  /** 已确认的云端画布版本（旧服务端没有版本接口时为 undefined） */
  knownRevision?: number
  /** 最近一次核对到的后台版本（诊断用） */
  serverRevision?: number
  /** 后台是否支持版本核对（旧服务端为 false） */
  revisionSupported?: boolean
  /** 是否有远端更新因“用户正在编辑”而延迟（编辑结束后会自动补） */
  deferred?: boolean
}

export interface CloudClientService {
  status(): CloudClientStatus
  refreshActions(): Promise<void>
  /** 登录态（cloud-client 负责界面与令牌，不被其它插件重复实现） */
  auth(): AuthStatus
  /** 重新问一次后台登录状态（会话失效 / 403 后调用） */
  refreshAuth(): Promise<AuthStatus>
  /** 退出登录 */
  logout(): Promise<void>
}

/** 宿主能提供的 doc 面（结构化取，不 import 数据层类型） */
interface HostDoc extends DocLike {
  getNodes(): unknown[]
  getEdges(): unknown[]
  types?: { has(t: string): boolean }
  replaceAll(nodes: unknown[], edges?: unknown[]): void
}

interface ViewportLike {
  setViewport(v: { x: number; y: number; zoom: number }): void
  /** 按全部节点取景（渲染宿主提供；老宿主没有时安静跳过） */
  focusAll?(opts?: unknown): boolean
}

interface BarService {
  register(scope: unknown, a: BarActionLike): void
  registerApplier(scope: unknown, kind: string, fn: unknown): void
}

interface SaveLike {
  useAdapter(type: string, adapter: unknown): void
  get(key: string, type?: string): Promise<unknown>
  /** 取某 type 当前的 adapter（换资源后端前要先抓住本地那个，见下面的迁移） */
  adapterOf?(type: string): unknown
}

interface SettingsLike {
  get(key: string): unknown
  onChange?(fn: (key: string, value: unknown) => void): { dispose(): void }
  /** 写回单项配置（用于把历史遗留的非法服务地址纠正成空 = 同源） */
  set?(key: string, value: string | number | boolean): boolean
}

/** 宿主资源服务里本插件用到的那一点（按结构取，不 import 数据层类型） */
interface ResourcesLike {
  /** 按资源引用重建当前可显示地址；资源已不在时返回 undefined */
  restore?(resourceId: string, kind: string): Promise<string | undefined>
  /** 收字节进资源库，返回持久引用（写入器要把产物落进本画布用） */
  put?(blob: Blob, opts?: { kind?: string; name?: string }): Promise<string>
  /** 引用 → 当前可显示地址 */
  resolve?(ref: string): Promise<string | undefined>
}

/**
 * dataURL / blobURL → Blob（下单前把素材传成资源用；后台拿不到这两种地址）。
 *
 * 走 fetch：data: 浏览器直接支持，blob: 是同源对象地址 —— 不必自己解析 base64。
 * 取不到返回 undefined，调用方按"这一项跳过"处理。
 */
async function urlToBlob(url: string): Promise<Blob | undefined> {
  if (typeof fetch !== 'function') return undefined
  try {
    const res = await fetch(url)
    if (!res.ok) return undefined
    return await res.blob()
  } catch {
    return undefined
  }
}

/** adapter 的「按引用取可显示地址」能力（本地是现建 objectURL，云端拼服务器地址） */
interface ResolveCapable {
  resolveResource?(ref: string): Promise<string | undefined>
}

/**
 * 首次上云：把节点里**本地引用的资源**搬到云端，换成同源 URL。
 *
 * 为什么需要：本地节点存的是本地引用（`res-…`）配 `blob:` 地址，字节在浏览器库里。
 * 直接整包推上去，云端两样都拿不到 —— 用户的图就没了。
 * 做法：用**切换前抓住的本地资源后端**按引用取回字节（本地 resolve 会给一个临时 objectURL），
 * fetch 成 Blob → 传给云端资源后端 → 换回**逻辑 ID**（`<画布id>/<哈希>`）写进 `resourceId`；
 * 迁移期再把可显示地址写进对应媒体字段（目标形态只留 ID）。
 *
 * 取不到字节的字段原样保留（宁可少搬一张，也不要因为一张图失败把整次迁移搞崩）。
 */
export async function migrateLocalResources(
  nodes: Array<{ type?: string; data?: Record<string, unknown> }>,
  localAdapter: ResolveCapable | undefined,
  api: CloudApi,
  /** 当前画布 id（多画布）：资源要传进**这张画布**的目录 */
  canvasIdArg: string = CANVAS_ID,
): Promise<unknown[]> {
  const cloudResource = createCloudResourceAdapter(api, canvasIdArg)
  const resourceIdPrefix = canvasIdArg + '/'
  /** 已经是本画布资源（旧 URL 或新逻辑 ID）：重复上云不再动 */
  const ownedByCanvas = (ref: string): boolean =>
    ref.startsWith('/api/canvases/' + canvasIdArg + '/resources/') ||
    ref.startsWith(resourceIdPrefix)
  /** 本画布的资源地址前缀：用它认出"已经传过的图"，避免重复上云时又传一遍 */
  const resourceUrlPrefix = '/api/canvases/' + canvasIdArg + '/resources/'
  const uploaded = new Map<string, string>()
  const out: unknown[] = []
  for (const node of nodes) {
    const data = node.data
    const ref = typeof data?.resourceId === 'string' ? data.resourceId : undefined
    if (!data) {
      out.push(node)
      continue
    }
    /*
     * 画布就是文件夹：**地址字段一律不当真相**。
     * 首次上云时节点里可能只剩 `data.url` 或只有一个外来地址：
     * 先把能用的那份（引用优先，其次地址）收进本画布，再让地址字段离开节点。
     */
    const legacyUrl = typeof data[MEDIA_FIELD] === 'string' ? (data[MEDIA_FIELD] as string) : ''
    const source = ref && ref.length > 0 ? ref : (legacyUrl ?? '')
    if (!source || ownedByCanvas(source)) {
      // 已是本画布的东西：地址字段清掉（只留引用）。旧同源 URL 顺手升级成逻辑 ID。
      const next: Record<string, unknown> = { ...data }
      const fields = [MEDIA_FIELD]
      if (source.startsWith(resourceUrlPrefix)) {
        // `/api/canvases/<id>/resources/<hash>` → `<id>/<hash>`
        next.resourceId = resourceIdPrefix + source.slice(resourceUrlPrefix.length)
      } else if (ref) {
        next.resourceId = ref
      } else if (source.startsWith(resourceUrlPrefix)) {
        // 没有引用、地址又属于本画布：升级成引用，地址不当第二份真相
        next.resourceId = resourceIdPrefix + source.slice(resourceUrlPrefix.length)
      }
      if (next.resourceId) for (const f of fields) delete next[f]
      out.push({ ...node, data: next })
      continue
    }
    if (!localAdapter?.resolveResource) {
      out.push(node)
      continue
    }
    const cacheKey = source
    let cloudRef = uploaded.get(cacheKey)
    if (cloudRef === undefined) {
      try {
        // 引用优先；只有地址（旧存档）时直接拿地址取字节
        const localUrl = ref && ref.length > 0
          ? await localAdapter.resolveResource(ref)
          : source
        const blob = localUrl ? await urlToBlob(localUrl) : undefined
        cloudRef = blob ? await cloudResource.putResource!(blob, { kind: 'image' }) : ''
      } catch {
        cloudRef = ''
      }
      uploaded.set(cacheKey, cloudRef)
    }
    if (!cloudRef) {
      // 搬不过来：地址字段不能留着（那正是外来地址的来源），只保留引用给打开时修复
      const fields = [MEDIA_FIELD]
      const next: Record<string, unknown> = { ...data }
      for (const f of fields) delete next[f]
      out.push({ ...node, data: next })
      continue
    }
    /*
     * 只写**本画布的引用**。
     *
     * 地址字段是本次渲染的副本：迁移期写它会让跨画布地址继续留在存档里，
     * 正是「一张画布引用另一张画布」的来源。渲染侧本来就会按引用现取。
     */
    const fields = [MEDIA_FIELD]
    const next: Record<string, unknown> = { ...data, resourceId: cloudRef }
    for (const f of fields) delete next[f]
    out.push({ ...node, data: next })
  }
  return out
}

/** 产物地址字段（用户 2026-12-02 统一：任何节点类型都只有 `url`） */
/** 这个引用是不是**指定画布**的资源（逻辑 ID 或旧同源 URL 两种形态） */
function isOwnCanvasResource(ref: string, canvasIdArg: string): boolean {
  if (!ref) return false
  if (ref.startsWith('/api/canvases/' + canvasIdArg + '/resources/')) return true
  return ref.startsWith(canvasIdArg + '/')
}

const MEDIA_FIELD = 'url'

/** 一个画布会话运行时的最小面：设置变了通知它、插件卸载时直接收掉 */
interface CanvasSessionRuntime {
  onConfigChange(): void
  cleanup(): void
}

/** 连接态：apply 建、onCanvasReady 用。每次 apply 覆盖一份（插件热重载会重新来）。 */
let shared:
  | {
      ctx: Context
      settings: SettingsLike | undefined
      cfg: ReturnType<typeof configFrom>
      api: CloudApi
      auth: CloudAuth
      gate: AuthGateHandle
      status: CloudClientStatus
      notifyHistory: () => void
      offSettings?: { dispose(): void }
      activeSessions: Set<CanvasSessionRuntime>
    }
  | undefined

/**
 * 应用级入口：只建**连接**（API、历史查询、状态服务、设置订阅与清单轮询）。
 *
 * 项目页没有 doc/selection，也要能查历史、刷新平台清单；画布读写一律推迟到
 * onCanvasReady。这里不做任何 save.useAdapter / 画布恢复，否则项目页会读写一张
 * 默认画布。
 */
export function apply(ctx: Context): void {
  const settings = ctx.tryGet<SettingsLike>('settings')
  /**
   * 纠正历史遗留的非法服务地址。
   *
   * 用户实测 2026-11-05：设置里 `cloudClientBaseUrl` 被存成了一个「的」字，
   * 界面每次启动都拿它拼 `/%E7%9A%84/api/...` → 404。读的时候已经把它当同源
   * （见 configFrom），这里再把脏值写回空串，设置面板里也不会继续显示那个字。
   * 只在「原本有值、但不是合法地址」时写，正常配置不受影响。
   */
  const rawBase = settings?.get('cloudClientBaseUrl')
  if (typeof rawBase === 'string' && rawBase.trim() && !normalizeConfiguredBase(rawBase)) {
    try {
      settings?.set?.('cloudClientBaseUrl', '')
    } catch {
      /* 设置还没声明这项（插件未登记 Config）时跳过：读路径仍是安全的 */
    }
  }
  const cfg = configFrom(settings as never)
  const api = new CloudApi({ baseUrl: cfg.baseUrl })
  /**
   * 登录：统一走 cloud-client。
   *
   * 首启（没设过令牌）→ 设置面板；设过但没登录 → 输入面板；本机回环由后台自动发会话，
   * 这两个面板都不会出现。
   */
  const auth = new CloudAuth({ baseUrl: cfg.baseUrl })
  const gate = createAuthGate(auth)

  const status: CloudClientStatus = { active: true, baseUrl: cfg.baseUrl, actions: 0 }

  /** 历史查询：应用级常驻，与画布无关。 */
  const historyListeners = new Set<() => void>()
  const genHistory: GenHistoryService = {
    query: (q) => api.fetchHistory(q),
    subscribe(fn) {
      historyListeners.add(fn)
      return () => historyListeners.delete(fn)
    },
  }
  ctx.inject('cloud-client:history', genHistory)

  const notifyHistory = (): void => {
    for (const fn of historyListeners) {
      try {
        fn()
      } catch {
        /* 单个订阅者抛错不打断其它 */
      }
    }
  }

  const service: CloudClientService = {
    status: () => ({ ...status }),
    // 清单刷新的真实现挂在画布会话里；项目页没有底栏，刷新是安全 no-op。
    refreshActions: async () => undefined,
    auth: () => auth.status(),
    refreshAuth: () => auth.refresh(),
    logout: async () => {
      await auth.logout()
      gate.open(auth.status())
    },
  }
  ctx.inject('cloud-client', service)

  /**
   * 启动即确认登录：没登录就把全屏遮罩挂上，挡住项目页与画布页。
   * 后台没起（status 请求失败）时按“不需要登录”处理，应用照常打开，不锁死用户。
   */
  void auth.refresh().then((s) => {
    if (s.enabled && !s.authed) gate.open(s)
  })

  // 设置里改了地址 / 轮询间隔 → 立刻换（不用重装插件）。
  // cfg 是唯一可变真源：API / 鉴权 / 画布 KV 适配器 / 兜底轮询都从这里读现值。
  const activeSessions = new Set<CanvasSessionRuntime>()
  const offSettings = settings?.onChange?.((key, value) => {
    let changed = false
    if (key === 'cloudClientBaseUrl' && typeof value === 'string') {
      // 脏值（比如存成了一个「的」字）一律按同源处理：api 内部还会再挡一次，
      // 这里同步把状态里的显示值也纠正，避免底栏显示一个用不了的地址。
      const next = normalizeConfiguredBase(value)
      if (cfg.baseUrl !== next) {
        cfg.baseUrl = next
        changed = true
      }
      api.setBaseUrl(next)
      auth.setBaseUrl(next)
      status.baseUrl = next
      /**
       * 顺手把存储里的脏值改回空串。
       *
       * 为什么不能只在 apply 开头纠正：持久化快照是**之后**才注入 store 的，
       * 那时 apply 已经跑完、读到的还是默认空值。用户实测 2026-11-05 刷新后
       * localStorage 里那个字仍在，正是这条顺序造成的。set 在这里是幂等的
       * （值没变就不会再通知），不会打转。
       */
      if (value.trim() && !next) {
        try {
          settings?.set?.('cloudClientBaseUrl', '')
        } catch {
          /* 设置项还没声明时跳过：读路径仍安全 */
        }
      }
    } else if (key === 'cloudClientPollMs') {
      const next = configFrom(settings as never).pollMs
      if (cfg.pollMs !== next) {
        cfg.pollMs = next
        changed = true
      }
    }
    if (changed) {
      for (const sess of activeSessions) {
        try {
          sess.onConfigChange()
        } catch {
          /* 单个会话重建失败不影响其它会话 */
        }
      }
    }
  })
  const sharedState = {
    ctx,
    settings,
    cfg,
    api,
    auth,
    gate,
    status,
    notifyHistory,
    offSettings,
    activeSessions,
  }
  ctx.effect(() => () => {
    offSettings?.dispose?.()
    gate.destroy()
    for (const sess of [...activeSessions]) {
      try {
        sess.cleanup()
      } catch {
        /* 会话已经收过：忽略 */
      }
    }
    activeSessions.clear()
    if (shared === sharedState) shared = undefined
  })

  /** 连接态存到这里，画布会话（onCanvasReady）复用同一份 api / status。 */
  shared = sharedState
}
/**
 * onCanvasReady —— 画布会话钩子（mountCanvas 装完 doc/selection 后调用）。
 *
 * 这里才做「把存档域切到云端 / 恢复当前画布 / 注册动作 / 开实时通道」。
 * 返回的清理函数由 unmountCanvas 调用：停 SSE、恢复本地 adapter、退定时器。
 */
export function onCanvasReady(ctx: Context): void | (() => void) {
  const s = shared
  // 没有连接态（插件没 apply 过）或当前不在画布内（没有 doc）→ 什么都不做。
  if (!s || !ctx.tryGet('doc')) return
  const { api, cfg, status, notifyHistory } = s
  const activeSessionSet = s.activeSessions

  // 当前画布 id：URL 的 #/canvas/<id> 优先，拿不到回落 default。
  const CID = canvasId()
  const doc = ctx.get<HostDoc>('doc')
  const adapter = new CanvasDiffAdapter(api, CID)

  /**
   * 当前是否正在编辑某节点（只用于"哪些字段先别覆盖"）。
   *
   * 宿主可以提供 cloud-client/edit-guard；没有时用 DOM 焦点兜底。
   * 只属于画布：项目页没有节点，也不该为它注册任何东西。
   */
  function editingFieldsOf(nodeId: string): ReadonlySet<'position' | 'data' | 'size'> {
    const out = new Set<'position' | 'data' | 'size'>()
    const guard = ctx.tryGet<(nodeId: string) => ReadonlySet<'position' | 'data' | 'size'>>('cloud-client/edit-guard')
    if (typeof guard === 'function') {
      for (const field of guard(nodeId)) out.add(field)
    }
    if (typeof document !== 'undefined') {
      const active = document.activeElement
      const nodeEl = active instanceof HTMLElement ? active.closest('.vue-flow__node') : null
      if (nodeEl instanceof HTMLElement) {
        const dataId = nodeEl.getAttribute('data-id')
        const domId = nodeEl.id
        const matches =
          dataId === nodeId || domId === nodeId || domId === 'vue-flow__node-' + nodeId
        if (matches) out.add('data')
      }
    }
    return out
  }

  // adapter 必须最先换，之后所有读写才走网络。只换 canvas 域：
  // 四格全部换到云端（canvas / resource / config / shortcut）——
  // 用户要求：云端时配置与快捷键也用云端的，而不是本地的（否则换台机器设置全丢）。
  const save = ctx.tryGet<SaveLike>('save')
  // 离开画布要能换回本地：先记下原来的那一格。
  const previousAdapters = {
    canvas: save?.adapterOf?.('canvas'),
    resource: save?.adapterOf?.('resource'),
    config: save?.adapterOf?.('config'),
    shortcut: save?.adapterOf?.('shortcut'),
  }
  // 换资源后端**之前**先抓住本地那个：首次上云时要用它把本地已存的字节捞出来传到云端
  // （换完就够不着本地库了 —— 那正是"本地画布里已有的图，上云后全丢"的成因）。
  const localResourceAdapter = save?.adapterOf?.('resource') as
    | { resolveResource?(ref: string): Promise<string | undefined> }
    | undefined
  /** 上一次切换 config/shortcut KV 适配器时用的 baseUrl（设置改了要重建） */
  let kvBaseUrlApplied = cfg.baseUrl
  /** config / shortcut 两格的 KV 适配器按当前 cfg.baseUrl 重建 */
  function applyKvAdapters(): void {
    save?.useAdapter('config', createCloudKvAdapter({ baseUrl: cfg.baseUrl, type: 'config' }))
    save?.useAdapter('shortcut', createCloudKvAdapter({ baseUrl: cfg.baseUrl, type: 'shortcut' }))
    kvBaseUrlApplied = cfg.baseUrl
  }
  /**
   * 把四个存储域切到云端（由宿主在读画布之前调用，见下方 canvasBoot.beforeRestore 登记）。
   *
   * 为什么要单独抽一个函数：宿主现在是「先换后端 → 再读一次画布」。
   * 换后端这一步以前写死在 onCanvasReady 里（那时宿主已经读完本地了），
   * 现在要能被提前调用，所以独立成函数；放在这里也更清楚它只做「换后端」这件事。
   */
  function switchAdaptersToCloud(): void {
    save?.useAdapter('canvas', adapter)
    save?.useAdapter('resource', createCloudResourceAdapter(api, CID))
    applyKvAdapters()
  }

  /**
   * 读**切换前**本地那一份画布（首次上云要用）。
   *
   * 为什么不能读 doc：宿主这次读的是云端，云端是空的时候 doc 也是空的 ——
   * 本地内容压根不在画布里。要迁移它，只能回到切换前抓住的那个 canvas 适配器上读。
   */
  async function readLocalSnapshot(): Promise<{ nodes: unknown[]; edges: unknown[] }> {
    const local = previousAdapters.canvas as
      | { get<T>(key: string): Promise<T | undefined> }
      | undefined
    if (!local?.get) return { nodes: [], edges: [] }
    const nodes = (await local.get<unknown[]>('canvas:graph')) ?? []
    const edges = (await local.get<unknown[]>('canvas:graph-edges')) ?? []
    return { nodes, edges }
  }

  /*
   * ★ 让宿主「先换后端、再读画布」（canvasBoot 的第一阶段）。
   *
   * 以前：宿主先读本地存档 → 这里再联网拉服务器画布、整包替换 → 再取一次景。
   * 同一张画布被写两次，用户会先看到本地那份。
   * 现在：把「换后端」交给 canvasBoot.beforeRestore，宿主会在读画布**之前**跑它，
   * 于是那次普通读取拿到的就是服务器数据，本地那份从头到尾不会被画出来。
   *
   * 换后端只影响后续读写；资源域要换回本地引用时用的 localResourceAdapter 已在上方抓住。
   */
  const boot = ctx.tryGet<{
    beforeRestore(fn: () => Promise<unknown> | void, label?: string): Promise<void>
    ready(fn: () => Promise<unknown> | void, label?: string): void
    restoreResult(): { nodes: unknown[]; edges: unknown[]; hasStored: boolean } | undefined
  }>('canvasBoot')
  let switchedByHost = false
  if (boot) {
    void boot.beforeRestore(() => {
      switchAdaptersToCloud()
      switchedByHost = true
    }, 'cloud-client:adapters')
  } else {
    // 老宿主没有数据源闸口：保持旧行为（现在就先换，下面再自己恢复一次）
    switchAdaptersToCloud()
  }

  /*
   * 云端画布的落地方式取决于宿主有没有「先换后端」的能力：
   *
   * ① 新宿主（有 canvasBoot）：宿主先换后端再读画布 —— 画布里现在已经是服务器数据。
   *    这里只做「首次上云」判据（服务器空、本地有 → 推上去）与保存基准初始化，**绝不再写画布**。
   * ② 老宿主：保持旧行为（联网拉取 → 整包覆盖本地 → 再取景）。
   */
  /**
   * 宿主已经「先换后端再读画布」时，画布里就是服务器数据。
   *
   * 这里只剩两件事：
   * 1. 服务器为空、本地有 → 首次上云（把本地这份推上去）；
   * 2. 初始化保存 / 合并基准，避免第一次保存把云端已有节点当新增。
   *
   * **不读也不写画布**：节点/边就是宿主那一次读取放进来的，
   * 资源地址也在宿主读入时按 resourceId 重建过了（见 createPlumeHost 的 restoreNodeMediaUrls）。
   */
  async function primeWithCloudData(): Promise<void> {
    try {
      const restored = boot?.restoreResult?.()
      const nodes = (restored?.nodes ?? []) as Array<Record<string, unknown>>
      const edges = restored?.edges ?? []

      if (nodes.length > 0 || edges.length > 0) {
        // 服务器上有这张画布：内容已经是画布里的那一份（含重建好的媒体地址）。
        status.phase = 'restored'
        adapter.primeFromSnapshot({ nodes, edges })
        return
      }

      /*
       * 服务器上还没有内容：把本地那份推上去（首次上云）。
       *
       * 本地那份必须从**切换前的本地适配器**读，不能读 doc —— 宿主这次读的是云端，
       * 云端空的时候 doc 也是空的，本地内容根本不在画布里。这正是「上云后图全丢」的成因。
       */
      const local = await readLocalSnapshot()
      if (local.nodes.length === 0 && local.edges.length === 0) {
        status.phase = 'empty'
        await adapter.primeFromServer()
        return
      }
      const migrated = await migrateLocalResources(
        local.nodes as Array<{ data?: Record<string, unknown> }>,
        localResourceAdapter,
        api,
        CID,
      )
      await api.replaceCanvas(CID, migrated, local.edges as never)
      status.phase = 'seeded'
      // 推上去之后，服务器拥有的是「迁移后的那份」——基准必须用它，不能再用本地引用。
      adapter.primeFromSnapshot({ nodes: migrated as unknown[], edges: local.edges as unknown[] })
    } catch (err) {
      status.error = err instanceof Error ? err.message : String(err)
    }
  }
  const restoreRun = async (): Promise<void> => {
    try {
      if (switchedByHost) {
        // 宿主已经「先换后端、再读一次」：画布里就是服务器数据，这里只补上首次上云与基准。
        await primeWithCloudData()
        return
      }
      const viewport = ctx.tryGet<ViewportLike>('view')
      let startupSnapshot: { nodes: unknown[]; edges: unknown[]; revision?: number } | undefined
      const r = await restoreOrSeed({
        readServer: () => adapter.getRaw(),
        readLocal: () => ({ nodes: doc.getNodes(), edges: doc.getEdges() }),
        replaceLocal: (nodes, edges) => {
          // 覆盖本地用 replaceAll：它表达得出"删掉你没提到的那些"（增量写表达不出）
          doc.replaceAll(nodes, edges)
        },
        // 覆盖本地之前，按节点里的 resourceId 重建可显示地址（`data.url`）。
        // 服务器只存引用，渲染层只认真地址 —— 少这一步，云端恢复出来的图片/视频节点就是空白
        // （用户 2026-10-10 报的「刷新后图片/视频变空白」）。判定与本地加载路径同源，
        // 收在 canvas-data 的 restoreNodeMediaUrls 里，本插件不重复实现一份。
        restoreMediaUrls: async (nodes) => {
          const resources = ctx.tryGet<ResourcesLike>('resources')
          if (!resources?.restore) return
          await restoreMediaUrlsList(
            nodes as Array<{ type?: string; data?: Record<string, unknown> }>,
            (resourceId, kind) => resources.restore!(resourceId, kind),
            (resourceId) => isOwnCanvasResource(resourceId, CID),
          )
        },
        pushLocal: async (nodes, edges) => {
          // 首次上云要把**本地已有的图**也搬上去：节点里存的还是本地引用（res-…），
          // 直接整包推的话云端拿不到字节、图就丢了。逐个取字节 → 传到云端 → 换成服务器 URL。
          const migrated = await migrateLocalResources(
            nodes as Array<{ data?: Record<string, unknown> }>,
            localResourceAdapter,
            api,
            CID,
          )
          await api.replaceCanvas(CID, migrated, edges)
        },
        onServerSnapshot: (snapshot) => {
          startupSnapshot = { nodes: snapshot.nodes, edges: snapshot.edges, ...(typeof snapshot.revision === 'number' ? { revision: snapshot.revision } : {}) }
        },
        // 云端画布覆盖本地后重新取景（与启动同一条「全部节点」取景），不再写服务器视口。
        ...(viewport?.focusAll ? { refocus: () => { viewport.focusAll!() } } : {}),
        ...(doc.types ? { knownType: (t: string) => doc.types!.has(t) } : {}),
        onError: (msg, err) => console.warn(msg, err),
      })
      status.phase = r.phase
      if (startupSnapshot) adapter.primeFromSnapshot(startupSnapshot)
      else await adapter.primeFromServer()
    } catch (err) {
      status.error = err instanceof Error ? err.message : String(err)
    }
  }
  /*
   * 画布启动时序的第二阶段（canvasBoot.ready）：把「联网恢复画布」登记进去。
   *
   * 为什么：宿主装上画布后就取景，而这趟联网恢复往往更晚完成 —— 它会整包替换节点，
   * 导致取景时看到的图和最终显示的图不是同一份（以前只能再取一次景，于是同一打开两次取景）。
   * 登记之后宿主会等它落地再取景，只取一次。拿不到该服务（老宿主）时照旧直接执行。
   */
  /*
   * 交给宿主的启动时序：登记不执行，宿主读完画布、算构图之前才跑它。
   * 本插件下面要用「恢复已完成」作为一个 Promise（建实时通道的起点），
   * 所以登记时顺手留一个自己的落点 —— 与宿主那一趟是同一个 Promise。
   */
  let markReady!: () => void
  const ready = new Promise<void>((resolve) => { markReady = resolve })
  const runRestore = (): Promise<void> => restoreRun().finally(markReady)
  if (boot) boot.ready(runRestore, 'cloud-client:restore')
  else void runRestore()

  // ==================== 2. 动作清单 → 底栏 ====================
  let actionVersion: number | undefined
  /** 本会话注册进 node/bar 的动作 id / 写入器 kind：清理时只摘自己放的 */
  const ownActionIds = new Set<string>()
  const ownAppliers = new Set<string>()
  function removeOwnAction(id: string): void {
    if (!ownActionIds.delete(id)) return
    try {
      ctx.registryOf<BarActionLike>('node/bar').remove(`actions/${id}`, id)
    } catch {
      /* 注册场已回收 / 假宿主：忽略 */
    }
  }
  function removeOwnApplier(kind: string): void {
    if (!ownAppliers.delete(kind)) return
    try {
      ctx.registryOf<unknown>('node/bar').remove(`appliers/${kind}`, kind)
    } catch {
      /* 注册场已回收 / 假宿主：忽略 */
    }
  }

  const bar = (): BarService | undefined => ctx.tryGet<BarService>('nodeBar')

  // 一条动作的行为（下单 + 轮询 + 取消）。与 plugin-web2api-tools 同构，只换"问谁"。
  function handlersFor(def: ServerAction) {
    const deps: RunDeps = {
      api,
      canvasId: CID,
      readNodeData: (nodeId) => doc.getNode(nodeId)?.data,
      uploadLocal: (canvasId, bytes, nm) => api.uploadResource(canvasId, bytes, nm),
      // data: 与 blob: 都取得到（共享实现；blob: 以前会被静默跳过）
      toBlob: (url) => urlToBlob(url),
      onError: (msg, err) => console.warn(msg, err),
    }
    return {
      // 节点 id 来自**第二个参数**（底栏契约 BarRunContext.nodeId），不在 input 里。
      // 之前误读 input.nodeId —— 那个键从来不存在，于是永远兜底成空串、被服务端判「缺少 nodeId」。
      async run(
        input: { prompts?: PromptSegmentLike[]; values?: Record<string, unknown>; resources?: ResourceLike[] },
        runCtx: { nodeId: string },
      ) {
        const r = await submitJob(deps, {
          nodeId: runCtx.nodeId,
          actionId: def.id,
          ...(input.prompts !== undefined ? { prompts: input.prompts } : {}),
          ...(input.values ? { values: input.values } : {}),
          ...(input.resources ? { resources: input.resources } : {}),
        })
        if ('done' in r) return r.done
        /**
         * 交出去了：**不再返回轮询函数**（用户 2026-11-10）。
         *
         * 进度与终态由后台写节点、SSE 推回来；SSE 断了由 jobsWatcher 那一条
         * 全局定时器批量对账。前端再开一个循环就是同一件事的第二条链路。
         */
        return { ok: true, taskId: r.jobId }
      },
      // 取消：按节点上记着的任务号请后台停下（前端不保存任何句柄）
      onCancel: (taskId: string) => api.cancelJob(taskId),
    }
  }

  /** 全量重建：先摘掉本插件已消失的，再注册新清单（同 id = 替换） */
  async function reloadActions(): Promise<void> {
    const nodeBar = bar()
    if (!nodeBar) return
    try {
      const r = await api.fetchActions(actionVersion)
      actionVersion = r.version
      status.actions = r.actions.length
      status.error = undefined
      if (!r.changed) return
      /*
       * 只摘**本插件自己注册过、这次清单里已经消失**的动作。
       *
       * 以前扫描整个 node/bar 场并按全局 remove 删条目：会误伤别的插件注册的
       * 同名族动作（尤其 root ctx 的 remove 语义不区分来源时）。现在按 ownActionIds
       * 记账，卸载/清单变化只动自己的条目。
       */
      const nextIds = new Set(r.actions.map((a) => a.id))
      for (const id of [...ownActionIds]) {
        if (!nextIds.has(id)) removeOwnAction(id)
      }
      for (const def of r.actions) {
        // ★ 云端动作的进度由**后台**写进节点；底栏不要再写一遍（两支笔写同一张便利贴会来回跳）。
        const barAction = toBarAction(def, handlersFor(def))
        barAction.externalRunState = true
        nodeBar.register(ctx, barAction)
        ownActionIds.add(def.id)
      }
    } catch (err) {
      status.error = err instanceof Error ? err.message : String(err)
    }
  }

  // ==================== 3. 结果写入器（video / audio 必须自带）====================
  //
  // image / text 的写入器住在各自的节点插件里；但 video / audio 原本只注册在
  // plugin-web2api-tools 里 —— 云模式下不装它，任务跑到 done 却永远不落节点。
  // 注意：registerApplier 对同一个 kind 重复注册会抛错，所以只补这两个。
  const nodeBarForApplier = ctx.tryGet<BarService>('nodeBar')
  if (nodeBarForApplier) {
    // 产物地址要先落进**本画布资源目录**再写节点（用户口径：统统转成自己的 URL）。
    // resources 是可选服务：拿不到就按原样写地址（保住产物是底线）。
    const writeDeps = {
      resources: ctx.tryGet<ResourcesLike>('resources') as
        | { put(blob: Blob, opts?: { kind?: string; name?: string }): Promise<string>; resolve(ref: string): Promise<string | undefined> }
        | undefined,
    }
    for (const [kind, write] of [
      ['video', writeVideoResult],
      ['audio', writeAudioResult],
    ] as const) {
      try {
        nodeBarForApplier.registerApplier(ctx, kind, (nodeId: string, result: { urls?: string[]; text?: string }) =>
          write(doc, nodeId, result, writeDeps),
        )
        ownAppliers.add(kind)
      } catch {
        // 已经有人注册（老路径）：不重复注册、也不报错
      }
    }
  }

  // 历史服务与 cloud-client 状态属于应用级（apply 里已注入），这里不再重复。

  // ==================== 4.5 任务对账（前端唯一的定时器）====================
  //
  // 用户口径 2026-11-10：任务只有后台在跑，前端不要「一个任务一个轮询」。
  // 这一条定时器扫整张画布，把在跑的节点批量问一遍 —— 没有在跑的节点就一个请求都不发。
  // 它只是 SSE 的兜底：推送正常时一问就发现已经一致，不写任何东西。
  const jobsWatcher = createJobsWatcher({
    listRunning: () => {
      const out = []
      for (const raw of doc.getNodes()) {
        const n = raw as { id?: unknown; type?: unknown; data?: Record<string, unknown> }
        if (typeof n.id !== 'string') continue
        const rs = (n.data?.runState ?? {}) as { status?: unknown; taskId?: unknown; actionId?: unknown }
        if (rs.status !== 'running') continue
        out.push({
          nodeId: n.id,
          nodeType: typeof n.type === 'string' ? n.type : '',
          taskId: typeof rs.taskId === 'string' ? rs.taskId : '',
          ...(typeof rs.actionId === 'string' ? { actionId: rs.actionId } : {}),
          ...(n.data ? { data: n.data } : {}),
        })
      }
      return out
    },
    fetchJobs: (ids) => api.getJobs(ids),
    // 进度帧不进撤销栈：与后台 / 底栏写的是同一把 key
    writeRuntime: (nodeId, data) => {
      if (!doc.getNode(nodeId)) return
      doc.updateNodeRuntime(nodeId, { data })
    },
    // 终态产物：后台没写进来时（SSE 断着）至少把媒体字段补上
    writeResult: (nodeId, data) => {
      if (!doc.getNode(nodeId)) return
      doc.updateNode(nodeId, { data })
    },
    visible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
    onError: (msg, err) => console.warn('[cloud-client] ' + msg, err),
  })
  // 回到前台立刻补一拍（后台标签页期间定时器还在跑，但被 visible 挡掉了）
  const onVisibleAgain = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') void jobsWatcher.tick()
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibleAgain)

  // ==================== 5. 实时跟随（一条 SSE 带三件事）====================
  const sync = createRemoteSync({
    // 一次完整快照：nodes/edges/revision 同一次读取，避免撕裂快照。
    readSnapshot: async () => {
      const snap = await api.readCanvas(CID)
      return {
        nodes: snap.nodes,
        edges: snap.edges,
        ...(typeof snap.revision === 'number' ? { revision: snap.revision } : {}),
      }
    },
    // 定时 ping：只问版本，不拉画布。
    readRevision: async () => {
      const rev = await api.readCanvasRevision(CID)
      if (typeof rev === 'number') status.serverRevision = rev
      status.revisionSupported = typeof rev === 'number'
      status.deferred = sync.status().deferred
      return rev
    },
    canvasId: CID,
    graph: {
      getNodes: () => doc.getNodes() as never,
      getEdges: () => doc.getEdges() as never,
      applyPlan: (plan) => applyMergePlan(doc, plan),
      localEdges: () => doc.getEdges() as never,
      childNodesOf: (nodeId) => doc.childNodesOf?.(nodeId) as never ?? [],
      wasSubmitted: (nodeId) => adapter.wasSubmittedNode(nodeId),
      submittedSnapshot: () => {
        const snap = adapter.submittedSnapshot()
        // 适配器存的是服务器原始条目；这里用与同步相同的归一化，形状不合法的不进基准。
        return snap ? toSnapshot(snap.nodes, snap.edges) : undefined
      },
      noteServerSnapshot: (snapshot) => adapter.primeFromSnapshot(snapshot),
      onRevision: (revision) => {
        status.knownRevision = revision
      },
      // 用户正在拖节点时，不覆盖它的 position（其他字段/节点照常同步）。
      // 输入框正在编辑的节点整条 data 更新也暂缓——避免把打了一半的字换回旧值。
      editingFields: (nodeId) => editingFieldsOf(nodeId),
    },
    knownType: (type) => (doc.types ? doc.types.has(type) : true),
    subscribe: (onChange, onError) => api.subscribeChanges(onChange, onError),
    onActionsChanged: () => void reloadActions(),
    onHistoryChanged: notifyHistory,
    onError: (msg, err) => console.warn('[cloud-client] ' + msg, err),
  })

  let disposed = false
  // 装完再开订阅：否则会拿空基准比一次，把远端已有的全当成"新增"再插一遍
  void ready.then(async () => {
    if (disposed) return
    try {
      await sync.refreshBase()
      if (disposed) return
      sync.start()
      // 对账定时器在画布恢复之后才开：一开始 doc 还是本地的，扫不到真实的 running
      jobsWatcher.start()
      const finalSnapshot = sync.serverSnapshot()
      if (finalSnapshot) adapter.primeFromSnapshot(finalSnapshot)
      // 启动时把版本同步进状态（设置页 / 诊断用）
      status.knownRevision = sync.status().knownRevision
    } catch (err) {
      status.error = err instanceof Error ? err.message : String(err)
      console.warn('[cloud-client] 实时通道建立失败（画布照常可用）', err)
    }
  })

  // ==================== 6. 启动 & 兜底轮询 ====================
  let timer: ReturnType<typeof setInterval> | null = null
  function stopTimer(): void {
    if (timer) clearInterval(timer)
    timer = null
  }
  function startTimer(): void {
    stopTimer()
    const pollMs = Number(cfg.pollMs)
    if (typeof setInterval === 'function' && Number.isFinite(pollMs) && pollMs > 0) {
      timer = setInterval(() => void reloadActions(), pollMs)
    }
  }
  startTimer()
  void reloadActions()

  /**
   * 离开画布 / 插件卸载的唯一清理入口（幂等）。
   * 动作与写入器是经 root ctx 注册的，不会随插件 scope 自动回收 —— 必须在这里显式摘掉。
   */
  function cleanup(): void {
    if (disposed) return
    disposed = true
    activeSessionSet.delete(sessionRuntime)
    stopTimer()
    for (const id of [...ownActionIds]) removeOwnAction(id)
    for (const kind of [...ownAppliers]) removeOwnApplier(kind)
    jobsWatcher.stop()
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibleAgain)
    sync.stop()
    if (previousAdapters.canvas) save?.useAdapter('canvas', previousAdapters.canvas)
    if (previousAdapters.resource) save?.useAdapter('resource', previousAdapters.resource)
    if (previousAdapters.config) save?.useAdapter('config', previousAdapters.config)
    if (previousAdapters.shortcut) save?.useAdapter('shortcut', previousAdapters.shortcut)
  }
  const sessionRuntime: CanvasSessionRuntime = {
    onConfigChange: () => {
      if (disposed) return
      // 服务地址变了：config / shortcut 的 KV 适配器按新地址重建
      if (cfg.baseUrl !== kvBaseUrlApplied) applyKvAdapters()
      // 轮询间隔也可能变了：按新值重启定时器
      startTimer()
    },
    cleanup,
  }
  activeSessionSet.add(sessionRuntime)

  // 离开画布：停 SSE、退兜底轮询、把四个 adapter 换回进画布前的那一格。
  return cleanup
}

export const cloudClientPlugin: PluginModule = { name, inject, Config, apply, onCanvasReady }
