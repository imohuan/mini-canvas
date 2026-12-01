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
import type { NotifyContract } from '@plume-canvas/canvas-data'
import { baseOfCatalogUrl, type PluginManagerService } from './pluginManagerService'

interface NotifyInfo {
  pending?: boolean
  nextCheckInSeconds?: number | null
  read?: Record<string, boolean>
}

interface ReportItem { pkg: string; local: string; latest: string; builtin?: boolean }

const POLL_PENDING_MS = 5000
/** 到点后报告没换新时的重试间隔（服务端定时器可能有秒级延迟） */
const RETRY_LAG_MS = 10000
const MAX_LAG_RETRIES = 3

export function startUpdateNotifier(ctx: Context, svc: PluginManagerService): void {
  const maybeNotify = ctx.tryGet<NotifyContract>('notify')
  if (!maybeNotify) return
  const notify: NotifyContract = maybeNotify

  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  /** 本次页面生命周期里已弹过的报告（checkedAt）：开着页面不重复弹同一条 */
  let lastToastedCheckedAt = ''
  let lagRetries = 0

  async function fetchOnce(): Promise<{ report?: { plugins?: ReportItem[]; checkedAt?: string | null }; notify?: NotifyInfo } | null> {
    try {
      const res = await fetch(baseOfCatalogUrl(svc.state.catalogUrl) + '/api/updates', { headers: { accept: 'application/json' } })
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
   * 清单还没拉回来时的兜底中文名（通知可能在插件页从未打开过时就弹出）。
   *
   * 只覆盖常见自带插件；清单就绪后仍以清单里的 plume.title 为准，
   * 这样新插件不用改这里也能显示中文名。
   */
  const NPM_NAME_FALLBACK: Record<string, string> = {
    'plugin-node-ui': '可视化节点',
    'plugin-theme-components': '主题通用组件',
    'plugin-theme-canvas': '主题画布外观',
    'plugin-manager': '插件管理',
    'plugin-agent': 'Agent 对话助手',
    'plugin-bottom-bar': '底部状态栏',
  }

  /**
   * pkg -> 中文标题（给用户看的是 package.json 的 plume.title，例如「可视化节点」）。
   *
   * 依次尝试：清单 rows 的 entry.title / name → 常见自带插件的兜底表 → 去掉 @scope 的包名。
   * 不能直接显示 plugin-node-ui 这种包名（用户 2026-12-01 口径：要用中文名）。
   */
  function titleOf(pkg: string): string {
    const id = pkg.replace(/^@[^/]+\//, '')
    const row = svc.state.rows.find((r) => r.entry.id === id)
    return row?.entry.title || row?.entry.name || NPM_NAME_FALLBACK[id] || id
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
        // 一行一个：中文名：当前版本 → 最新版本；当前版本缺失时只写最新版。
        const lines = unread
          .map((p) => {
            const current = p.local ? 'v' + p.local : ''
            const latest = 'v' + p.latest
            return titleOf(p.pkg) + '：' + (current ? current + ' → ' + latest : latest)
          })
          .join('\n')
        const label = unread.length === 1 ? '1 个插件有新版本' : unread.length + ' 个插件有新版本'
        notify.warning(label, {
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
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ checkedAt, pkgs: unread.map((p) => ({ pkg: p.pkg, latest: p.latest })) }),
              }).catch(() => {})
            },
          },
        })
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

