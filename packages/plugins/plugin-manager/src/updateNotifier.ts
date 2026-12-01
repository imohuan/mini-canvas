/**
 * updateNotifier —— 已下线（2026-12-01）。
 *
 * 它以前会在画布上常驻一条「N 个插件有新版本」的角标通知（带「去更新 / 已读」）。
 * 设置 → 插件 里本来就有「可更新」标记和「更新」按钮，那条角标只是把同一件事
 * 再说一遍，还一直挂在界面上。现在更新提示只留在插件页里。
 *
 * 报告仍由插件页按需拉取（fetchUpdateReport / checkNpmUpdates），这里不启动任何轮询。
 */
import type { Context } from '@plume-canvas/plugin-sdk'
import type { PluginManagerService } from './pluginManagerService'

export function startUpdateNotifier(_ctx: Context, _svc: PluginManagerService): void {
  // 有意留空：保留导出，避免外部装配代码引用到这里时报错。
}
