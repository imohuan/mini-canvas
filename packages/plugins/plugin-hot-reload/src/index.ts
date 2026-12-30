/**
 * plugin-hot-reload · 热重载插件（KV 门铃通知 → HEAD 对比 → 自动重装）。
 *
 * ## 最终形态（用户口径）
 *
 *   watch 工具：盯 src → 自动 build → 成功后 PUT /api/kv/config/plugin-watch:<插件名>
 *   后台：      KV 写 → /api/kv/events 推 {type:'config', key:'plugin-watch:<名>'}（现成，零改动）
 *   本插件：    监听该前缀 → HEAD 对比产物 → 变了才拉新重装 → 弹通知
 *
 * 没有可登记的 SSE 链接、没有 UI 面板 —— 监听是自动的（复用宿主共享 KV 通道，零新连接），
 * 提示走上下文里的 notify 服务（默认主题提供；本插件不 import 任何通知库）。
 * 装载即生效，宿主 APP_PLUGINS 放 hotReloadPlugin 一个即可。
 *
 * ## 导出面
 *
 * - hotReloadPlugin：宿主装配用（推荐）
 * - createHotReload / HotReload：数据层（测试、或宿主想自建 UI 时用）
 * - PLUGIN_WATCH_PREFIX：watch 工具 PUT 的 key 前缀约定
 */
import { createHotReload, type HotReload } from './data/hotReload'
import type { Context, NotifyContract } from '@plume-canvas/canvas-data'
import type { PluginModule } from '@plume-canvas/kernel'
import { markRaw } from 'vue'
import { Bug } from 'lucide-vue-next'
import HotReloadNav from './components/settings/HotReloadNav.vue'
import HotReloadPage from './components/settings/HotReloadPage.vue'

export const name = 'hot-reload'
export const inject = [] as string[]

export { createHotReload }
export type {
  HotReload,
  HotReloadSource,
  HotReloadState,
  HotReloadLogEntry,
  HotReloadDeps,
  DebugPluginRow,
} from './data/hotReload'
export { looksLikeUrl, pathOf, PLUGIN_WATCH_PREFIX } from './data/hotReload'

/** 挂到 window 的默认 key（与 window.PlumeUI / PlumePlugin 并列） */
export const HOT_RELOAD_WINDOW_KEY = 'PlumeHotReload'

/** 设置面板里这一页的一级名（左导航项 id 与正文分组都用它） */
export const HOT_RELOAD_NAV_ID = '调试插件'

/**
 * 本插件自己的配置项（只影响调试这一侧）。
 *
 * 放在自己插件里而不是借插件管理那边的配置：两个插件相互独立，
 * 各自开自己的设置项，谁也不读谁的。
 */
export const Config = {
  watchBackend: {
    type: 'string' as const,
    default: '',
    label: '调试服务地址',
    group: HOT_RELOAD_NAV_ID,
    placeholder: '留空 = 用打开画布的这个地址，例如 http://127.0.0.1:{端口}',
    description:
      'watch 上报用的后台地址（如 http://127.0.0.1:8865）。留空 = 用打开画布的这个地址。' +
      '它只用于读取/清理调试上报记录，不影响插件管理那边的清单地址。',
  },
  autoUninstallOnStale: {
    type: 'boolean' as const,
    default: false,
    label: '失联后自动卸载',
    group: HOT_RELOAD_NAV_ID,
    description:
      '打开后：watch 停止上报（心跳超时）的插件会自动从画布上卸掉，并删除它的调试记录。' +
      '构建中 / 休眠几十秒不会误删（要连续失联超过后台的心跳超时时间才动手）。默认关。',
  },
}

export interface HotReloadConfig {
  /** 调试这一侧的后台地址（空 = 同源）；只影响调试页读/清上报记录 */
  watchBackend?: string
  /** 失联自动卸载（默认关） */
  autoUninstallOnStale?: boolean
}

/**
 * **热重载插件本体** —— 宿主 APP_PLUGINS 里放这一个就完事：
 * 单例挂 window + 服务上架 + KV 变更监听启动（收到通知自动重装并弹通知）。
 */
export const hotReloadPlugin: PluginModule = {
  name,
  inject: [] as string[],
  Config,
  apply(ctx: Context, config?: HotReloadConfig) {
    // 单例：挂 window（幂等 —— 已挂就用那一个），别的插件/控制台共享同一份
    const w = globalThis as unknown as Record<string, unknown>
    const manager =
      (w[HOT_RELOAD_WINDOW_KEY] as ReturnType<typeof createHotReload> | undefined) ??
      createHotReload({
        // 视觉反馈：走默认主题的全局 notify 服务（业务插件不直接依赖通知库）。
        // 用 tryGet 现取：主题可能比本插件晚装载，取不到就安静跳过。
        onReloaded: ({ plugin, sourceLabel }) => {
          ctx.tryGet<NotifyContract>('notify')?.success('热重载完成：' + plugin, {
            description: '来源：' + (sourceLabel || '未知来源'),
          })
        },
        onReloadFailed: ({ plugin, error }) => {
          ctx.tryGet<NotifyContract>('notify')?.error('热重载失败：' + plugin, {
            description: error.slice(0, 200),
          })
        },
        ...(config?.watchBackend ? { backendUrl: config.watchBackend } : {}),
      })
    if (w[HOT_RELOAD_WINDOW_KEY] === undefined) w[HOT_RELOAD_WINDOW_KEY] = manager

    // 服务上架：别的插件可 ctx.get('hot-reload') 拿同一份
    ctx.inject('hot-reload', manager)

    // 失联自动卸载：订阅插件自己的配置项，用户改完立即生效，不需要刷新页面。
    // 注意 ctx.tryGet('settings') 拿到的是内核 SettingsStore，它的签名是
    // onChange(cb, { scope }) —— 不是能力段 ctx.settings.onChange(scope, cb)；
    // 按作用域过滤要走第二个参数 opts.scope。
    const settings = ctx.tryGet<{
      get(key: string): string | number | boolean
      onChange(
        cb: (key: string, value: unknown) => void,
        opts?: { scope?: string },
      ): { dispose(): void }
    }>('settings')
    const applyAutoUninstall = (v: unknown): void => {
      manager.setAutoUninstallOnStale(v === true)
    }
    if (settings) {
      applyAutoUninstall(settings.get('autoUninstallOnStale'))
      ctx.effect(() => {
        const sub = settings.onChange(
          (key, value) => {
            if (key === 'autoUninstallOnStale') applyAutoUninstall(value)
          },
          { scope: name },
        )
        return () => sub.dispose()
      })
    } else {
      // 没有设置服务（纯内核 / 单测）：退回装配参数
      applyAutoUninstall(config?.autoUninstallOnStale)
    }

    // KV 变更监听：复用宿主共享通道（零新连接），页面卸载自动断开
    ctx.effect(() => manager.watchPluginChanges())

    // 设置面板：本插件自己的「调试插件」页（与插件管理的「插件」页是两个独立入口）
    ctx.slots.register('settings.nav', {
    id: 'hot-reload/nav',
      order: 7,
      component: markRaw(HotReloadNav),
      // 只提供数据：外观由设置面板统一渲染，整页走 page
      // pageGroup：整页属于 Config.group「调试插件」，挂到「开发 → 调试 → 热重载」这个二级节。
      meta: {
        title: HOT_RELOAD_NAV_ID,
        category: '开发',
        icon: Bug,
        page: markRaw(HotReloadPage),
        pageGroup: HOT_RELOAD_NAV_ID,
      },
    })
    ctx.slots.register('settingsGroup/' + HOT_RELOAD_NAV_ID, {
    id: 'hot-reload/page',
      order: 7,
      component: markRaw(HotReloadPage),
    })

    // 卸载时摘掉挂到 window 的单例（内核只回收经 ctx.effect 登记的东西）
    ctx.effect(() => () => {
      if (w[HOT_RELOAD_WINDOW_KEY] === manager) delete w[HOT_RELOAD_WINDOW_KEY]
    })
  },
}
