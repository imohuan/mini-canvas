/**
 * updateNotifier —— 应用级更新通知（用户口径 2026-11-23）。
 *
 * 流程：后台启动即检查（异步，不阻塞页面）。前端轮询 /api/updates：
 * - pending（报告还没算完）→ 每 5 秒继续拉，等报告就绪；
 * - 就绪 → 把「未读」的更新合并成一条通知弹一次（点「已读」才标记，
 *   没点的话刷新页面还会再弹）；然后按服务端 nextCheckInSeconds 排下一轮。
 * - 到点后报告没换新（服务端定时器有秒级延迟）→ 短重试几次，防漏报。
 * - 没有 SSE 也能覆盖「页面先开、报告后到」：轮询就是那条通道。
 */
import type { Context } from '@plume-canvas/plugin-sdk'
import { withAdminToken } from '@plume-canvas/plugin-sdk'
import type { NotifyContract } from '@plume-canvas/canvas-data'
import { baseOfCatalogUrl, type PluginManagerService } from './pluginManagerService'
import { pluginShortName, pluginTitleOf } from './pluginTitles'

interface NotifyInfo {
  pending?: boolean
  nextCheckInSeconds?: number | null
  read?: Record<string, boolean>
}

/** /api/updates 报告项。`title` 是后台从插件 package.json 的 plume.title 读出来的。 */
interface ReportItem { pkg: string; local: string; latest: string; builtin?: boolean; title?: string }

const POLL_PENDING_MS = 5000
/** 到点后报告没换新时的重试间隔（服务端定时器可能有秒级延迟） */
const RETRY_LAG_MS = 10000
const MAX_LAG_RETRIES = 3
/**
 * 更新通知的固定 id：「已读」后列表变空、或等待期间重复触发时，都原地更新这一条，
 * 不叠加第二、第三条（用户 2026-12-02：一次只出现一条，样式才不会变来变去）。
 * 也能保证通知里不再出现「已读的插件又列一遍」。
 */
const UPDATE_TOAST_ID = 'plume-plugin-updates'

export function startUpdateNotifier(ctx: Context, svc: PluginManagerService): void {
  const maybeNotify = ctx.tryGet<NotifyContract>('notify')
  if (!maybeNotify) return
  const notify: NotifyContract = maybeNotify

  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  /** 本次页面生命周期里已弹过的报告（checkedAt）：开着页面不重复弹同一条 */
  let lastToastedCheckedAt = ''
  let lagRetries = 0
  /**
   * 插件自己的名字表（pkg → package.json 的 plume.title）。
   *
   * 来源是服务端清单 /plugin-catalog.json（后台从每个插件包的 package.json 读的 title），
   * 只缓存不硬编码。报告项没带 title、清单行也还没加载时，用它兜底。
   */
  const catalogTitles = new Map<string, string>()
  let catalogLoading: Promise<void> | undefined

  function loadCatalogTitles(): Promise<void> {
    if (catalogLoading) return catalogLoading
    catalogLoading = (async () => {
      try {
        // catalogUrl 缺省就是同源的 /plugin-catalog.json，直接用它。
        const res = await fetch(svc.state.catalogUrl || '/plugin-catalog.json', {
          headers: { accept: 'application/json' },
          credentials: 'include',
        })
        if (!res.ok) return
        const body = (await res.json()) as { plugins?: Array<{ id?: string; name?: string; title?: string }> }
        for (const item of body.plugins ?? []) {
          const title = typeof item.title === 'string' ? item.title.trim() : ''
          if (!title) continue
          for (const key of [item.id, item.name]) {
            if (typeof key === 'string' && key) catalogTitles.set(pluginShortName(key), title)
          }
        }
      } catch {
        /* 清单拿不到就不兜底，下面还有清单行可用 */
      }
    })()
    return catalogLoading
  }

  async function fetchOnce(): Promise<{ report?: { plugins?: ReportItem[]; checkedAt?: string | null }; notify?: NotifyInfo } | null> {
    try {
      const res = await fetch(baseOfCatalogUrl(svc.state.catalogUrl) + '/api/updates', {
        headers: { accept: 'application/json' },
        credentials: 'include',
      })
      if (!res.ok) return null
      return (await res.json()) as { ok?: boolean; report?: { plugins?: ReportItem[]; checkedAt?: string | null }; notify?: NotifyInfo }
    } catch { return null }
  }

  function schedule(ms: number): void {
    if (stopped) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void tick(), ms)
  }

  /**
   * pkg -> 中文标题（给用户看的是 package.json 的 plume.title，例如「可视化节点」）。
   *
   * 优先用报告项自带的 title（后台读的落盘 package.json）；没有再查清单行。
   * 都没有才退回短包名 —— 不再维护任何硬编码名字表（用户 2026-12-03）。
   */
  function titleOf(item: ReportItem): string {
    const catalogTitle = catalogTitles.get(pluginShortName(item.pkg))
    return pluginTitleOf(
      item.pkg,
      { pkg: item.pkg, title: item.title },
      catalogTitle ? { pkg: item.pkg, title: catalogTitle } : undefined,
      ...svc.state.rows.map((r) => r.entry),
    )
  }

  async function tick(): Promise<void> {
    if (stopped) return
    const data = await fetchOnce()
    if (!data) { schedule(POLL_PENDING_MS); return }
    const info = data.notify ?? {}
    const checkedAt = data.report?.checkedAt
    if (info.pending || !checkedAt) { schedule(POLL_PENDING_MS); return }

    if (checkedAt !== lastToastedCheckedAt) {
      lastToastedCheckedAt = checkedAt
      const read = info.read ?? {}
      const unread = (data.report?.plugins ?? []).filter((p) => read[p.pkg + '@' + p.latest] !== true)
      if (unread.length > 0) {
        // 一个插件一行：多插件时按行列出，不挤在标题行里（用户 2026-12-01 口径）。
        // 清单可能还没拉回来（通知早于插件页打开）：先拉一次，中文标题才取得到。
        if (!svc.state.rows.length && !svc.state.loading) {
          await svc.refresh().catch(() => {})
        }
        // 清单行也没有时（插件页没打开过），用服务端清单里的 title（同样来自 package.json）。
        if (!svc.state.rows.length) await loadCatalogTitles()
        // 一行一个：中文名：当前版本 → 最新版本；当前版本缺失时只写最新版。
        const lines = unread
          .map((p) => {
            const current = p.local ? 'v' + p.local : ''
            const latest = 'v' + p.latest
            return titleOf(p) + '：' + (current ? current + ' → ' + latest : latest)
          })
          .join('\n')
        const label = unread.length === 1 ? '1 个插件有新版本' : unread.length + ' 个插件有新版本'
        notify.warning(label, {
          // 固定 id：原地更新同一条，绝不叠加（页面生命周期内只该有一条更新通知）
          id: UPDATE_TOAST_ID,
          // 布局交给 UiToaster 的 .plume-notify 样式：标题一行（按钮靠右、与标题顶端对齐），
          // 插件清单独立占第二行。默认布局会把说明挤在按钮旁边，长名字会被折成两行（用户 2026-12-01）。
          class: 'plume-notify',
          description: lines,
          duration: Infinity,
          // vue-sonner 的 cancel 按钮只在 dismissible 时才触发 onClick（源码 719-724 行）。
          // ✕ 关闭不标已读 —— 未读口径下下次还会弹，行为一致。
          dismissible: true,
          action: {
            label: '去更新',
            onClick: () => ctx.emit('settings:ui-open', { nav: 'nav/integration/plugins' }),
          },
          cancelAction: {
            label: '已读',
            onClick: () => {
              void fetch(baseOfCatalogUrl(svc.state.catalogUrl) + '/api/updates/read', {
                method: 'POST',
                headers: withAdminToken({ 'content-type': 'application/json' }),
                credentials: 'include',
                body: JSON.stringify({ checkedAt, pkgs: unread.map((p) => ({ pkg: p.pkg, latest: p.latest })) }),
              }).catch(() => {})
            },
          },
        })
      } else {
        // 别的标签页点了「已读」/ 已经全部更新完：收掉这一条，别留着旧清单。
        notify.dismiss(UPDATE_TOAST_ID)
      }
      lagRetries = 0
    } else if (lagRetries < MAX_LAG_RETRIES) {
      // 报告没换新：可能是服务端定时器还没跑完，短重试几次
      lagRetries++
      schedule(RETRY_LAG_MS)
      return
    }

    const wait = Math.max(5, info.nextCheckInSeconds ?? 1800)
    lagRetries = 0
    schedule(wait * 1000)
  }

  void tick()
  ctx.effect(() => () => {
    stopped = true
    if (timer) clearTimeout(timer)
  })
}

