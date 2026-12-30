/**
 * CloudApi —— 与 cloud-server 说话的唯一一处（HTTP + SSE）。
 *
 * 为什么所有请求都收在这里：服务地址要能现场改（设置面板里那项），
 * 散在各处的 fetch 会各自缓存一个旧地址 —— 一处收口，换地址时改一个变量就够。
 *
 * 零 import / 零 Vue：本插件要打成自包含单文件（见 vite.config.ts 的说明）。
 */
import {
  joinUrl,
  type ChangeEvent,
  type CloudApiOptions,
  type EventSourceLike,
  type FetchLike,
  type HistoryQueryInput,
  type ServerAction,
  type ServerHistoryPage,
  type ServerJob,
} from './apiTypes.js'
import { normalizeApiBase } from './config.js'

/**
 * 管理令牌的键名与头名（就地内联 —— 本插件产物必须零 import）。
 *
 * 与 `@plume-canvas/plugin-sdk` 的 ADMIN_TOKEN_KEY / ADMIN_TOKEN_HEADER 必须一致，
 * `constants.test` 会用那边的 setAdminToken 写一份、这里读到的必须是同一个值。
 */
const ADMIN_TOKEN_KEY = 'plume_admin_token'
const ADMIN_TOKEN_HEADER = 'x-admin-token'

/**
 * 旧版遗留在 localStorage 里的管理令牌。
 *
 * 只在**登录会话拿不到**时用作恢复通道；正常登录后浏览器里不该再有它
 * （见 apps/web/src/adoptInjectedAdminToken.ts 的清理逻辑）。
 */
function readLegacyAdminToken(): string | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined
    const token = (localStorage.getItem(ADMIN_TOKEN_KEY) ?? '').trim()
    return token || undefined
  } catch {
    return undefined
  }
}

/**
 * 403 时的人话。
 *
 * 为什么需要：后台给写入口加了管理令牌，而令牌要用户自己去「设置 → 插件」填一次。
 * 没填时后台只回一句 `需要管理令牌（x-admin-token）`，云插件这边再包一层就只剩
 * `[cloud-client] 写节点失败 403` —— 用户看到的是节点上「执行失败 / 刷新后任务已中断」，
 * 完全猜不到是没填令牌（真实踩到过）。
 *
 * 所以凡是 403，都换成这句能照着做的提示；其它状态码保持原样。
 */
const TOKEN_HINT =
  '后台要求管理令牌。请打开「设置 → 插件 → 管理令牌」，粘贴后台启动日志或 <数据目录>/admin-token 里的那串，再重试。'

/**
 * 把「HTTP 状态」翻译成能照着做的错误。
 *
 * 403 的成因分两种，说法必须分开 —— 否则会把人引到错误的方向：
 *   · **写请求** 403：多半是没填管理令牌（后台只拦写入口带令牌）；
 *   · **读请求** 403：读接口本来不要令牌，那是**来源边界**（Host / Origin）拒的，
 *     让它去填令牌纯属误导（永远填不好）。
 */
function httpError(what: string, status: number, method: 'GET' | 'WRITE' = 'WRITE'): Error {
  if (status === 403) {
    return method === 'GET'
      ? new Error(
          '[cloud-client] ' + what + '被拒绝（403）：后台不认这个请求的来源。' +
            '常见原因是页面不是从后台地址打开的（换了端口 / 用了别的域名），或后台的 --trusted-host / --trusted-origin 没配对。',
        )
      : new Error('[cloud-client] ' + what + '被拒绝（403）：' + TOKEN_HINT)
  }
  return new Error('[cloud-client] ' + what + '失败 ' + status)
}

/**
 * 批量写接口的业务结果。
 *
 * 关键事实（真机踩过）：后台在**预校验失败**时仍回 HTTP 200，正文是
 * `{ ok:false, errors:[{ message }] }`。只看 `res.ok` 会把“一个都没写进去”
 * 当成保存成功，随后把本地基准推进到现在这份，下一次保存不再重发 ——
 * 刷新后改动就消失了。所以这里必须读正文，业务 `ok:false` 一律抛出。
 *
 * 兼容：老后端 / 极端代理可能不返回正文，此时按成功处理（HTTP 已是 2xx）。
 */
async function assertBatchOk(res: Response, what: string): Promise<void> {
  let body: { ok?: unknown; errors?: Array<{ message?: unknown }>; error?: unknown }
  try {
    body = (await res.json()) as typeof body
  } catch {
    return
  }
  if (!body || body.ok !== false) return
  const detail = Array.isArray(body.errors)
    ? body.errors.map((e) => String(e?.message ?? '')).filter(Boolean).join('; ')
    : typeof body.error === 'string'
      ? body.error
      : ''
  throw new Error('[cloud-client] ' + what + '失败：' + (detail || '后台未接受这次写入'))
}

export class CloudApi {
  private baseUrl: string
  private readonly doFetch: FetchLike

  constructor(private readonly opts: CloudApiOptions = {}) {
    this.baseUrl = normalizeApiBase(opts.baseUrl)
    const rawFetch = opts.fetchImpl ?? ((url, init) => fetch(url, init))
    // 唯一请求出口：所有 HTTP 方法都在这里带登录凭据。
    //
    // 2026-11-12 起，主通道是 HttpOnly 会话 cookie（`credentials: 'include'`），
    // 浏览器脚本读不到令牌。`x-admin-token` 只作为**恢复通道**：用户在旧版里手填过
    // 令牌、或后台给了 PLUME_ADMIN_TOKEN 时，仍然能过；正常登录后不会再发这个头。
    // SSE 不走这里（EventSource 不能带头），见 subscribeChanges。
    this.doFetch = (url, init) => {
      const headers = new Headers(init?.headers)
      const token = readLegacyAdminToken()
      if (token) headers.set(ADMIN_TOKEN_HEADER, token)
      return rawFetch(url, { ...(init ?? {}), headers, credentials: 'include' })
    }
  }

  /** 换服务地址（设置改了立刻生效，不用重装插件） */
  setBaseUrl(baseUrl: string): void {
    this.baseUrl = normalizeApiBase(baseUrl)
  }

  get base(): string {
    return this.baseUrl
  }

  /** 规范化后的服务根地址（空串 = 同源）；定时核对用它判断“这一页连的是哪个后台” */
  get normalizedBase(): string {
    return this.baseUrl.replace(/\/+$/, '')
  }

  /** 相对地址补成完整地址（画布内引用由调用方按当前画布先解析） */
  absolute(pathOrUrl: string): string {
    if (/^https?:/i.test(pathOrUrl)) return pathOrUrl
    return joinUrl(this.baseUrl, pathOrUrl)
  }

  // ==================== 动作清单 ====================

  /**
   * 拉动作清单。
   *
   * 带上上次的版本号：没变就只回版本号（changed:false），省掉整份清单的搬运 ——
   * 所以这个口子可以放心地每隔几秒问一次。
   */
  async fetchActions(ifVersion?: number): Promise<{ version: number; changed: boolean; actions: ServerAction[] }> {
    const qs = ifVersion === undefined ? '' : '?ifVersion=' + encodeURIComponent(String(ifVersion))
    const res = await this.doFetch(this.absolute('/api/actions' + qs), { headers: { accept: 'application/json' } })
    if (!res.ok) throw httpError('拉动作清单', res.status, 'GET')
    const body = (await res.json()) as { version?: number; changed?: boolean; actions?: ServerAction[] }
    return {
      version: typeof body.version === 'number' ? body.version : 0,
      changed: body.changed !== false,
      actions: Array.isArray(body.actions) ? body.actions : [],
    }
  }

  // ==================== 任务 ====================

  /** 下单 → jobId */
  async createJob(input: {
    canvasId: string
    nodeId: string
    actionId: string
    prompts?: Array<{ type: 'tag' | 'prompt'; value: string }>
    values?: Record<string, unknown>
    resources?: Array<{ id?: string; kind: string; name?: string; url?: string; value?: string }>
  }): Promise<string> {
    const res = await this.doFetch(this.absolute('/api/jobs'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; jobId?: string; error?: string }
    // 403 优先翻译成「去填令牌」（后台原文太抽象，用户看不出要做什么）
    if (!res.ok || !body.jobId) throw res.status === 403 ? httpError('下单', 403) : new Error(body.error ?? '[cloud-client] 下单失败 ' + res.status)
    return body.jobId
  }

  /** 查任务（底栏轮询的兜底用） */
  async getJob(jobId: string): Promise<ServerJob | undefined> {
    const res = await this.doFetch(this.absolute('/api/jobs/' + encodeURIComponent(jobId)), {
      headers: { accept: 'application/json' },
    })
    if (res.status === 404) return undefined
    if (!res.ok) throw httpError('查任务', res.status, 'GET')
    const body = (await res.json()) as { job?: ServerJob }
    return body.job
  }

  /**
   * 批量查任务（前端那一条全局定时器用）。
   *
   * 一次问一批，**不是**一次问一个：画布上同时跑三个节点时，三轮请求变成一轮。
   * 后台查不到的号返回 null（调用方据此写「任务不在后台了」），不整批失败。
   */
  async getJobs(jobIds: readonly string[]): Promise<Record<string, ServerJob | null>> {
    const ids = jobIds.filter((id) => typeof id === 'string' && id !== '')
    if (ids.length === 0) return {}
    const res = await this.doFetch(
      this.absolute('/api/jobs?ids=' + encodeURIComponent(ids.join(','))),
      { headers: { accept: 'application/json' } },
    )
    if (!res.ok) throw httpError('批量查任务', res.status, 'GET')
    const body = (await res.json()) as { jobs?: Record<string, ServerJob | null> }
    return body.jobs ?? {}
  }

  /** 查某节点当前有没有在跑的任务（前端据此禁用「发送」，挡住连点重复下单） */
  async activeJob(canvasId: string, nodeId: string): Promise<{ jobId: string; progress?: number } | null> {
    const res = await this.doFetch(
      this.absolute('/api/jobs/active?canvasId=' + encodeURIComponent(canvasId) + '&nodeId=' + encodeURIComponent(nodeId)),
      { headers: { accept: 'application/json' } },
    )
    /*
     * 404 当「没有在跑的任务」是合理的；**其它失败不能也吞掉**。
     * 以前任何非 2xx 都返回 null —— 令牌缺失（403）时「发送」按钮不会被禁用，
     * 用户连点就会重复下单。现在只有 404 走这个降级，其它照抛。
     */
    if (res.status === 404) return null
    if (!res.ok) throw httpError('查进行中的任务', res.status, 'GET')
    const body = (await res.json()) as { active?: { jobId: string; progress?: number } | null }
    return body.active ?? null
  }

  /** 取消任务（进后台 → 后台再去服务端真取消） */
  async cancelJob(jobId: string): Promise<void> {
    const res = await this.doFetch(this.absolute('/api/jobs/' + encodeURIComponent(jobId) + '/cancel'), {
      method: 'POST',
    })
    /*
     * 以前不看状态码 —— 403 / 404 都被当成「取消成功」，用户以为停了，其实还在跑烧额度。
     * 这里按写请求处理：失败要抛，让调用方（节点的「取消」按钮）能显示出来。
     */
    if (!res.ok) throw httpError('取消任务', res.status)
  }

  // ==================== 历史 ====================

  async fetchHistory(q: HistoryQueryInput = {}): Promise<ServerHistoryPage> {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(q)) {
      // signal 不是查询参数（切页签时用它取消过期请求）
      if (k === 'signal') continue
      if (v !== undefined && v !== '') params.set(k, String(v))
    }
    const qs = params.toString()
    const res = await this.doFetch(this.absolute('/api/history' + (qs ? '?' + qs : '')), {
      headers: { accept: 'application/json' },
      ...(q.signal ? { signal: q.signal } : {}),
    })
    if (!res.ok) throw httpError('拉历史', res.status, 'GET')
    const body = (await res.json()) as Partial<ServerHistoryPage>
    return {
      items: body.items ?? [],
      total: body.total ?? 0,
      page: body.page ?? 1,
      pageSize: body.pageSize ?? 20,
      summary: body.summary ?? { total: 0, byKind: {} },
    }
  }

  // ==================== 画布 ====================

  // ==================== 平台管理（provider 管理） ====================

  /** 拉平台清单（含声明的 config 与掩码后的账号值） */
  async fetchProviders(): Promise<import('./apiTypes.js').ProviderRow[]> {
    const res = await this.doFetch(this.absolute('/api/providers'), { headers: { accept: 'application/json' } })
    if (!res.ok) throw httpError('拉平台清单', res.status, 'GET')
    const body = (await res.json()) as { providers?: import('./apiTypes.js').ProviderRow[] }
    return Array.isArray(body.providers) ? body.providers : []
  }

  /** 保存一个 provider 文件的账号清单（整体替换） */
  async saveProviderAccounts(file: string, accounts: Array<{ id: string; name?: string; values: Record<string, string | number | boolean> }>): Promise<void> {
    const res = await this.doFetch(this.absolute('/api/providers/' + encodeURIComponent(file) + '/config'), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accounts }),
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? '[cloud-client] 保存平台配置失败 ' + res.status)
    }
  }

  /** 启用 / 停用一个 provider 文件（文件不动，装载时跳过） */
  async setProviderEnabled(file: string, enabled: boolean): Promise<void> {
    const res = await this.doFetch(
      this.absolute('/api/providers/' + encodeURIComponent(file) + (enabled ? '/enable' : '/disable')),
      { method: 'POST' },
    )
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? '[cloud-client] 切换平台状态失败 ' + res.status)
    }
  }

  /** 删除一个 provider 文件（重启不再铺回） */
  async deleteProvider(file: string): Promise<void> {
    const res = await this.doFetch(this.absolute('/api/providers/' + encodeURIComponent(file)), { method: 'DELETE' })
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? '[cloud-client] 删除平台失败 ' + res.status)
    }
  }

  /** 强制重扫 provider 目录（改配置 / 启停后后台自己会刷；这个给「强制刷新」按钮用） */
  async reloadProviders(): Promise<void> {
    const res = await this.doFetch(this.absolute('/api/providers/reload'), { method: 'POST' })
    if (!res.ok) throw new Error('[cloud-client] 强制刷新失败 ' + res.status)
  }

  /**
   * 保存「平台通用值 + 每账号值 + 账号级字段」（新结构，点分隔 key）。
   *
   * 与 `saveProviderAccounts` 的分工：那个走旧接口（只交账号），这个能表达
   * 「哪些字段是平台通用、哪些按账号」。界面用这个。
   */
  async saveProviderValues(
    file: string,
    payload: {
      platformId?: string
      shared: Record<string, string | number | boolean>
      accountFields: string[]
      accounts: Array<{ id: string; name?: string; default?: boolean; values: Record<string, string | number | boolean> }>
    },
  ): Promise<void> {
    const res = await this.doFetch(this.absolute('/api/providers/' + encodeURIComponent(file) + '/values'), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? '[cloud-client] 保存平台配置失败 ' + res.status)
    }
  }

  /** 保存生成类型 → 默认模型（全局） */
  async saveModelDefaults(defaults: Record<string, string>): Promise<void> {
    const res = await this.doFetch(this.absolute('/api/providers/model-defaults'), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ defaults }),
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error ?? '[cloud-client] 保存默认模型失败 ' + res.status)
    }
  }

  /** 读画布（节点 + 边 + 视口） */
  async readCanvas(
    canvasId: string,
  ): Promise<{ nodes: unknown[]; edges: unknown[]; view: unknown; revision?: number }> {
    const res = await this.doFetch(this.absolute('/api/canvases/' + encodeURIComponent(canvasId)), {
      headers: { accept: 'application/json' },
    })
    if (!res.ok) throw httpError('读画布', res.status, 'GET')
    const body = (await res.json()) as {
      ok?: boolean
      nodes?: unknown[]
      edges?: unknown[]
      view?: unknown
      revision?: number
    }
    // HTTP 200 + 业务失败不能当成“空画布”：否则定时核对会把整张画布误判成被清空。
    if (body.ok === false) throw new Error('[cloud-client] 读画布失败：后台返回 ok:false')
    return {
      nodes: Array.isArray(body.nodes) ? body.nodes : [],
      edges: Array.isArray(body.edges) ? body.edges : [],
      view: body.view ?? null,
      ...(typeof body.revision === 'number' && Number.isFinite(body.revision)
        ? { revision: Math.floor(body.revision) }
        : {}),
    }
  }

  /**
   * 只读画布图版本（定时“ping”用）。
   * 不解析整张画布；画布不存在抛 404（由调用方决定是否停用核对）。
   * 旧服务端没有这个接口时返回 undefined，客户端降级为低频完整快照核对。
   */
  async readCanvasRevision(canvasId: string): Promise<number | undefined> {
    const res = await this.doFetch(
      this.absolute('/api/canvases/' + encodeURIComponent(canvasId) + '/revision'),
      { headers: { accept: 'application/json', 'cache-control': 'no-cache' } },
    )
    /*
     * 404 有两种含义，必须分开：
     * - 新服务端：路由在，但**画布还没有落盘**（新建的空画布）→ 版本应为 0，不能降级；
     * - 旧服务端：整条路由不存在 → 返回 undefined，客户端进入兼容模式。
     * 两者都只能看到状态码，所以再读一次正文里有没有明确的「画布不存在」。
     */
    if (res.status === 404) {
      const body = (await res.json().catch(() => ({}))) as { error?: unknown }
      if (typeof body.error === 'string' && body.error.includes('画布不存在')) return 0
      return undefined
    }
    if (!res.ok) throw httpError('核对画布版本', res.status, 'GET')
    const body = (await res.json()) as { ok?: boolean; revision?: number }
    if (body.ok === false) throw new Error('[cloud-client] 核对画布版本失败：后台返回 ok:false')
    return typeof body.revision === 'number' && Number.isFinite(body.revision)
      ? Math.floor(body.revision)
      : undefined
  }

  /**
   * 上传一个资源（原始字节）→ 拿到画布内资源地址。
   *
   * 关键字段是 `hashName`：调用方据此拼**逻辑 ID** `<canvasId>/<hashName>`（见 cloudResourceAdapter），
   * 地址只是 resolve 时现拼的产物，不进节点。
   */
  async uploadResource(canvasId: string, bytes: Blob, name: string): Promise<{ hashName: string; url: string }> {
    const url =
      '/api/canvases/' + encodeURIComponent(canvasId) + '/resources?name=' + encodeURIComponent(name)
    return await this.postResource(url, bytes, canvasId)
  }

  /**
   * 传一个**固定名**资源（服务端的"槽位"口）：同名原地覆盖，地址可推算。
   *
   * 用于缩略图 / 视频帧图这类"名字由源和参数决定"的资源 ——
   * 只有地址可推算，才能"先查有没有、没有才生成"（见 cloudResourceAdapter.putResource）。
   */
  async uploadResourceToSlot(
    canvasId: string,
    bytes: Blob,
    slot: string,
    name: string,
  ): Promise<{ hashName: string; url: string }> {
    const url =
      '/api/canvases/' +
      encodeURIComponent(canvasId) +
      '/resources?slot=' +
      encodeURIComponent(slot) +
      '&name=' +
      encodeURIComponent(name)
    return await this.postResource(url, bytes, canvasId)
  }

  /** 上传资源这一步两个入口共用（差别只在查询串） */
  private async postResource(
    url: string,
    bytes: Blob,
    canvasId: string,
  ): Promise<{ hashName: string; url: string }> {
    const res = await this.doFetch(this.absolute(url), {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: bytes as unknown as BodyInit,
    })
    if (!res.ok) throw httpError('上传资源', res.status)
    const body = (await res.json()) as { hashName?: string }
    if (!body.hashName) throw new Error('[cloud-client] 上传资源返回异常')
    return {
      hashName: body.hashName,
      url: '/api/canvases/' + canvasId + '/resources/' + body.hashName,
    }
  }

  /**
   * 这个资源地址**存在吗**（HEAD 探测）。
   *
   * 用途：派生资源（缩略图/帧图）用裸引用记名，要知道"之前生成过没有"只能问服务端。
   * 不抛错：网络异常一律当"不存在"（调用方会重新生成一次，功能不受影响）。
   */
  async resourceExists(pathOrUrl: string): Promise<boolean> {
    try {
      const res = await this.doFetch(this.absolute(pathOrUrl), { method: 'HEAD' })
      return res.ok
    } catch {
      return false
    }
  }

  /** 增量写节点（后台与网页两个写方共用同一个口子，谁都不会盖掉谁）；带画布 id，多画布各写各的 */
  async patchNodes(canvasId: string, body: { add?: unknown[]; delete?: string[]; update?: unknown[] }): Promise<void> {
    const res = await this.doFetch(this.absolute('/api/canvases/' + encodeURIComponent(canvasId) + '/nodes'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw httpError('写节点', res.status)
    await assertBatchOk(res, '写节点')
  }

  /** 增量写边（同上） */
  async patchEdges(canvasId: string, body: { add?: unknown[]; delete?: string[]; update?: unknown[] }): Promise<void> {
    const res = await this.doFetch(this.absolute('/api/canvases/' + encodeURIComponent(canvasId) + '/edges'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw httpError('写连线', res.status)
    await assertBatchOk(res, '写连线')
  }

  /** 写视口 */
  async putView(canvasId: string, view: unknown): Promise<void> {
    const res = await this.doFetch(this.absolute('/api/canvases/' + encodeURIComponent(canvasId) + '/view'), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(view),
    })
    if (!res.ok) throw httpError('写视口', res.status)
  }

  /** 整包写画布（"以这份为准"：首次上云时把本地推上去） */
  async replaceCanvas(canvasId: string, nodes: unknown[], edges: unknown[]): Promise<void> {
    const res = await this.doFetch(this.absolute('/api/canvases/' + encodeURIComponent(canvasId)), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nodes, edges }),
    })
    if (!res.ok) throw httpError('写画布', res.status)
  }

  // ==================== 实时通道 ====================

  /**
   * 探一下 SSE 端点的**状态码**（EventSource 自己拿不到）。
   *
   * 为什么要有它：`EventSource.onerror` 只会说「断了」，403（来源边界）与网络抖动在里面长得一样。
   * 用一次普通 GET 问出状态码，才能给用户一句能照做的提示。
   * 不读正文、立刻取消流 —— 它只用来拿状态码，不该多占一条长连接。
   */
  private async probeEventsStatus(): Promise<number | undefined> {
    try {
      const res = await this.doFetch(this.absolute('/api/kv/events'), {
        headers: { accept: 'text/event-stream' },
      })
      try {
        await res.body?.cancel()
      } catch {
        /* 没有 body / 已经关了 */
      }
      return res.status
    } catch {
      return undefined
    }
  }

  /**
   * 订阅"哪个 (type,key) 变了"。
   *
   * 有意**不带 type 过滤**：一条连接要同时听画布（canvas 域）与清单/历史（config 域）——
   * 事件接口只支持按域过滤，不合并就得开好几条连接。
   */
  subscribeChanges(onChange: (e: ChangeEvent) => void, onError?: (msg: string) => void): () => void {
    const factory = this.opts.createEventSource
    const url = this.absolute('/api/kv/events')

    // 先复用宿主（@plume-canvas/web）挂在全局上的**共享连接**：本应用里首页 / 画布 /
    // 本插件都在订阅同一条 /api/kv/events，各开各的会让一个页面上出现好几条
    // **永不关闭**的长连接。浏览器对单个域名的并发上限是 6 条，占满之后页面里
    // 所有普通请求只能排队（用户报的"网页卡住、请求停在待处理"）。
    //
    // 只在没有自定义 SSE 工厂时走这条路：工厂是测试/宿主注入的确定性替身，
    // 绕过它会让那些用例失去意义。
    const shared = factory ? undefined : sharedKvEvents()
    if (shared) {
      try {
        return shared.subscribe(url, (e) => {
          if (e && typeof e.key === 'string' && typeof e.type === 'string') onChange(e)
        })
      } catch (err) {
        onError?.('无法订阅实时通道：' + (err instanceof Error ? err.message : String(err)))
        return () => {}
      }
    }

    if (!factory && typeof EventSource === 'undefined') return () => {}

    const create =
      factory ?? ((url: string) => new EventSource(url, { withCredentials: true }) as unknown as EventSourceLike)

    let source: EventSourceLike | null = null
    try {
      source = create(url)
      source.addEventListener('message', (e) => {
        // 事件内容只用来判断"哪个 (type,key) 变了"；真数据一律现读（服务器只报 key，不带值）
        try {
          const parsed = JSON.parse(String(e?.data ?? '')) as ChangeEvent
          if (parsed && typeof parsed.key === 'string' && typeof parsed.type === 'string') onChange(parsed)
        } catch {
          /* 解析不了就当没收到：宁可漏一次通知，也不要因为坏帧把订阅打断 */
        }
      })
      /*
       * 断线交给 EventSource 自己重连（浏览器内置，带退避），但**别只说「断开」**。
       *
       * EventSource 拿不到状态码，所以这里在头两次失败时补一发探测请求，把真实原因问出来：
       *   · 403 → 来源边界拒了（后台不认这个页面的 Host/Origin），重连一万次也不会好；
       *   · 404/500 → 端点或后台有问题。
       * 只探头两次：之后就是纯网络抖动，交给浏览器退避，不该每 3 秒打一次探测。
       */
      let errorCount = 0
      source.onerror = () => {
        errorCount += 1
        if (errorCount > 2) return
        void this.probeEventsStatus().then((status) => {
          if (status === 403) {
            onError?.(
              '实时通道被拒（403）：后台不认这个页面的来源。' +
                '常见原因是页面不是从后台地址打开的（换了端口 / 用了别的域名），' +
                '或后台的 --trusted-host / --trusted-origin 没配对。',
            )
          } else if (status !== undefined && status >= 400) {
            onError?.('实时通道连不上（HTTP ' + status + '），后台可能没起来或该端点不可用。')
          } else {
            onError?.('实时通道断开，浏览器会自动重连')
          }
        })
      }
    } catch (err) {
      onError?.('无法订阅实时通道：' + (err instanceof Error ? err.message : String(err)))
      return () => {}
    }
    return () => {
      source?.close()
      source = null
    }
  }
}

/**
 * 宿主提供的共享 KV 实时通道（见 ui 的 composables/kvEvents）。
 *
 * 本插件是**独立打包**的（产物自包含、零 import），拿不到 ui 的模块导出，
 * 所以约定走全局键。取不到（别的宿主 / 单测 / 纯 Node）就返回 undefined，
 * 调用方退回自己开一条 —— 行为不因缺这个全局而坏掉。
 */
const KV_EVENTS_GLOBAL_KEY = '__plumeKvEvents'

interface SharedKvEvents {
  subscribe(path: string, onEvent: (e: ChangeEvent) => void): () => void
}

function sharedKvEvents(): SharedKvEvents | undefined {
  const bag = globalThis as unknown as Record<string, unknown>
  const v = bag[KV_EVENTS_GLOBAL_KEY]
  if (!v || typeof v !== 'object') return undefined
  const subscribe = (v as { subscribe?: unknown }).subscribe
  if (typeof subscribe !== 'function') return undefined
  return v as SharedKvEvents
}
