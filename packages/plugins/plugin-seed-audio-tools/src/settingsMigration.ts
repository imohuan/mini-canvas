/**
 * settingsMigration —— 把旧版泛化设置键的值搬到带 `seedAudio` 前缀的新键。
 *
 * 旧版 Config 用 `apiKey / baseUrl / model / tosUploadUrl / tosUploadToken`，
 * 这些 key 在全局 settings 表里会和别的插件撞名，已重命名；升级后首次启动时
 * 把用户已经填过的旧值复制到新键（新键已被用户改过就不覆盖），随后从保存快照里
 * 删掉旧键 —— 这样迁移只发生一次：用户以后清空/改回默认新键，旧值也不会再冒出来。
 *
 * 只做纯读/写适配，不依赖 Vue / 画布：settings 可以是真实 SettingsStore，
 * 也可以是单测里的最小桩（get / set / deleteSavedKeys）。
 */
import { ARK_DEFAULT_BASE, ARK_DEFAULT_MODEL, SEED_AUDIO_SETTING_KEYS } from './config'

/** 迁移只需要的最小设置接口（SettingsStore 与 ctx.settings 都满足） */
export interface LegacySettingsLike {
  get(key: string): string | number | boolean | undefined
  set(key: string, value: string | number | boolean): boolean | void
  /** 真实 SettingsStore 有它：判断旧键是否已被别的插件声明（别动别人的值） */
  has?(key: string): boolean
  /** 真实 SettingsStore 有快照接口：恢复后才装的插件可从快照读旧 key */
  getSavedSnapshot?(): Record<string, string | number | boolean> | null
  /** 真实 SettingsStore 有它：迁移完成后从持久化快照里清掉旧 key */
  deleteSavedKeys?(keys: string[]): void
  /** 真实 SettingsStore 有它：快照晚于 apply 注入时（宿主 setup 顺序）再跑一次迁移 */
  onSavedSnapshot?(cb: () => void): { dispose(): void }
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

function hasOwn(obj: Record<string, unknown> | null | undefined, key: string): boolean {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key)
}

/**
 * 读旧键：快照已注入时只认快照（旧键已不再声明，直接读 store 可能读到别的插件同名键）；
 * 没有快照（无持久化桥 / 单测）才退回 store 读旧键。
 */
function readLegacy(settings: LegacySettingsLike, oldKey: string): string | undefined {
  let saved: Record<string, string | number | boolean> | null | undefined
  try {
    saved = settings.getSavedSnapshot?.()
  } catch {
    saved = undefined
  }
  if (saved !== null && saved !== undefined) {
    const value = saved[oldKey]
    return typeof value === 'string' ? value : undefined
  }
  try {
    const direct = settings.get(oldKey)
    return typeof direct === 'string' ? direct : undefined
  } catch {
    return undefined
  }
}

/**
 * 逐项迁移：新键未设置（或仍是默认值）且旧键有非空字符串值时，把旧值写到新键；
 * 迁移完（或新键已有值时）把旧键从保存快照删掉。单项失败只跳过该项，不抛错。
 */
export function migrateLegacySettings(settings: LegacySettingsLike | undefined | null): void {
  if (!settings) return
  const keysToDelete: string[] = []

  for (const { oldKey, newKey, defaultValue } of LEGACY_SETTING_PAIRS) {
    try {
      // 旧键若已被别的插件声明（撞名场景），那是别人的值，不能搬也不能删
      if (typeof settings.has === 'function' && settings.has(oldKey)) continue

      let current: unknown
      try {
        current = settings.get(newKey)
      } catch {
        current = undefined
      }

      if (!isUnset(current, defaultValue)) {
        // 新键已有用户值：不覆盖，但旧键是冗余的，清掉防止以后再被读到
        keysToDelete.push(oldKey)
        continue
      }

      const legacy = readLegacy(settings, oldKey)
      if (typeof legacy !== 'string' || legacy.trim() === '') {
        // 旧键没有可用值（缺失/空串）：若快照里还残留空旧键，顺手清掉
        let saved: Record<string, string | number | boolean> | null | undefined
        try {
          saved = settings.getSavedSnapshot?.()
        } catch {
          saved = null
        }
        if (hasOwn(saved, oldKey)) keysToDelete.push(oldKey)
        continue
      }

      settings.set(newKey, legacy)
      keysToDelete.push(oldKey)
    } catch {
      /* 设置项未声明 / 只读：跳过这一项，保留旧键值等下次再迁 */
    }
  }

  if (keysToDelete.length > 0) {
    try {
      settings.deleteSavedKeys?.(keysToDelete)
    } catch {
      /* 清理快照失败不影响新键已经写入 */
    }
  }
}
