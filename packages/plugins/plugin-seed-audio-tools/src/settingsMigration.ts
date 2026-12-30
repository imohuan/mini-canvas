/**
 * settingsMigration —— 把旧版泛化设置键的值搬到带 `seedAudio` 前缀的新键。
 *
 * 旧版 Config 用 `apiKey / baseUrl / model / tosUploadUrl / tosUploadToken`，
 * 这些 key 在全局 settings 表里会和别的插件撞名，已重命名；升级后首次启动时
 * 把用户已经填过的旧值复制到新键（新键已被用户改过就不覆盖）。
 *
 * 只做纯读/写适配，不依赖 Vue / 画布：settings 可以是真实 SettingsStore，
 * 也可以是单测里的最小桩（get / set）。
 */
import { ARK_DEFAULT_BASE, ARK_DEFAULT_MODEL, SEED_AUDIO_SETTING_KEYS } from './config'

/** 迁移只需要的最小设置接口（SettingsStore 与 ctx.settings 都满足） */
export interface LegacySettingsLike {
  get(key: string): string | number | boolean | undefined
  set(key: string, value: string | number | boolean): boolean | void
  /** 真实 SettingsStore 有快照接口：恢复后才装的插件可从快照读旧 key */
  getSavedSnapshot?(): Record<string, string | number | boolean> | null
}

/** 旧键 → 新键；defaultValue 用来识别「新键还只是 schema 默认值」 */
export const LEGACY_SETTING_PAIRS: ReadonlyArray<{
  oldKey: string
  newKey: string
  defaultValue: string
}> = [
  { oldKey: 'apiKey', newKey: SEED_AUDIO_SETTING_KEYS.apiKey, defaultValue: '' },
  { oldKey: 'baseUrl', newKey: SEED_AUDIO_SETTING_KEYS.baseUrl, defaultValue: ARK_DEFAULT_BASE },
  { oldKey: 'model', newKey: SEED_AUDIO_SETTING_KEYS.model, defaultValue: ARK_DEFAULT_MODEL },
  { oldKey: 'tosUploadUrl', newKey: SEED_AUDIO_SETTING_KEYS.tosUploadUrl, defaultValue: '' },
  { oldKey: 'tosUploadToken', newKey: SEED_AUDIO_SETTING_KEYS.tosUploadToken, defaultValue: '' },
]

/** 新键是否还没被用户填过（缺失 / 空串 / 仍是 schema 默认值） */
function isUnset(value: unknown, defaultValue: string): boolean {
  if (typeof value !== 'string') return true
  if (value.trim() === '') return true
  if (defaultValue !== '' && value === defaultValue) return true
  return false
}

/** 读旧键：先问 store；旧键已不再声明时再看持久化快照（若有） */
function readLegacy(settings: LegacySettingsLike, oldKey: string): string | undefined {
  try {
    const direct = settings.get(oldKey)
    if (typeof direct === 'string') return direct
  } catch {
    /* 旧键未声明：SettingsStore.get 通常返回 undefined，桩可能直接抛 */
  }
  try {
    const saved = settings.getSavedSnapshot?.()
    const value = saved?.[oldKey]
    if (typeof value === 'string') return value
  } catch {
    /* 快照读取失败不影响迁移 */
  }
  return undefined
}

/**
 * 逐项迁移：新键未设置（或仍是默认值）且旧键有非空字符串值时，把旧值写到新键。
 * 单项失败（例如该项尚未声明、store 只读）只跳过该项，不抛错、不影响其它项。
 */
export function migrateLegacySettings(settings: LegacySettingsLike | undefined | null): void {
  if (!settings) return
  for (const { oldKey, newKey, defaultValue } of LEGACY_SETTING_PAIRS) {
    try {
      let current: unknown
      try {
        current = settings.get(newKey)
      } catch {
        current = undefined
      }
      if (!isUnset(current, defaultValue)) continue
      const legacy = readLegacy(settings, oldKey)
      if (typeof legacy !== 'string' || legacy.trim() === '') continue
      settings.set(newKey, legacy)
    } catch {
      /* 设置项未声明 / 只读：跳过这一项 */
    }
  }
}
