/**
 * settingsMigration —— 旧版泛化设置键 → seedAudio 前缀键的迁移。
 */
import { describe, expect, it } from 'vitest'
import { ARK_DEFAULT_BASE, ARK_DEFAULT_MODEL, SEED_AUDIO_SETTING_KEYS } from '../config'
import { migrateLegacySettings, type LegacySettingsLike } from '../settingsMigration'
import { apply } from '../index'

function fakeSettings(initial: Record<string, string | number | boolean>) {
  const values: Record<string, string | number | boolean> = { ...initial }
  const sets: Array<[string, string | number | boolean]> = []
  const settings: LegacySettingsLike = {
    get: (key) => values[key],
    set: (key, value) => {
      sets.push([key, value])
      values[key] = value
      return true
    },
  }
  return { settings, values, sets }
}

const DEFAULTS = {
  [SEED_AUDIO_SETTING_KEYS.apiKey]: '',
  [SEED_AUDIO_SETTING_KEYS.baseUrl]: ARK_DEFAULT_BASE,
  [SEED_AUDIO_SETTING_KEYS.model]: ARK_DEFAULT_MODEL,
  [SEED_AUDIO_SETTING_KEYS.tosUploadUrl]: '',
  [SEED_AUDIO_SETTING_KEYS.tosUploadToken]: '',
}

describe('migrateLegacySettings', () => {
  it('旧键有值时复制到新键（新键仍是默认值也算未填）', () => {
    const { settings, values } = fakeSettings({
      ...DEFAULTS,
      apiKey: 'legacy-key',
      baseUrl: 'https://custom.example/api/v3',
      model: 'ep-legacy',
      tosUploadUrl: 'https://up.example/upload',
      tosUploadToken: 'legacy-token',
    })
    migrateLegacySettings(settings)
    expect(values[SEED_AUDIO_SETTING_KEYS.apiKey]).toBe('legacy-key')
    expect(values[SEED_AUDIO_SETTING_KEYS.baseUrl]).toBe('https://custom.example/api/v3')
    expect(values[SEED_AUDIO_SETTING_KEYS.model]).toBe('ep-legacy')
    expect(values[SEED_AUDIO_SETTING_KEYS.tosUploadUrl]).toBe('https://up.example/upload')
    expect(values[SEED_AUDIO_SETTING_KEYS.tosUploadToken]).toBe('legacy-token')
  })

  it('新键已被用户改成非默认值时不覆盖', () => {
    const { settings, values, sets } = fakeSettings({
      seedAudioApiKey: 'new-key',
      seedAudioBaseUrl: 'https://new.example/api/v3',
      seedAudioModel: 'ep-new',
      seedAudioTosUploadUrl: 'https://new-up.example/upload',
      seedAudioTosUploadToken: 'new-token',
      apiKey: 'legacy-key',
      baseUrl: 'https://legacy.example/api/v3',
      model: 'ep-legacy',
      tosUploadUrl: 'https://legacy-up.example/upload',
      tosUploadToken: 'legacy-token',
    })
    migrateLegacySettings(settings)
    expect(sets).toEqual([])
    expect(values.seedAudioApiKey).toBe('new-key')
    expect(values.seedAudioBaseUrl).toBe('https://new.example/api/v3')
    expect(values.seedAudioModel).toBe('ep-new')
    expect(values.seedAudioTosUploadUrl).toBe('https://new-up.example/upload')
    expect(values.seedAudioTosUploadToken).toBe('new-token')
  })

  it('旧键缺失 / 空串 / 非字符串时不写新键', () => {
    const { settings, sets } = fakeSettings({
      ...DEFAULTS,
      apiKey: '   ',
      baseUrl: 123,
      model: '',
    })
    migrateLegacySettings(settings)
    expect(sets).toEqual([])
  })

  it('单项读取或写入抛错时跳过该项，不影响其它项', () => {
    const values: Record<string, string | number | boolean> = {
      ...DEFAULTS,
      apiKey: 'legacy-key',
      baseUrl: 'https://custom.example/api/v3',
      model: 'ep-legacy',
    }
    const settings: LegacySettingsLike = {
      get: (key) => {
        if (key === SEED_AUDIO_SETTING_KEYS.apiKey) throw new Error('not defined')
        return values[key]
      },
      set: (key, value) => {
        if (key === SEED_AUDIO_SETTING_KEYS.apiKey || key === SEED_AUDIO_SETTING_KEYS.baseUrl) {
          throw new Error('not defined')
        }
        values[key] = value
        return true
      },
    }
    expect(() => migrateLegacySettings(settings)).not.toThrow()
    expect(values.seedAudioApiKey).toBe('')
    expect(values.seedAudioBaseUrl).toBe(ARK_DEFAULT_BASE)
    expect(values.seedAudioModel).toBe('ep-legacy')
  })

  it('settings 不存在时是 no-op', () => {
    expect(() => migrateLegacySettings(undefined)).not.toThrow()
    expect(() => migrateLegacySettings(null)).not.toThrow()
  })

  it('迁移后从快照删掉旧键，用户清空新键后不会被旧值反复写回', () => {
    const values: Record<string, string | number | boolean> = { ...DEFAULTS }
    const saved: Record<string, string | number | boolean> = {
      apiKey: 'legacy-key',
      baseUrl: 'https://legacy.example/api/v3',
    }
    const settings: LegacySettingsLike = {
      get: (key) => values[key],
      set: (key, value) => {
        values[key] = value
        return true
      },
      getSavedSnapshot: () => ({ ...saved }),
      deleteSavedKeys: (keys) => {
        for (const key of keys) delete saved[key]
      },
    }
    migrateLegacySettings(settings)
    expect(values.seedAudioApiKey).toBe('legacy-key')
    expect(values.seedAudioBaseUrl).toBe('https://legacy.example/api/v3')
    expect(saved.apiKey).toBeUndefined()
    expect(saved.baseUrl).toBeUndefined()

    values.seedAudioApiKey = ''
    migrateLegacySettings(settings)
    expect(values.seedAudioApiKey).toBe('')
  })

  it('旧键已被别的插件声明时不读取、不删除（保护别人的同名键）', () => {
    const saved: Record<string, string | number | boolean> = { apiKey: 'other-plugin-value' }
    const sets: Array<[string, string | number | boolean]> = []
    const settings: LegacySettingsLike = {
      get: () => '',
      set: (key, value) => {
        sets.push([key, value])
        return true
      },
      has: (key) => key === 'apiKey',
      getSavedSnapshot: () => ({ ...saved }),
      deleteSavedKeys: (keys) => {
        for (const key of keys) delete saved[key]
      },
    }
    migrateLegacySettings(settings)
    expect(sets).toEqual([])
    expect(saved.apiKey).toBe('other-plugin-value')
  })

  it('宿主先 apply 后 restore：快照到达后微任务里完成迁移', async () => {
    const values: Record<string, string | number | boolean> = { ...DEFAULTS }
    let saved: Record<string, string | number | boolean> | null = null
    const listeners = new Set<() => void>()
    const settings: LegacySettingsLike = {
      get: (key) => values[key],
      set: (key, value) => {
        values[key] = value
        return true
      },
      getSavedSnapshot: () => saved,
      deleteSavedKeys: (keys) => {
        if (saved) for (const key of keys) delete saved[key]
      },
      onSavedSnapshot: (cb) => {
        listeners.add(cb)
        return { dispose: () => listeners.delete(cb) }
      },
    }
    const ctx = {
      tryGet: (name: string) => (name === 'settings' ? settings : undefined),
      slots: { register: () => '' },
    }
    const dispose = apply(ctx as never)
    expect(typeof dispose).toBe('function')
    expect(values.seedAudioApiKey).toBe('')

    saved = { apiKey: 'legacy-key' }
    for (const l of listeners) l()
    await Promise.resolve()
    expect(values.seedAudioApiKey).toBe('legacy-key')
    expect(saved.apiKey).toBeUndefined()

    dispose?.()
  })

  it('apply(ctx) 启动时自动迁移 settings 里的旧键', () => {
    const { settings, values } = fakeSettings({
      ...DEFAULTS,
      apiKey: 'legacy-key',
      baseUrl: 'https://custom.example/api/v3',
    })
    const ctx = {
      tryGet: (name: string) => (name === 'settings' ? settings : undefined),
      slots: { register: () => '' },
    }
    apply(ctx as never)
    expect(values.seedAudioApiKey).toBe('legacy-key')
    expect(values.seedAudioBaseUrl).toBe('https://custom.example/api/v3')
  })
})
