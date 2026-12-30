/**
 * providerManagerService —— 「平台」页的数据与动作。
 *
 * 契约（与后台 `/api/providers` 同形）：
 *   - 平台：id / 名字 / 介绍 / 图标 / 启停 / 动作数
 *   - 配置：字段声明 `config`，`accountFields` 说明哪些按账号存，`shared` 是平台通用值
 *   - 账号：id / 名字 / 默认 / 每号的值
 *   - 默认模型：按「生成类型」存（`photo` 那类不是平台属性）
 *
 * 用户口径 2026-11-10：
 * 1. 通用与账号级是**同一张清单**，靠每项一个开关切换；
 * 2. 账号可展开做全量配置，并标出与通用值的差异；
 * 3. 刷新按钮不需要 —— 后台改完会广播 `providers-version`，这里订阅即可；
 * 4. 多账号只出现在下拉的二级菜单里，模型本身仍是一行。
 */
import { reactive } from 'vue'
import { withAdminToken, type Context } from '@plume-canvas/plugin-sdk'

/** 一个配置字段（与后台 ProviderConfigField 同形） */
export interface ProviderField {
  key: string
  label?: string
  description?: string
  type: 'string' | 'text' | 'number' | 'boolean' | 'select' | 'secret'
  default?: string | number | boolean
  options?: Array<{ label: string; value: string }>
  placeholder?: string
  min?: number
  max?: number
  step?: number
}

export interface ProviderAccountRow {
  id: string
  name?: string
  default?: boolean
  values: Record<string, string | number | boolean>
}

export interface ProviderRow {
  id: string
  file: string
  builtin?: boolean
  /** 来源：数据目录 / 插件自带 / 随包自带（用户 2026-12-03） */
  origin?: 'user' | 'plugin' | 'builtin'
  /** 插件自带时的归属插件 */
  owner?: { kind: 'plugin'; id: string; title?: string }
  /** 能不能删文件（只有数据目录里的能删） */
  deletable?: boolean
  title?: string
  description?: string
  icon?: string
  enabled: boolean
  actions: number
  config: ProviderField[]
  accountFields?: string[]
  shared?: Record<string, string | number | boolean>
  accounts: ProviderAccountRow[]
  /** 这个平台的模型明细 */
  models?: Array<{ id: string; title: string; description?: string; nodeTypes: string[]; group?: string }>
  /** 这个平台服务哪些类型（后台给了就按它分；没给时按模型自己的 nodeTypes 判） */
  nodeTypes?: string[]
  /** 用户关掉的模型（动作 id）：底栏模型下拉里不显示，但在这里随时能打开 */
  disabledModels?: string[]
}

/** 调用记录列表项（与后台 providers/requestLog.ts 同形） */
export interface ProviderCallSummary {
  jobId: string
  canvasId: string
  nodeId: string
  actionId: string
  title?: string
  providerId: string
  startedAt: string
  finishedAt?: string
  status?: string
  callCount: number
  error?: string
  hosts: string[]
}

export interface ProviderCall {
  seq: number
  at: string
  method: string
  url: string
  requestHeaders?: Record<string, string>
  requestBody?: string
  requestTruncated?: boolean
  status?: number
  responseHeaders?: Record<string, string>
  responseBody?: string
  responseTruncated?: boolean
  durationMs?: number
  error?: string
}

export interface ProviderCallRecord {
  jobId: string
  canvasId: string
  nodeId: string
  actionId: string
  providerId: string
  title?: string
  startedAt: string
  finishedAt?: string
  input?: unknown
  calls: ProviderCall[]
  status?: string
  error?: string
}

/** 一个账号的草稿（编辑中的副本，保存前不动真身） */
export interface AccountDraft {
  id: string
  name: string
  isDefault: boolean
  values: Record<string, string | number | boolean>
}

export interface ProviderManagerState {
  loading: boolean
  error: string
  rows: ProviderRow[]
  /**
   * 平台列表的分类筛选（用户 2026-12-03）：默认「全部」。
   *
   * `builtin` 同时包含随包自带与插件自带 —— 它们在界面上都是「自带」，
   * 只是来源文案不同；用户想看的分类是「谁带来的 vs 我自己放的」，不是目录名。
   */
  filter: 'all' | 'enabled' | 'disabled' | 'builtin' | 'user'
  /** 当前正在编辑的平台 id（null = 列表视图） */
  editingId: string | null
  /** 编辑中：平台通用值 */
  shared: Record<string, string | number | boolean>
  /** 编辑中：哪些字段按账号存 */
  accountFields: string[]
  /** 编辑中：账号草稿 */
  accounts: AccountDraft[]
  busy: boolean
  /** 哪些账号卡片是展开的（`pid:index`） */
  expanded: string[]
  /** 正在「编辑全局属性」的账号（`pid:index`） */
  editingSharedOf: string | null
  /** 编辑中：这个平台里被关掉的模型（动作 id） */
  disabledModels: string[]
  /** 顶层视图：平台列表 / 调用记录（用户 2026-12-02） */
  view: 'platforms' | 'calls'
  calls: ProviderCallSummary[]
  callsLoading: boolean
  callsError: string
  /** 正在看的那条记录（null = 列表） */
  callDetail: ProviderCallRecord | null
}

/** 确认框（只用那一个方法；命名避开裸 confirm，见 noNativeDialogs 守卫） */
export interface ConfirmLike {
  ask(opts: { title: string; description?: string; confirmText?: string; cancelText?: string }): Promise<boolean>
}

export interface SettingsLike {
  get(key: string): unknown
  onChange?(fn: (key: string, value: unknown) => void): { dispose(): void }
}

/** JSON 美化；不是 JSON 就原样返回（日志里常有非 JSON 的错误页） */
function prettyTextOf(text: string): string {
  const t = String(text ?? '')
  const s = t.trim()
  if (!s || (s[0] !== '{' && s[0] !== '[')) return t
  try {
    return JSON.stringify(JSON.parse(s), null, 2)
  } catch {
    return t
  }
}

/** 任何值 → 可读 JSON（undefined 变成 null，避免拼出空串） */
function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v ?? null, null, 2)
  } catch {
    return String(v)
  }
}

export function createProviderManagerService(ctx: Context, feedback?: ConfirmLike) {
  const settings = ctx.tryGet<SettingsLike>('settings')

  function baseOf(): string {
    const raw = settings?.get('cloudClientBaseUrl')
    if (typeof raw === 'string' && /^https?:\/\/[^/\s]+/i.test(raw.trim())) return raw.trim().replace(/\/+$/, '')
    return ''
  }

  async function call(path: string, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers)
    for (const [k, v] of Object.entries(withAdminToken())) headers.set(k, v)
    return fetch(baseOf() + path, {
      ...init,
      headers,
      credentials: init?.credentials ?? 'include',
    })
  }

  const state = reactive<ProviderManagerState>({
    loading: false,
    error: '',
    rows: [],
    filter: 'all',
    editingId: null,
    shared: {},
    accountFields: [],
    accounts: [],
    busy: false,
    expanded: [],
    editingSharedOf: null,
    disabledModels: [],
    view: 'platforms',
    calls: [],
    callsLoading: false,
    callsError: '',
    callDetail: null,
  })

  async function refresh(): Promise<void> {
    state.loading = true
    state.error = ''
    try {
      const res = await call('/api/providers')
      if (!res.ok) throw new Error('拉平台清单失败 ' + res.status)
      const body = (await res.json()) as { providers?: ProviderRow[] }
      state.rows = Array.isArray(body.providers) ? body.providers : []
    } catch (err) {
      state.error = err instanceof Error ? err.message : String(err)
    } finally {
      state.loading = false
    }
  }

  function rowOf(id: string): ProviderRow | undefined {
    return state.rows.find((r) => r.id === id)
  }

  /** 平台的名字：provider 没写时回落 id */
  function titleOf(row: ProviderRow): string {
    return row.title && row.title.trim() !== '' ? row.title : row.id
  }

  /** 来源显示文案：「数据目录 / 插件 · 名称 / 随包自带」 */
  function originLabelOf(row: ProviderRow): string {
    if (row.builtin && !row.file) return '内置（没有文件）'
    if (row.origin === 'plugin') return '插件 · ' + (row.owner?.title || row.owner?.id || '')
    if (row.origin === 'builtin') return '随包自带'
    return '数据目录'
  }

  /** 能不能删：只认数据目录里的文件；老接口没给 deletable 时按 origin 回落 */
  function canDelete(row: ProviderRow): boolean {
    if (row.deletable !== undefined) return row.deletable
    return Boolean(row.file) && (row.origin === undefined || row.origin === 'user')
  }

  /** 是不是「自带」：随包自带 + 插件自带 + 没有文件的内置平台，界面上都归这一类 */
  function isBuiltinRow(row: ProviderRow): boolean {
    if (row.builtin && !row.file) return true
    return row.origin === 'builtin' || row.origin === 'plugin'
  }

  /**
   * 列表排序（用户 2026-12-03）：
   *   1. 自带在最上面（随包自带 → 插件自带 → 没有文件的内置）；
   *   2. 然后用户自己的；
   *   3. 同一类里启用的在前、停用的在后，最后按名字排。
   *
   * 为什么要固定顺序：平台越多越难找；自带那几条通常只用一次，放最上面
   * 不挡日常操作，也符合「我想先看看官方给了什么」。
   */
  function originRank(row: ProviderRow): number {
    if (row.builtin && !row.file) return 0
    if (row.origin === 'builtin') return 1
    if (row.origin === 'plugin') return 2
    return 3
  }

  function sortedRows(): ProviderRow[] {
    return [...state.rows].sort((a, b) => {
      const byOrigin = originRank(a) - originRank(b)
      if (byOrigin !== 0) return byOrigin
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
      return titleOf(a).localeCompare(titleOf(b), 'zh-Hans-CN')
    })
  }

  /** 当前分类下要显示的平台（默认 = 全部，顺序见 sortedRows） */
  function visibleRows(): ProviderRow[] {
    const all = sortedRows()
    switch (state.filter) {
      case 'enabled':
        return all.filter((r) => r.enabled)
      case 'disabled':
        return all.filter((r) => !r.enabled)
      case 'builtin':
        return all.filter((r) => isBuiltinRow(r))
      case 'user':
        return all.filter((r) => !isBuiltinRow(r))
      default:
        return all
    }
  }

  /** 每个分类的数量（筛选条上直接显示，不用点进去才知道空不空） */
  function filterCounts(): Record<ProviderManagerState['filter'], number> {
    const all = state.rows
    return {
      all: all.length,
      enabled: all.filter((r) => r.enabled).length,
      disabled: all.filter((r) => !r.enabled).length,
      builtin: all.filter((r) => isBuiltinRow(r)).length,
      user: all.filter((r) => !isBuiltinRow(r)).length,
    }
  }

  function setFilter(filter: ProviderManagerState['filter']): void {
    state.filter = filter
  }

  function isAccountField(key: string): boolean {
    return state.accountFields.includes(key)
  }

  function openEdit(row: ProviderRow): void {
    if (!row.file) return
    state.editingId = row.id
    state.shared = { ...(row.shared ?? {}) }
    // 给每个字段补一个默认（未存过时用声明里的 default）
    for (const f of row.config) {
      if (state.shared[f.key] === undefined && f.default !== undefined) state.shared[f.key] = f.default
    }
    state.accountFields = [...(row.accountFields ?? [])]
    state.accounts = row.accounts.map((a) => ({
      id: a.id,
      name: a.name ?? '',
      isDefault: a.default === true,
      values: { ...a.values },
    }))
    if (state.accounts.length === 0) {
      state.accounts = [{ id: 'main', name: '默认', isDefault: true, values: {} }]
    }
    if (!state.accounts.some((a) => a.isDefault)) state.accounts[0]!.isDefault = true
    state.expanded = []
    state.editingSharedOf = null
    state.disabledModels = [...(row.disabledModels ?? [])]
  }

  function closeEdit(): void {
    state.editingId = null
    state.shared = {}
    state.accountFields = []
    state.accounts = []
    state.expanded = []
    state.editingSharedOf = null
    state.disabledModels = []
  }

  /**
   * 切换某个字段是不是「账号级」。
   *
   * 转成账号级时，把当前通用值搬到第一个账号作为初始值（用户口径：
   * 「指定后把该配置单独提炼到账号里作为第一项」），其余账号留空 = 继承通用值。
   * 转回通用时，取第一个账号的值作为通用值。
   */
  function toggleAccountField(key: string): void {
    if (isAccountField(key)) {
      const first = state.accounts[0]
      state.shared[key] = first?.values[key] ?? state.shared[key] ?? ''
      state.accountFields = state.accountFields.filter((k) => k !== key)
      for (const a of state.accounts) delete a.values[key]
      return
    }
    state.accountFields = [...state.accountFields, key]
    const base = state.shared[key] ?? ''
    state.accounts.forEach((a, i) => {
      if (i === 0) a.values[key] = a.values[key] ?? base
    })
  }

  function addAccount(): void {
    const n = state.accounts.length
    const values: Record<string, string | number | boolean> = {}
    // 只为账号级字段建空位（用户口径：通用属性不重复）
    for (const key of state.accountFields) values[key] = ''
    state.accounts.push({ id: 'account-' + (n + 1), name: '账号 ' + (n + 1), isDefault: false, values })
  }

  function removeAccount(index: number): void {
    if (state.accounts.length <= 1) return
    const wasDefault = state.accounts[index]?.isDefault === true
    state.accounts.splice(index, 1)
    if (wasDefault && state.accounts[0]) state.accounts[0].isDefault = true
    state.expanded = state.expanded.filter((k) => k !== `${state.editingId}:${index}`)
  }

  function setDefaultAccount(index: number): void {
    state.accounts.forEach((a, i) => (a.isDefault = i === index))
  }

  function toggleExpanded(index: number): void {
    const key = `${state.editingId}:${index}`
    state.expanded = state.expanded.includes(key)
      ? state.expanded.filter((k) => k !== key)
      : [...state.expanded, key]
  }

  function isExpanded(index: number): boolean {
    return state.expanded.includes(`${state.editingId}:${index}`)
  }

  function toggleEditShared(index: number): void {
    const key = `${state.editingId}:${index}`
    state.editingSharedOf = state.editingSharedOf === key ? null : key
    if (state.editingSharedOf === key) toggleExpandedOpen(index)
  }

  function toggleExpandedOpen(index: number): void {
    if (!isExpanded(index)) state.expanded = [...state.expanded, `${state.editingId}:${index}`]
  }

  function isEditingShared(index: number): boolean {
    return state.editingSharedOf === `${state.editingId}:${index}`
  }

  /** 这个模型的开关是不是打开的（没有记录 = 打开） */
  function isModelEnabled(actionId: string): boolean {
    return !state.disabledModels.includes(actionId)
  }

  /**
   * 拨一个模型的开关。
   *
   * 只改草稿，保存时和账号一起提交 —— 与「账号 / 配置」同一个保存按钮，
   * 这样用户改到一半点取消时底栏不会先变。
   */
  function toggleModel(actionId: string): void {
    state.disabledModels = state.disabledModels.includes(actionId)
      ? state.disabledModels.filter((id) => id !== actionId)
      : [...state.disabledModels, actionId]
  }

  async function saveEdit(): Promise<string | null> {
    const row = state.editingId ? rowOf(state.editingId) : undefined
    if (!row) return null
    const seen = new Set<string>()
    for (const a of state.accounts) {
      const id = a.id.trim()
      if (!id) return '每个账号都要填账号 ID'
      if (seen.has(id)) return '账号 ID 不能重复：' + id
      seen.add(id)
    }
    if (state.accounts.length === 0) return '至少保留一个账号'

    state.busy = true
    try {
      const res = await call('/api/providers/' + encodeURIComponent(row.file) + '/values', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          platformId: row.id,
          shared: state.shared,
          accountFields: state.accountFields,
          accounts: state.accounts.map((a) => ({
            id: a.id.trim(),
            ...(a.name.trim() ? { name: a.name.trim() } : {}),
            ...(a.isDefault ? { default: true } : {}),
            values: a.values,
          })),
        }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error ?? '保存失败 ' + res.status)
      }
      // 模型开关单独存一份（不动账号与字段值）；失败要说出来，别让开关看着像成功了
      const modelRes = await call('/api/providers/model-disabled', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ platformId: row.id, disabled: state.disabledModels }),
      })
      if (!modelRes.ok) {
        const body = (await modelRes.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error ?? '保存模型开关失败 ' + modelRes.status)
      }
      closeEdit()
      await refresh()
      return null
    } catch (err) {
      return err instanceof Error ? err.message : String(err)
    } finally {
      state.busy = false
    }
  }

  async function toggleEnabled(row: ProviderRow): Promise<string | null> {
    state.busy = true
    try {
      const res = await call('/api/providers/' + encodeURIComponent(row.file) + (row.enabled ? '/disable' : '/enable'), {
        method: 'POST',
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error ?? '切换失败 ' + res.status)
      }
      await refresh()
      return null
    } catch (err) {
      return err instanceof Error ? err.message : String(err)
    } finally {
      state.busy = false
    }
  }

  async function remove(row: ProviderRow): Promise<string | null> {
    const ok = await feedback?.ask({
      title: '删除平台「' + titleOf(row) + '」？',
      description: '会删除文件 ' + row.file + '，它的模型会立刻从底栏消失。\n删除后重启也不会自动装回来。',
      confirmText: '删除',
      cancelText: '取消',
    })
    if (ok === false) return null
    state.busy = true
    try {
      const res = await call('/api/providers/' + encodeURIComponent(row.file), { method: 'DELETE' })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error ?? '删除失败 ' + res.status)
      }
      if (state.editingId === row.id) closeEdit()
      await refresh()
      return null
    } catch (err) {
      return err instanceof Error ? err.message : String(err)
    } finally {
      state.busy = false
    }
  }

  // 服务地址改了 → 立刻按新地址重拉（与 cloud-client 同一条 onChange 通道）
  const offSettings = settings?.onChange?.(() => void refresh())
  ctx.effect(() => () => offSettings?.dispose())

  /**
   * 调用记录（只读）：每次生成到底发了什么、对方回了什么。
   * 默认只拉最近 100 条；点开一条才拉详情（体可能很大）。
   */
  async function refreshCalls(): Promise<void> {
    state.callsLoading = true
    state.callsError = ''
    try {
      const res = await call('/api/provider-calls?limit=100')
      if (!res.ok) throw new Error('拉调用记录失败 ' + res.status)
      const body = (await res.json()) as { items?: ProviderCallSummary[] }
      state.calls = Array.isArray(body.items) ? body.items : []
    } catch (err) {
      state.callsError = err instanceof Error ? err.message : String(err)
    } finally {
      state.callsLoading = false
    }
  }

  async function openCall(jobId: string): Promise<void> {
    try {
      const res = await call('/api/provider-calls/' + encodeURIComponent(jobId))
      if (!res.ok) throw new Error('读记录失败 ' + res.status)
      const body = (await res.json()) as { record?: ProviderCallRecord }
      state.callDetail = body.record ?? null
    } catch (err) {
      state.callsError = err instanceof Error ? err.message : String(err)
    }
  }

  function closeCall(): void {
    state.callDetail = null
  }

  /**
   * 一条调用记录的**只读 HTTP 地址**（用户 2026-12-03）。
   *
   * 给 Agent 用：它只要 GET 这个地址就能拿到完整记录（`{ ok, record }`）。
   * 这个接口本来就不需要令牌（与 `/api/history` 同级），所以链接可以直接贴给任何人。
   *
   * 地址用**绝对地址**：Agent 可能不在浏览器里跑，相对路径它解析不了。
   * 后台地址改过（cloudClientBaseUrl）时跟着它走，否则用当前页面的 origin。
   */
  function callLogUrl(jobId: string): string {
    const path = '/api/provider-calls/' + encodeURIComponent(jobId)
    const base = baseOf()
    if (base) return base + path
    const origin = typeof location !== 'undefined' ? location.origin : ''
    return origin + path
  }

  /** 整份日志的可读文本（复制给 Agent / 贴进 issue 用） */
  function callLogText(): string {
    const r = state.callDetail
    if (!r) return ''
    const lines: string[] = []
    lines.push('# 生成调用记录')
    lines.push('')
    lines.push('- 任务：' + (r.title || r.actionId))
    lines.push('- actionId：' + r.actionId)
    lines.push('- 平台：' + r.providerId)
    lines.push('- 画布 / 节点：' + r.canvasId + ' / ' + r.nodeId)
    lines.push('- 开始：' + r.startedAt + (r.finishedAt ? ' · 结束：' + r.finishedAt : ''))
    if (r.status) lines.push('- 状态：' + r.status)
    if (r.error) lines.push('- 错误：' + r.error)
    lines.push('')
    lines.push('## 下单参数')
    lines.push('```json')
    lines.push(safeJson(r.input))
    lines.push('```')
    for (const c of r.calls ?? []) {
      lines.push('')
      lines.push('## #' + c.seq + ' ' + c.method + ' ' + (c.status ?? '—'))
      if (c.durationMs !== undefined) lines.push('- 耗时：' + c.durationMs + ' ms')
      if (c.error) lines.push('- 错误：' + c.error)
      lines.push('')
      lines.push('URL：`' + c.url + '`')
      if (c.requestBody !== undefined) {
        lines.push('')
        lines.push('### 请求体' + (c.requestTruncated ? '（已截断）' : ''))
        lines.push('```json')
        lines.push(prettyTextOf(c.requestBody))
        lines.push('```')
      }
      if (c.responseBody !== undefined) {
        lines.push('')
        lines.push('### 响应体' + (c.responseTruncated ? '（已截断）' : ''))
        lines.push('```json')
        lines.push(prettyTextOf(c.responseBody))
        lines.push('```')
      }
      if (c.requestHeaders) {
        lines.push('')
        lines.push('### 请求头')
        lines.push('```json')
        lines.push(safeJson(c.requestHeaders))
        lines.push('```')
      }
    }
    return lines.join('\n')
  }

  function setView(view: 'platforms' | 'calls'): void {
    state.view = view
    if (view === 'calls') void refreshCalls()
  }

  return {
    state,
    refresh,
    refreshCalls,
    openCall,
    closeCall,
    callLogUrl,
    callLogText,
    setView,
    titleOf,
    originLabelOf,
    canDelete,
    isBuiltinRow,
    sortedRows,
    visibleRows,
    filterCounts,
    setFilter,
    openEdit,
    closeEdit,
    isAccountField,
    toggleAccountField,
    addAccount,
    removeAccount,
    setDefaultAccount,
    isExpanded,
    toggleExpanded,
    isEditingShared,
    toggleEditShared,
    isModelEnabled,
    toggleModel,
    saveEdit,
    toggleEnabled,
    remove: removeRow,
  }

  function removeRow(row: ProviderRow): Promise<string | null> {
    return remove(row)
  }
}
