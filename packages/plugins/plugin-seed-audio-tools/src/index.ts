/**
 * plugin-seed-audio-tools —— 音频分轨 / 视频翻译（火山方舟 Seed Audio 1.5）。
 *
 * 这个插件不新增节点类型，只做两件事：
 * 1. 往音频 / 视频节点现有的顶栏里插一个下拉（topToolbar 插槽，与内置按钮同一个外框）；
 * 2. 在设置面板挂一页「火山音频工具」，存方舟 API Key 和可选的上传地址。
 *
 * 顶栏下拉里的二级菜单：
 * - 音频节点 → 音频分轨：勾选人声 / 背景音乐 / 音效后开始，结果建若干下游音频节点；
 * - 视频节点 → 视频翻译：选目标语言 / 人声增强 / 是否输出视频与字幕，结果建音频、字幕文本节点（可带视频）。
 *
 * 接口与限制见 docs：https://console.volcengine.com/ark/region:cn-beijing/docs/seed-audio-1-5
 */
import type { Context, PluginModule } from '@plume-canvas/plugin-sdk'
import { Music2 } from 'lucide-vue-next'
import { markRaw } from 'vue'
import SeedAudioToolsTopBar from './SeedAudioToolsTopBar.vue'
import SettingsNav from './SettingsNav.vue'
import SettingsPage from './SettingsPage.vue'
import { Config, SEED_AUDIO_NAV_ID } from './config'
import { migrateLegacySettings, type LegacySettingsLike } from './settingsMigration'

export const name = 'seed-audio-tools'
export const inject = [] as string[]
export { Config, SEED_AUDIO_NAV_ID }

export interface SeedAudioToolsConfig {
  seedAudioApiKey?: string
  seedAudioBaseUrl?: string
  seedAudioModel?: string
  seedAudioTosUploadUrl?: string
  seedAudioTosUploadToken?: string
}

export function apply(ctx: Context): void | (() => void) {
  // 设置键从泛化名（apiKey / baseUrl / …）改成带前缀的新名后，启动时把旧的已存值搬过来。
  // 放在最前面且吞掉异常：settings 还没装配（极简测试 ctx）时不能挡住顶栏 / 设置页注册。
  let disposeMigration: (() => void) | undefined
  try {
    const settings =
      typeof ctx.tryGet === 'function' ? ctx.tryGet<LegacySettingsLike>('settings') : undefined
    if (settings) {
      const runMigration = (): void => {
        try {
          migrateLegacySettings(settings)
        } catch {
          /* settings 尚未就绪：跳过迁移 */
        }
      }
      runMigration()
      // 宿主顺序是「先装载插件（apply）→ 后 restore 设置快照」：apply 时快照还没注入，
      // 等快照到达后再迁一次。延后到微任务，确保持久化桥的 watch 已接好，set/删除能落盘。
      if (typeof settings.onSavedSnapshot === 'function') {
        const sub = settings.onSavedSnapshot(() => {
          queueMicrotask(runMigration)
        })
        disposeMigration = () => sub.dispose()
      }
    }
  } catch {
    /* settings 未就绪：跳过迁移 */
  }
  /**
   * 往两种节点的**同一个**顶栏里插一条「音频工具」。
   *
   * 用户口径 2026-12-03：顶栏只能有**一个外框**，插件按钮必须排进这个外框内部
   * （参考图片节点的 image.topToolbar）。所以音频 / 视频顶栏都改成了 SlotComposer，
   * 这里往它们的槽里注册，而不是往 out:top 另挂一格 —— 那会多出一个胶囊。
   */
  ctx.slots.register('audio.topToolbar', {
    id: 'seed-audio-tools/audio-entry',
    order: 500,
    component: markRaw(SeedAudioToolsTopBar),
  })
  ctx.slots.register('video.topToolbar', {
    id: 'seed-audio-tools/video-entry',
    order: 500,
    component: markRaw(SeedAudioToolsTopBar),
  })

  // 设置页：进「集成 → 火山音频工具」。Config 里的字段会自动在正文分组里长控件；
  // 这里额外登记整页，是因为用户要的是「配置 token」这一件事的明确入口。
  ctx.slots.register('settings.nav', {
    id: 'seed-audio-tools/nav',
    order: 18,
    component: markRaw(SettingsNav),
    meta: {
      title: '火山音频工具',
      category: '集成',
      icon: Music2,
      page: markRaw(SettingsPage),
      pageGroup: SEED_AUDIO_NAV_ID,
    },
  })
  ctx.slots.register('settingsGroup/' + SEED_AUDIO_NAV_ID, {
    id: 'seed-audio-tools/page',
    order: 18,
    component: markRaw(SettingsPage),
  })
  return disposeMigration
}

export const seedAudioToolsPlugin: PluginModule = { name, inject, Config, apply }

export { separateAudio, dubVideo, buildSeparatePrompt, DUBBING_LANGUAGES, STEM_LABELS } from './jobs'
export type { StemKind, DialogueEnhancement, OpsCtx } from './jobs'
export { callArk, parseGeneration, translateArkError } from './arkClient'
export type { ArkGeneration, ArkAudio, ArkSubtitle } from './arkClient'
export { preparePublicVideo, currentCanvasId, isPublicHttpUrl } from './mediaSource'
export { migrateLegacySettings, LEGACY_SETTING_PAIRS } from './settingsMigration'
export type { LegacySettingsLike } from './settingsMigration'

// 开发期热重载：本包源码一改就整棵重装（与其它插件同一条约定）
if (import.meta.hot) {
  import.meta.hot.accept((mod) => {
    const api = (globalThis as { Plume?: { reloadPlugin(n: string, mod: unknown): void } }).Plume
    if (!api) return
    const next = mod as { seedAudioToolsPlugin?: unknown } | undefined
    if (next?.seedAudioToolsPlugin) api.reloadPlugin('seed-audio-tools', next.seedAudioToolsPlugin)
  })
}
