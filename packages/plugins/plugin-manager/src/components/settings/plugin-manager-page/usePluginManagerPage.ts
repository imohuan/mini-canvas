/**
 * PluginManagerPage 的状态与动作。
 *
 * 页面只负责把这里返回的状态交给工具栏、页签正文和卡片网格；
 * 清单、NPM 市场、安装/更新/卸载仍按原来的顺序执行。
 */
import { computed, onMounted, ref } from 'vue'
import { useCanvasContextOrRender } from '@plume-canvas/canvas-render'
import type { FeedbackService } from '@plume-canvas/canvas-render'
import type { NotifyContract } from '@plume-canvas/plugin-sdk'
import { usePluginManager } from '../../../usePluginManager'
import {
  baseOfCatalogUrl,
  comparePluginVersions,
  resolveUpdateVersion,
  type PluginRow,
} from '../../../pluginManagerService'
import { pluginPackageName, pluginShortName, pluginTitleOf } from '../../../pluginTitles'
import { runConcurrentUpdates, withInstalledVersion } from '../../../updateBatch'
import type {
  PluginCardAction,
  PluginCardTone,
  PluginManagerCardView,
  PluginServerTone,
} from '../pluginCardTypes'

type Row = PluginRow
export type TabId = 'market' | 'installed' | 'updates' | 'local'

/**
 * 当前是否在画布会话内。
 *
 * doc / selection / view 这些服务由画布会话装卸（项目页没有）；本地清单插件声明了
 * 这些依赖时，项目页上会停在 PENDING —— 那是准确的运行时状态，但"缺少依赖"会误导
 * 用户以为包坏了（用户 2026-11-21 反馈）。在画布外统一说成"待进入画布"。
 */
function inCanvasSession(): boolean {
  try {
    // PlumeUI 是画布宿主 exposeToWindow 挂的全局（App.vue windowKey）；
    // 项目页没有会话 → 不存在。这是插件包内能拿到的最直接判据。
    return Boolean((globalThis as { PlumeUI?: unknown }).PlumeUI)
  } catch {
    return false
  }
}

export function usePluginManagerPage() {
  const svc = usePluginManager()
  const s = svc.state
  /** 统一确认框：卸载 / 含后台安装都走它，不用浏览器原生 confirm。 */
  const feedback = useCanvasContextOrRender().ctx.get<FeedbackService>('feedback')
  /** 全局 toast：装/卸/更新的结果提示（右下角 vue-sonner）。 */
  const notify = useCanvasContextOrRender().ctx.tryGet<NotifyContract>('notify')

  function onRefresh(): void {
    // 刷新 = 重拉清单 + 清市场缓存（否则用户以为刷新了市场列表其实没刷，2026-11-22 复核）
    clearMarketCache()
    void svc.refresh()
    void loadMarket(true, true)
  }

  /** 切换 / 修改 NPM 镜像后：市场列表与更新表按新镜像重新拉一次 */
  function onMirrorChanged(): void {
    clearMarketCache()
    void loadMarket(true, true)
  }

  /** 带后台的插件必须先确认：后台代码以服务端权限运行。 */
  async function onInstall(row: Row): Promise<void> {
    const hasServer = row.entry.server !== undefined
    if (hasServer) {
      const ok = await feedback?.confirm({
        title: '安装「' + (row.entry.title || row.entry.id) + '」',
        description:
          '这个插件包含后台部分。后台插件会以服务端权限在本机运行（可读写文件、发起网络请求）。\n\n' +
          '只在你信任这个插件来源时才继续。',
        confirmText: '安装',
        cancelText: '取消',
      })
      if (!ok) return
    }
    void svc.install(row.entry.id, { serverConfirm: hasServer })
  }

  async function onReinstall(row: Row): Promise<void> {
    const hasServer = row.entry.server !== undefined
    if (hasServer) {
      const ok = await feedback?.confirm({
        title: '重装「' + (row.entry.title || row.entry.id) + '」',
        description:
          '这个插件包含后台部分。重装会把后台代码重新写入本机并以服务端权限运行。',
        confirmText: '重装',
        cancelText: '取消',
      })
      if (!ok) return
    }
    void svc.reinstall(row.entry.id, { serverConfirm: hasServer })
  }

  const installedCount = computed(() => s.rows.filter((row) => row.installed).length)
  const builtinRows = computed(() => s.rows.filter((row) => row.entry.builtin === true))
  const installableRows = computed(() => s.rows.filter((row) => row.entry.builtin !== true))

/** 每个包的最新版本（来自 /api/updates 报告，pkg → latest）。builtin 卡的「已更新」标示也用它。 */
const npmUpdates = ref<Record<string, string>>({})
/** 更新报告里的最新版元数据（标题 / 描述 / 更新说明），与 npmUpdates 同步维护。 */
type UpdateMeta = { title?: string; description?: string; changelog?: string }
const updateMeta = ref<Record<string, UpdateMeta>>({})
/** 本会话里刚更新成功的自带插件（pkg → 版本）：更新完成后徽章显示「已更新」。
 *  刷新页面后消失（报告里它也不再是"有更新"，回落「自带」即可，不持久化）。 */
const justUpdatedVersion = ref(new Map<string, string>())
const justUpdated = computed(() => new Set(justUpdatedVersion.value.keys()))

  function badgeOf(row: Row): { text: string; tone: PluginCardTone } {
    if (row.entry.builtin === true) {
      const pkg = pluginPackageName(row.entry)
      if (justUpdated.value.has(pkg)) return { text: '已更新', tone: 'on' }
      if (builtinUpdateOf(row)) return { text: '可更新', tone: 'warn' }
      return { text: '自带', tone: 'builtin' }
    }
    if (!row.installed) return { text: '未安装', tone: 'off' }
    if (row.state === 'pending') return { text: '待依赖', tone: 'warn' }
    if (row.state === 'failed') return { text: '装载失败', tone: 'err' }
    return { text: '已安装', tone: 'on' }
  }

  function serverBadgeOf(row: Row): { text: string; tone: PluginServerTone } {
    if (row.serverInstalled) {
      return row.serverLoaded
        ? { text: '后台已生效', tone: 'on' }
        : { text: '后台已装', tone: 'on' }
    }
    if (row.serverError) return { text: '后台失败', tone: 'err' }
    return { text: '后台未装', tone: 'off' }
  }

  function versionMetaOf(row: Row): string {
    const parts = [row.entry.version ? 'v' + row.entry.version : row.entry.id]
    if (row.hasServer) parts.push('含后台')
    return parts.join(' · ')
  }

  /** 自带卡片的版本行：当前版本 → 最新版本（有更新才带箭头；用户口径 2026-11-23） */
  function builtinVersionMetaOf(row: Row): string {
    const current = row.entry.version ? 'v' + row.entry.version : row.entry.id
    const update = builtinUpdateOf(row)
    const parts = [update ? current + ' → v' + update : current]
    if (row.hasServer) parts.push('含后台')
    return parts.join(' · ')
  }

  function cardStatusOf(row: Row): string {
    if (row.busy) return row.installed ? '处理中' : '安装中'
    return badgeOf(row).text
  }

  /** 自带插件是否有可用更新（pkg 名对应 npm 包名） */
  function builtinUpdateOf(row: Row): string | undefined {
    if (row.entry.builtin !== true) return undefined
    // 报告键是**真实 npm 包名**（清单 entry.pkg = package.json 的 name）；
    // entry.name 是画布里的插件名（如 agent），老后台可能仍按目录名发报告，两边都对一遍。
    const pkg = pluginPackageName(row.entry)
    const latest =
      npmUpdates.value[pkg] ?? npmUpdates.value['@plume-canvas/' + row.entry.id] ?? npmUpdates.value[row.entry.name]
    if (!latest) return undefined
    // 报告是 30 分钟快照，可能落后于真实状态（用户实测 2026-11-23）。
    // 这里用「当前实际在跑的版本」(row.entry.version) 判断，不读 npmInstalled —— 后者可能来自
    // 30 分钟的市场缓存，缓存里的旧版本会把「可更新」判掉（用户实测踩过）。
    if (row.entry.version && comparePluginVersions(latest, row.entry.version) <= 0) return undefined
    return latest
  }

  /**
   * 本地清单卡片。
   * 未安装时整卡可点安装；已安装后整卡不响应点击，避免误触重装。
   */
  const localCards = computed<PluginManagerCardView[]>(() =>
    installableRows.value.map((row) => {
      const badge = badgeOf(row)
      const actions: PluginCardAction[] = []
      if (!row.installed) {
        actions.push({
          key: 'install:' + row.entry.id,
          label: '安装',
          variant: 'default',
          disabled: row.busy,
        })
      } else {
        actions.push({
          key: 'uninstall:' + row.entry.id,
          label: '卸载',
          variant: 'destructive',
          disabled: row.busy,
        })
      }

      return {
        id: row.entry.id,
        title: row.entry.title || row.entry.id,
        description: row.entry.description || '这个插件没有写说明。',
        meta: versionMetaOf(row),
        status: cardStatusOf(row),
        tone: row.busy ? 'warn' : badge.tone,
        busy: row.busy,
        server: row.hasServer ? serverBadgeOf(row) : undefined,
        error: row.error || row.serverError,
        warning: row.missingDeps?.length
          ? inCanvasSession()
            ? '缺少依赖：' + row.missingDeps.join('、')
            : '画布服务依赖（' + row.missingDeps.join('、') + '）：进入画布后自动激活'
          : undefined,
        actions,
      }
    }),
  )

  /** 自带卡片：只读，不提供装卸按钮。 */
  const builtinCards = computed<PluginManagerCardView[]>(() =>
    builtinRows.value.map((row) => {
      const update = builtinUpdateOf(row)
      const pkgForRow = pluginPackageName(row.entry)
      return {
        id: row.entry.id,
        title: row.entry.title || row.entry.id,
        description: row.entry.description || '随应用启动的插件。',
        versionDiff: update && row.entry.version
          ? { from: 'v' + row.entry.version, to: 'v' + update }
          : undefined,
        updateNotes: update ? updateNotesOf(pkgForRow, update) : undefined,
        meta: builtinVersionMetaOf(row),
        status: cardStatusOf(row),
        tone: row.busy ? 'warn' : badgeOf(row).tone,
        busy: row.busy,
        builtin: true,
        server: row.hasServer ? serverBadgeOf(row) : undefined,
        error: row.serverError,
        // 有更新时给一个「更新」动作（走 /api/npm-plugins/update，与 NPM 卡同款）。
        // 卸载按钮始终不给（自带件不能卸）；点卡片即进详情，不放详情按钮。
        actions: update
          ? [
              {
                // key 用**真实 npm 包名**（package.json 的 name）—— /api/npm-plugins/update 按它查来源记录;
                // 目录名不等于包名，拼 @plume-canvas/ 只适用于本仓库自带件（第三方会 404「无来源记录」）。
                key: 'npm-update:' + pkgForRow,
                label: '更新',
                variant: 'default',
                disabled: row.busy,
              },
            ]
          : [],
        footerNote: justUpdated.value.has(pkgForRow)
          ? '已更新到 v' + (justUpdatedVersion.value.get(pkgForRow) ?? '')
          : undefined,
      }
    }),
  )

  // ============================================================================
  // NPM 市场
  // ============================================================================
  const npmQuery = ref('')
  const npmSearching = ref(false)
  const npmError = ref('')
  const npmInstalled = ref<Awaited<ReturnType<typeof svc.listNpmInstalled>>>([])
  /** 并发更新的 busy 集合：每个包各自显示自己的加载态(用户实测:同时更新两个只显示后点的) */
  /** pkg → 正在进行的动作 key（npm-install:/npm-update:/npm-uninstall: + pkg）：卡片据此把对应按钮变加载态 */
  const npmBusyPkgs = ref(new Map<string, string>())
  /** 「一键更新」正在进行：按钮进入加载态，避免重复点击。 */
  const updatingAll = ref(false)
  /** 报告里标记 builtin 的包（有更新的那些） */
  const reportBuiltinPkgs = ref(new Set<string>())
  /** 自带插件集合（builtin 清单 + 报告标记）：即使从 NPM 装的也不给卸载按钮（用户口径 2026-11-23） */
  const builtinNpmPkgs = computed(() => {
    const set = new Set(reportBuiltinPkgs.value)
    for (const row of s.rows) {
      if (row.entry.builtin === true) set.add(pluginPackageName(row.entry))
    }
    return set
  })
  function logError(pkg: string, err: unknown): void {
    // 失败走全局 notify 弹窗即可（用户口径 2026-11-24：不要页内错误块/面板）
    const message = err instanceof Error ? err.message : String(err)
    notify?.error('「' + titleOfPkg(pkg) + '」' + message)
  }
  /** 「日志」视图开关（用户口径 2026-11-24）：打开后主区切换为插件加载日志 */
  const showLogView = ref(false)
  /** 插件加载日志（用户口径 2026-11-24）：后台加载失败（/api/plugin-load-log）
   *  + 前端清单行加载失败（rows.error），合并展示 */
  const loadLog = ref<Array<{ pkg: string; message: string; version: string; at: string }>>([])
  async function refreshLoadLog(): Promise<void> {
    const entries: Array<{ pkg: string; message: string; version: string; at: string }> = []
    // ① 后台半加载失败（服务端启动/热装时记录）
    try {
      const origin = baseOfCatalogUrl(svc.state.catalogUrl)
      const res = await fetch(origin + '/api/plugin-load-log', { headers: { accept: 'application/json' } })
      const json = (await res.json()) as { ok?: boolean; entries?: Array<{ at: string; file: string; message: string }> }
      for (const e of json.entries ?? []) {
        entries.push({
          pkg: e.file,
          message: e.message,
          version: '',
          at: e.at ? new Date(e.at).toLocaleTimeString('zh-CN', { hour12: false }) : '',
        })
      }
    } catch { /* 后台不可达：只显示前端半的失败 */ }
    // ② 前端半加载失败（清单行 error，如「加载脚本失败」）
    for (const row of s.rows) {
      if (row.error) {
        entries.push({
          pkg: row.entry.title || row.entry.id,
          message: row.error,
          version: row.entry.version || '',
          at: '',
        })
      }
    }
    loadLog.value = entries
  }
  function setShowLogView(v: boolean): void {
    showLogView.value = v
    if (v) void refreshLoadLog()
  }
  /** 页签 = 市场 / 已装 / 本机（本地 dev 件）/ 各第三方源（用户口径 2026-11-24：全部同级） */
  interface PluginTab { id: string; label: string; sourceId: string; section: TabId }
  const pluginTabs = computed<PluginTab[]>(() => {
    const enabled = s.sources.filter((s) => s.enabled)
    const out: PluginTab[] = [
      { id: 'local:market', label: '市场', sourceId: 'local', section: 'market' },
      { id: 'local:installed', label: '已装', sourceId: 'local', section: 'installed' },
      { id: 'local:updates', label: '可更新', sourceId: 'local', section: 'updates' },
      { id: 'local:local', label: '本机', sourceId: 'local', section: 'local' },
    ]
    // 第三方源：每个源一个页签，展示该源的市场列表
    for (const src of enabled) {
      if (src.id === 'local') continue
      out.push({ id: src.id + ':market', label: src.name, sourceId: src.id, section: 'market' })
    }
    return out
  })
  /** 当前选中的复合页签（默认第一个） */
  const activeTabId = ref(pluginTabs.value[0]?.id ?? '')
  function selectTab(id: string): void {
    const tab = pluginTabs.value.find((t) => t.id === id)
    if (!tab) return
    activeTabId.value = id
    if (tab.sourceId !== s.activeSourceId) {
      svc.setActiveSource(tab.sourceId)
      clearMarketCache()
      void svc.refresh()
      void loadMarket(true)
    }
  }
  /** 当前页签对应的段（渲染面板用） */
  const activeSection = computed<TabId>(() => {
    const tab = pluginTabs.value.find((t) => t.id === activeTabId.value)
    return (tab?.section ?? 'market') as TabId
  })
  function tabCount(id: string): number {
    const tab = pluginTabs.value.find((t) => t.id === id)
    if (!tab) return 0
    if (tab.sourceId !== s.activeSourceId) return -1
    if (tab.section === 'market') return marketCards.value.length
    if (tab.section === 'installed') return visibleInstalledCards.value.length
    if (tab.section === 'updates') return visibleUpdatableCards.value.length
    return visibleLocalCards.value.length
  }

  const marketList = ref<Awaited<ReturnType<typeof svc.searchNpmPlugins>>>([])
  /** 卡片区的即时筛选，不改服务端搜索词。 */
  const cardFilter = ref('')

  const filteredMarket = computed(() => {
    const q = cardFilter.value.trim().toLowerCase()
    if (!q) return marketList.value
    return marketList.value.filter(
      (item) =>
        item.pkg.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q),
    )
  })

  const npmVersionOf = (pkg: string): string | undefined =>
    npmInstalled.value.find((entry) => entry.pkg === pkg)?.version

  const marketCards = computed<PluginManagerCardView[]>(() =>
    filteredMarket.value.map((item) => {
      // 本地脚本被删（清单行报「加载脚本失败」）时按未安装处理 → 出现安装按钮（用户口径 2026-11-23）
      const recordVersion = npmVersionOf(item.pkg)
      const id = item.pkg.replace(/^@[^/]+\//, '')
      const brokenRow = s.rows.find((row) => row.entry.id === id && /脚本失败|加载失败/.test(row.error || ''))
      const installedVersion = brokenRow ? undefined : recordVersion
      const busyAction = npmBusyPkgs.value.get(item.pkg)
      const busy = busyAction !== undefined
      const update = resolveUpdateVersion(installedVersion, [
        item.version,
        npmUpdates.value[item.pkg],
      ])
      const actions: PluginCardAction[] = []
      if (!installedVersion) {
        actions.push({
          key: 'npm-install:' + item.pkg,
          label: '安装',
          variant: 'default',
          disabled: busy,
        })
      } else if (update && installedVersion !== update) {
        // 只有检测到新版本才出现「更新」；更新按钮同时承担版本号提示（用户 2026-11-21）
        actions.push({
          key: 'npm-update:' + item.pkg,
          label: '更新',
          variant: 'default',
          disabled: busy,
        })
        // 自带插件不给卸载按钮（卸了也会被 bootstrap 重装，且用户口径明确禁止）
        if (!builtinNpmPkgs.value.has(item.pkg)) {
          actions.push({
            key: 'npm-uninstall:' + item.pkg,
            label: '卸载',
            variant: 'destructive',
            disabled: busy,
          })
        }
      } else if (!builtinNpmPkgs.value.has(item.pkg)) {
        actions.push({
          key: 'npm-uninstall:' + item.pkg,
          label: '卸载',
          variant: 'destructive',
          disabled: busy,
        })
      }

      // 版本行：显示当前安装的版本；有更新时递进显示 当前 → 最新（用户口径 2026-11-23）。
      // 未安装时显示市场最新版。
      const meta = [installedVersion
        ? (update && installedVersion !== update ? 'v' + installedVersion + ' → v' + update : 'v' + installedVersion)
        : 'v' + item.version]
      if (item.hasServer) meta.push('含后台')

      return {
        id: item.pkg,
        title: item.title,
        description: item.description || '这个插件没有写说明。',
        versionDiff: installedVersion && update && installedVersion !== update
          ? { from: 'v' + installedVersion, to: 'v' + update }
          : undefined,
        updateNotes: installedVersion && update ? updateNotesOf(item.pkg, update) : undefined,
        meta: meta.join(' · '),
        status: busy ? '处理中' : installedVersion ? '已安装' : '未安装',
        busyAction: busy ? busyAction : undefined,
        tone: busy ? 'warn' : installedVersion ? 'on' : 'off',
        busy,
        actions,
        footerNote: undefined,
      }
    }),
  )

  const installedNpmCards = computed<PluginManagerCardView[]>(() =>
    npmInstalled.value.map((entry) => {
      const hit = marketList.value.find((item) => item.pkg === entry.pkg)
      const busyAction = npmBusyPkgs.value.get(entry.pkg)
      const busy = busyAction !== undefined
      const update = resolveUpdateVersion(entry.version, [
        hit?.version,
        npmUpdates.value[entry.pkg],
      ])
      const actions: PluginCardAction[] = []
      // 自带插件不给卸载按钮（用户口径 2026-11-23）
      if (!builtinNpmPkgs.value.has(entry.pkg)) {
        actions.push({
          key: 'npm-uninstall:' + entry.pkg,
          label: '卸载',
          variant: 'destructive',
          disabled: busy,
        })
      }
      if (update) {
        actions.unshift({
          key: 'npm-update:' + entry.pkg,
          label: '更新',
          variant: 'default',
          disabled: busy,
        })
      }
      return {
        id: entry.pkg,
        // 标题也从插件自己的 package.json 来（清单行 / 市场条目的 title），不显示 npm 包名
        title: titleOfPkg(entry.pkg),
        busyAction: busy ? busyAction : undefined,
        // 描述用插件自己的 plume.description（已装记录 / 市场 / 清单行），不显示 npm 包名
        description: descriptionOfPkg(entry.pkg),
        versionDiff: update && entry.version !== update
          ? { from: 'v' + entry.version, to: 'v' + update }
          : undefined,
        updateNotes: update ? updateNotesOf(entry.pkg, update) : undefined,
        meta: 'v' + entry.version,
        status: busy ? '处理中' : '已安装',
        tone: busy ? 'warn' : 'on',
        busy,
        actions,
        footerNote: undefined,
      }
    }),
  )

  /** 卡片筛选：标题、说明、版本/包名、状态都能命中。 */
  function filterCards(cards: PluginManagerCardView[]): PluginManagerCardView[] {
    const q = cardFilter.value.trim().toLowerCase()
    if (!q) return cards
    return cards.filter((card) =>
      [card.title, card.description, card.meta, card.status]
        .filter((value): value is string => Boolean(value))
        .some((value) => value.toLowerCase().includes(q)),
    )
  }

  /**
   * 包名 → 给用户看的中文名。
   *
   * 用户口径（2026-12-03）：更新成功/失败的提示里不能出现
   * `@plume-canvas/plugin-node-image` 这种 npm 包名。
   * 名字只从插件自己的 package.json 取：清单行 / 市场条目的 title
   * （后台读的就是 `plume.title`）；都没有才退回短包名，不猜中文。
   */
  function titleOfPkg(pkg: string): string {
    const short = pluginShortName(pkg)
    const row = s.rows.find(
      (r) =>
        pluginShortName(r.entry.id) === short ||
        pluginShortName(r.entry.name) === short ||
        (typeof r.entry.pkg === 'string' && pluginShortName(r.entry.pkg) === short),
    )
    const market = marketList.value.find((item) => item.pkg === pkg)
    // 已装记录里存着安装时从 package.json 读到的 title，是这条链路最可靠的一份
    const installed = npmInstalled.value.find((entry) => entry.pkg === pkg)
    const meta = updateMeta.value[pkg]
    return pluginTitleOf(
      pkg,
      row?.entry,
      market,
      installed,
      meta?.title ? { pkg, title: meta.title } : undefined,
    )
  }

  /**
   * 插件说明：只用插件自己的 `plume.description`（市场最新版 / 更新报告 / 已装记录 / 清单行），
   * 绝不回落到 npm 包名。四处都没有时给一句中性占位。
   */
  function descriptionOfPkg(pkg: string): string {
    const short = pluginShortName(pkg)
    const row = s.rows.find(
      (r) =>
        pluginShortName(r.entry.id) === short ||
        pluginShortName(r.entry.name) === short ||
        (typeof r.entry.pkg === 'string' && pluginShortName(r.entry.pkg) === short),
    )
    const installed = npmInstalled.value.find((entry) => entry.pkg === pkg)
    const market = marketList.value.find((item) => item.pkg === pkg)
    const meta = updateMeta.value[pkg]
    const description = [
      market?.description,
      meta?.description,
      installed?.description,
      row?.entry.description,
    ]
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .find(Boolean)
    return description || '这个插件没有写说明。'
  }

  /**
   * 目标版本的更新说明：优先更新报告里最新版的 `plume.changelog`，
   * 报告还没刷新时回落到市场条目（版本一致才用，避免张冠李戴）。
   */
  function updateNotesOf(pkg: string, targetVersion?: string): string | undefined {
    const target = targetVersion?.replace(/^v/, '')
    const meta = updateMeta.value[pkg]
    const reportLatest = npmUpdates.value[pkg]
    if (meta?.changelog && (!target || !reportLatest || reportLatest === target)) return meta.changelog
    const item = marketList.value.find((entry) => entry.pkg === pkg)
    if (item?.changelog && item.version === target) return item.changelog
    return undefined
  }

  /**
   * 单个包更新成功后**立刻**写回本地列表：把已装版本改成新版，
   * 这样「可更新」页的这张卡片会立即消失，不必等其它并发任务或整页刷新。
   */
  function markNpmUpdated(pkg: string, version: string): void {
    npmInstalled.value = withInstalledVersion(npmInstalled.value, pkg, version)
    justUpdatedVersion.value.set(pkg, version)
    // 本地已知最新：摘掉更新报告项，避免「已更新」徽章旁边还挂着旧更新按钮
    delete npmUpdates.value[pkg]
    delete updateMeta.value[pkg]
  }

  // 已装 tab = NPM 已装 + 本地清单 + 自带（非 NPM 形态的内置件），统一一个列表（用户口径 2026-11-23）
  // 三个页签（用户口径 2026-11-24）：市场 = NPM 可装；已装 = 从 NPM 装的；
  // 本地 = 服务端/本地 dev 检测到但**不在 NPM 安装记录里**的插件（dev 调试件等）。
  // 归一化身份：NPM 记录 id 带.scope/，清单行 id 带 plume-canvas__ 目录前缀，本地行不带。
  const norm = (id: string): string =>
    id.replace(/^@[^/]+\//, '').replace(/^plume-canvas__/, '')
  const visibleInstalledCards = computed(() => filterCards(installedNpmCards.value))
  /** 「可更新」页：只列已装且检测到新版本的插件。 */
  const updatableCards = computed(() => installedNpmCards.value.filter((card) => card.versionDiff))
  const visibleUpdatableCards = computed(() => filterCards(updatableCards.value))
  const visibleLocalCards = computed(() => {
    const npmIds = new Set(installedNpmCards.value.map((c) => norm(c.id)))
    const seen = new Set<string>()
    const extras = [...localCards.value, ...builtinCards.value].filter((c) => {
      const key = norm(c.id)
      if (npmIds.has(key) || seen.has(key)) return false
      seen.add(key)
      return true
    })
    return filterCards(extras)
  })

  // ==========================================================================
  // 市场缓存（用户口径 2026-11-22）：进 tab 用缓存（30 分钟过期），只有真正
  // 点「搜索」才走真实请求。localStorage 不可用时静默降级为不缓存。
  // ==========================================================================
  const MARKET_CACHE_KEY = 'plugin-manager:market-cache'
  const MARKET_CACHE_TTL_MS = 30 * 60 * 1000

  function cacheStorage(): Storage | undefined {
    try {
      return typeof localStorage === 'undefined' ? undefined : localStorage
    } catch {
      return undefined
    }
  }

  interface MarketCache {
    marketList: Awaited<ReturnType<typeof svc.browseNpmPlugins>>
    savedAt: number
  }

  function readMarketCache(): MarketCache | undefined {
    const storage = cacheStorage()
    if (!storage) return undefined
    try {
      const raw = storage.getItem(MARKET_CACHE_KEY)
      if (!raw) return undefined
      const parsed = JSON.parse(raw) as MarketCache
      if (!Array.isArray(parsed.marketList)) return undefined
      if (typeof parsed.savedAt !== 'number') return undefined
      if (Date.now() - parsed.savedAt > MARKET_CACHE_TTL_MS) return undefined
      return parsed
    } catch {
      return undefined
    }
  }

  function writeMarketCache(data: Omit<MarketCache, 'savedAt'>): void {
    const storage = cacheStorage()
    if (!storage) return
    try {
      storage.setItem(MARKET_CACHE_KEY, JSON.stringify({ ...data, savedAt: Date.now() }))
    } catch {
      /* 配额满/隐私模式：缓存失败不影响主流程 */
    }
  }

  function clearMarketCache(): void {
    try {
      cacheStorage()?.removeItem(MARKET_CACHE_KEY)
    } catch {
      /* 忽略 */
    }
  }

  async function fetchMarket(forceUpdateCheck = false): Promise<void> {
    npmSearching.value = true
    npmError.value = ''
    // 看门狗：market 接口在真实网络里可能长时间不返回（用户 2026-12-02 实测：
    // 页面一直 0 条、也没有任何报错）。超时就当成失败并把原因写出来，别再静默空着。
    const watchdog = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('市场列表请求超时（30 秒没有响应）')), 30_000)
    })
    try {
      /**
       * 市场列表拉不到（服务端 /api/npm-plugins/browse 出错）时，要显示"源加载失败"，
       * 不能只留"没有匹配的插件"——用户会以为插件被下架了（2026-12-02 实测：
       * 市场计数 0，但 /api/npm-plugins/browse 本身是 200 且返回 32 个包）。
       */
      try {
        marketList.value = await Promise.race([svc.browseNpmPlugins(), watchdog])
      } catch (err) {
        marketList.value = []
        throw new Error('市场列表拉取失败：' + (err instanceof Error ? err.message : String(err)))
      }
      npmInstalled.value = await svc.listNpmInstalled()
      // 更新表与自带名单统一走 refreshUpdateState：优先服务端报告（启动/定时已算好），没有再全量比对
      await refreshUpdateState(forceUpdateCheck)
      writeMarketCache({
        marketList: marketList.value,
      })
    } catch (err) {
      npmError.value = err instanceof Error ? err.message : String(err)
      logError('插件源「' + (s.sources.find((x) => x.id === s.activeSourceId)?.name || s.activeSourceId) + '」加载', err)
    } finally {
      npmSearching.value = false
    }
  }

  /** 进 tab / 刷新按钮走这里：有新鲜缓存直接用，过期才发请求。force = 无视缓存。 */
  async function loadMarket(force = false, forceUpdateCheck = false): Promise<void> {
    // 已装清单与更新表**永远实时取**：它们是本地/服务端缓存接口，很便宜；
    // 而装/卸/更新之后旧缓存会让「可更新」判断和加载态全部失真（用户实测 2026-11-23）。
    const liveRefresh = async (): Promise<void> => {
      try {
        npmInstalled.value = await svc.listNpmInstalled()
        await refreshUpdateState(forceUpdateCheck)
      } catch (err) {
        // 失败保留旧值；但要让用户知道（notify + 日志，用户口径 2026-11-24）
        logError('插件源「' + (s.sources.find((x) => x.id === s.activeSourceId)?.name || s.activeSourceId) + '」数据刷新', err)
      }
    }
    if (!force) {
      const cached = readMarketCache()
      if (cached) {
        marketList.value = cached.marketList
        await liveRefresh()
        return
      }
    }
    await fetchMarket(forceUpdateCheck)
  }

  async function onNpmSearch(): Promise<void> {
    const q = npmQuery.value.trim()
    if (!q) {
      await loadMarket(true, true)
      return
    }
    npmSearching.value = true
    npmError.value = ''
    try {
      marketList.value = await svc.searchNpmPlugins(q)
      npmInstalled.value = await svc.listNpmInstalled()
      // 搜索结果可能是另一次请求（或另一个源）来的：更新表与自带名单要跟着重取，
      // 否则「可更新」用的是上一批包的版本，列表会出现假的更新按钮。
      await refreshUpdateState(true)
      // 搜索结果也进缓存：下次进 tab 直接用（30 分钟内足够新鲜；更新表沿用当前值）
      writeMarketCache({
        marketList: marketList.value,
      })
    } catch (err) {
      npmError.value = err instanceof Error ? err.message : String(err)
    } finally {
      npmSearching.value = false
    }
  }

  /**
   * 更新表与自带名单（都会随时间变化）：装 / 卸 / 更新 / 换源后统一重取。
   *
   * 抽成一个函数是因为以前每处各写一遍，搜索结果、缓存路径都漏了其中一步，
   * 表现为「刚更新完还挂着更新按钮」「自带件出现卸载按钮」。
   */
  async function refreshUpdateState(forceLive = false): Promise<void> {
    try {
      // 用户主动搜索/刷新时必须实时比对，不能继续用服务端 30 分钟前的快照。
      const report = forceLive ? null : await svc.fetchUpdateReport()
      if (report) {
        const versions: Record<string, string> = {}
        const meta: Record<string, UpdateMeta> = {}
        for (const [pkg, info] of Object.entries(report)) {
          versions[pkg] = info.latest
          meta[pkg] = {
            ...(info.title ? { title: info.title } : {}),
            ...(info.description ? { description: info.description } : {}),
            ...(info.changelog ? { changelog: info.changelog } : {}),
          }
        }
        npmUpdates.value = versions
        updateMeta.value = meta
      } else {
        const live = await svc.checkNpmUpdates()
        npmUpdates.value = live
        // 回退路径只有版本号：描述 / 更新说明从市场条目里按版本补齐
        const meta: Record<string, UpdateMeta> = {}
        for (const [pkg, latest] of Object.entries(live)) {
          const item = marketList.value.find((entry) => entry.pkg === pkg)
          meta[pkg] = {
            ...(item?.title ? { title: item.title } : {}),
            ...(item?.description ? { description: item.description } : {}),
            ...(item?.version === latest && item.changelog ? { changelog: item.changelog } : {}),
          }
        }
        updateMeta.value = meta
      }
      void svc.fetchBuiltinPkgs().then((set) => { reportBuiltinPkgs.value = set })
    } catch {
      /* 失败保留旧值：界面仍可用，刷新按钮可重试 */
    }
  }

  async function onNpmInstall(pkg: string, hasServer: boolean): Promise<void> {
    if (hasServer) {
      const ok = await feedback?.confirm({
        title: '从 NPM 安装「' + titleOfPkg(pkg) + '」',
        description:
          '这个包包含后台部分。后台插件会以服务端权限在本机运行（可读写文件、发起网络请求）。\n\n' +
          '只在你信任这个包来源时才继续。',
        confirmText: '安装',
        cancelText: '取消',
      })
      if (!ok) return
    }
    npmBusyPkgs.value.set(pkg, 'npm-install:' + pkg)
    npmError.value = ''
    try {
      // 走到这里用户已经点过安装：含后台的包已在上面确认过服务端权限；
      // 服务端安装接口只接受显式 confirm:true，这里作为安装确认传入。
      await svc.installFromNpm(pkg, { serverConfirm: true })
      npmInstalled.value = await svc.listNpmInstalled()
      // 装完清缓存：下次进 tab 拉到的是装完的最新列表
      clearMarketCache()
      await loadMarket(true)
    } catch (err) {
      npmError.value = err instanceof Error ? err.message : String(err)
      logError(pkg, err)

    } finally {
      npmBusyPkgs.value.delete(pkg)
    }
  }

  /**
   * 更新单个包并**立刻**把结果写回本地列表（不在这里做整页刷新）。
   * 更新完成的那一刻，这张卡片就会从「可更新」列表消失，不必等其它并发任务。
   */
  async function performNpmUpdate(
    pkg: string,
    fallbackVersion?: string,
  ): Promise<{ updated: boolean; to?: string }> {
    npmBusyPkgs.value.set(pkg, 'npm-update:' + pkg)
    npmError.value = ''
    try {
      const r = await svc.updateFromNpm(pkg)
      if (r.updated) {
        markNpmUpdated(pkg, r.to ?? fallbackVersion ?? '')
        clearMarketCache()
      }
      return r
    } finally {
      npmBusyPkgs.value.delete(pkg)
    }
  }

  async function onNpmUpdate(pkg: string): Promise<void> {
    let r: { updated: boolean; to?: string }
    try {
      r = await performNpmUpdate(pkg, npmUpdates.value[pkg])
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      npmError.value = msg
      notify?.error('更新「' + titleOfPkg(pkg) + '」失败：' + msg)
      logError(pkg, err)
      return
    }
    if (r.updated) {
      // 提示里用中文名（用户 2026-12-03：不能再显示 @plume-canvas/xxx 这种包名）。
      notify?.success('「' + titleOfPkg(pkg) + '」已更新到 v' + (r.to ?? ''))
    } else {
      notify?.info('「' + titleOfPkg(pkg) + '」已是最新版本')
    }
    // 列表已经即时更新；这里再把市场/更新报告刷新一次，保持后台数据同步
    clearMarketCache()
    await loadMarket(true)
  }

  /**
   * 一键更新「可更新」页里的全部插件：**并发**更新所有目标，
   * 每个包完成时立刻从列表移除（见 performNpmUpdate），全部结束再统一刷新一次数据源。
   */
  async function onUpdateAll(): Promise<void> {
    if (updatingAll.value) return
    const targets = visibleUpdatableCards.value.filter((card) => card.versionDiff)
    if (!targets.length) return
    updatingAll.value = true
    npmError.value = ''
    try {
      const { updated, failed } = await runConcurrentUpdates(
        targets,
        async (card) => {
          const pkg = card.id
          if (npmBusyPkgs.value.has(pkg)) return false
          const r = await performNpmUpdate(pkg, card.versionDiff?.to.replace(/^v/, ''))
          return r.updated
        },
        (card, err) => {
          npmError.value = err instanceof Error ? err.message : String(err)
          logError(card.id, err)
        },
      )
      clearMarketCache()
      await loadMarket(true)
      if (updated) notify?.success('已更新 ' + updated + ' 个插件')
      if (failed) notify?.error(failed + ' 个插件更新失败')
    } finally {
      updatingAll.value = false
    }
  }

  async function onNpmUninstall(pkg: string): Promise<void> {
    const ok = await feedback?.confirm({
      title: '从 NPM 卸载「' + titleOfPkg(pkg) + '」',
      description: '卸载后，后台那一半要重启服务才会消失。',
      confirmText: '卸载',
      cancelText: '取消',
      tone: 'destructive',
    })
    if (!ok) return
    npmBusyPkgs.value.set(pkg, 'npm-uninstall:' + pkg)
    npmError.value = ''
    try {
      await svc.uninstallFromNpm(pkg)
      npmInstalled.value = await svc.listNpmInstalled()
      clearMarketCache()
      await loadMarket(true)
      notify?.success('已卸载「' + titleOfPkg(pkg) + '」')
    } catch (err) {
      npmError.value = err instanceof Error ? err.message : String(err)
      logError(pkg, err)
    } finally {
      npmBusyPkgs.value.delete(pkg)
    }
  }

  function findLocalRow(id: string): Row | undefined {
    return s.rows.find((row) => row.entry.id === id)
  }

  /** 卡片按钮和整卡点击统一从这里分发。 */
  async function onCardAction(key: string): Promise<void> {
    const sep = key.indexOf(':')
    if (sep < 0) return
    const kind = key.slice(0, sep)
    const value = key.slice(sep + 1)

    if (kind === 'install') {
      const row = findLocalRow(value)
      if (row) await onInstall(row)
      return
    }
    if (kind === 'reinstall') {
      const row = findLocalRow(value)
      if (row) await onReinstall(row)
      return
    }
    if (kind === 'uninstall') {
      const row = findLocalRow(value)
      const ok = await feedback?.confirm({
        title: '卸载「' + (row?.entry.title || value) + '」',
        description: '卸载后，它的界面与后台部分会一起停用。',
        confirmText: '卸载',
        cancelText: '取消',
        tone: 'destructive',
      })
      if (ok) await svc.uninstall(value)
      return
    }
    if (kind === 'npm-install') {
      const item = marketList.value.find((entry) => entry.pkg === value)
      if (item) await onNpmInstall(item.pkg, item.hasServer)
      return
    }
    if (kind === 'npm-update') {
      void onNpmUpdate(value)
      return
    }
    if (kind === 'npm-uninstall') {
      void onNpmUninstall(value)
      return
    }
    if (kind === 'detail') {
      void svc.openDetail(value)
      return
    }
  }

  onMounted(() => {
    if (!s.ready && !s.loading) void svc.refresh()
    void svc.fetchBuiltinPkgs().then((set) => { reportBuiltinPkgs.value = set })
    void loadMarket()
  })

  return {
    svc,
    s,
    onRefresh,
    onMirrorChanged,
    installedCount,
    pluginTabs,
    activeTabId,
    selectTab,
    activeSection,
    tabCount,
    cardFilter,
    showLogView,
    loadLog,
    setShowLogView,
    onNpmSearch,
    npmQuery,
    npmSearching,
    npmError,
    marketCards,
    visibleInstalledCards,
    visibleUpdatableCards,
    updatingAll,
    onUpdateAll,
    visibleLocalCards,
    onCardAction,
    openDetail: svc.openDetail,
    closeDetail: svc.closeDetail,
  }
}
