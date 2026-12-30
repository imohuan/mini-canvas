import { describe, expect, it } from 'vitest'
import {
  readThumbTierConfig,
  repairLegacyTierZooms,
  resolveThumbTier,
  resolveThumbTierConfig,
  thumbTargetFor,
  thumbTierFields,
  thumbTierKeys,
  type DisplayThumbTierConfig,
  type ThumbTierConfig,
} from '../tiers'

const DISPLAY_DEFAULTS: DisplayThumbTierConfig = Object.freeze({
  tier2Zoom: 0.45,
  tier2Width: 512,
  tier2Height: 512,
  tier3Zoom: 0.3,
  tier3Width: 160,
  tier3Height: 160,
  displayMaxSide: 1080,
  quality: 0.8,
})

const BASE_DEFAULTS: ThumbTierConfig = Object.freeze({
  tier2Zoom: 0.45,
  tier2Width: 512,
  tier2Height: 512,
  tier3Zoom: 0.3,
  tier3Width: 160,
  tier3Height: 160,
  quality: 0.8,
})

describe('resolveThumbTierConfig：按前缀读、坏值各自回落', () => {
  it('读不到 → 全默认（带 displayMaxSide 的配置保留该字段）', () => {
    expect(resolveThumbTierConfig('a', () => undefined, DISPLAY_DEFAULTS)).toEqual(DISPLAY_DEFAULTS)
    expect(resolveThumbTierConfig('a', () => undefined, BASE_DEFAULTS)).toEqual(BASE_DEFAULTS)
    expect('displayMaxSide' in resolveThumbTierConfig('a', () => undefined, BASE_DEFAULTS)).toBe(false)
  })

  it('前缀隔离：同名字段互不影响', () => {
    const store: Record<string, unknown> = { aTier2Width: 640, bTier2Width: 1024 }
    expect(resolveThumbTierConfig('a', (k) => store[k], BASE_DEFAULTS).tier2Width).toBe(640)
    expect(resolveThumbTierConfig('b', (k) => store[k], BASE_DEFAULTS).tier2Width).toBe(1024)
  })

  it('第三档阈值配得比第二档大 → 夹到第二档', () => {
    const store: Record<string, unknown> = { aTier2Zoom: 0.3, aTier3Zoom: 0.9 }
    expect(resolveThumbTierConfig('a', (k) => store[k], BASE_DEFAULTS).tier3Zoom).toBe(0.3)
  })

  it('各项夹取范围与坏值回落', () => {
    const store: Record<string, unknown> = {
      aTier2Width: 0,
      aTier2Height: 99999,
      aTier3Width: 'bad',
      aThumbQuality: 500,
      aDisplayMaxSide: 1,
    }
    const cfg = resolveThumbTierConfig('a', (k) => store[k], DISPLAY_DEFAULTS)
    expect(cfg.tier2Width).toBe(512) // 0 非法 → 默认
    expect(cfg.tier2Height).toBe(4096) // 上限
    expect(cfg.tier3Width).toBe(160) // 非数字 → 默认
    expect(cfg.quality).toBe(1) // 上限
    expect(cfg.displayMaxSide).toBe(256) // 下限
  })

  it('readThumbTierConfig：没有 settings 服务 → 整体回落默认', () => {
    expect(readThumbTierConfig('a', undefined, DISPLAY_DEFAULTS)).toEqual(DISPLAY_DEFAULTS)
    expect(readThumbTierConfig('a', { get: () => undefined } as unknown as { get<T = unknown>(name: string): T }, BASE_DEFAULTS)).toEqual(BASE_DEFAULTS)
  })

  it('readThumbTierConfig：从 settings 服务读值', () => {
    const ctx = {
      get: (name: string) => (name === 'settings' ? { get: (k: string) => (k === 'aTier2Width' ? 800 : undefined) } : undefined),
    } as unknown as { get<T = unknown>(name: string): T }
    expect(readThumbTierConfig('a', ctx, BASE_DEFAULTS).tier2Width).toBe(800)
  })
})

describe('resolveThumbTier：档位边界', () => {
  it('默认阈值 0.45 / 0.3', () => {
    expect(resolveThumbTier(1, BASE_DEFAULTS)).toBe(1)
    expect(resolveThumbTier(0.45, BASE_DEFAULTS)).toBe(1)
    expect(resolveThumbTier(0.44, BASE_DEFAULTS)).toBe(2)
    expect(resolveThumbTier(0.3, BASE_DEFAULTS)).toBe(2)
    expect(resolveThumbTier(0.29, BASE_DEFAULTS)).toBe(3)
  })

  it('非法 zoom 一律按第一档', () => {
    for (const bad of [NaN, Infinity, 0, -1, undefined, 'x' as unknown]) {
      expect(resolveThumbTier(bad, BASE_DEFAULTS)).toBe(1)
    }
  })

  it('minZoom 兜底：缩到画布最小必定进第三档', () => {
    const weird = { ...BASE_DEFAULTS, tier3Zoom: 0.05 }
    expect(resolveThumbTier(0.2, weird)).toBe(2)
    expect(resolveThumbTier(0.2, weird, 0.2)).toBe(3)
    expect(resolveThumbTier(0.5, weird, 0.2)).toBe(1)
    expect(resolveThumbTier(0.2, weird, NaN)).toBe(2)
  })
})

describe('thumbTargetFor：第一档两种口径', () => {
  it('不传 firstTierBox：带 displayMaxSide 的配置用显示最大边', () => {
    expect(thumbTargetFor(1, DISPLAY_DEFAULTS)).toEqual({ width: 1080, height: 1080 })
    expect(thumbTargetFor(2, DISPLAY_DEFAULTS)).toEqual({ width: 512, height: 512 })
    expect(thumbTargetFor(3, DISPLAY_DEFAULTS)).toEqual({ width: 160, height: 160 })
  })

  it('不传 firstTierBox：不带 displayMaxSide 的配置第一档为 null', () => {
    expect(thumbTargetFor(1, BASE_DEFAULTS)).toBeNull()
    expect(thumbTargetFor(2, BASE_DEFAULTS)).toEqual({ width: 512, height: 512 })
  })

  it('传 firstTierBox：第一档用调用方给的框（含显式 null）', () => {
    expect(thumbTargetFor(1, BASE_DEFAULTS, { width: 1600, height: 800 })).toEqual({ width: 1600, height: 800 })
    expect(thumbTargetFor(1, DISPLAY_DEFAULTS, null)).toBeNull()
    expect(thumbTargetFor(3, BASE_DEFAULTS, { width: 1600, height: 800 })).toEqual({ width: 160, height: 160 })
  })
})

describe('repairLegacyTierZooms', () => {
  it('阈值明显异常（>= 1.9）才写回默认，一般配置不动', () => {
    const store: Record<string, unknown> = { aTier2Zoom: 2, aTier3Zoom: 2 }
    const set = (k: string, v: number) => {
      store[k] = v
    }
    expect(repairLegacyTierZooms('a', (k) => store[k], set, BASE_DEFAULTS)).toBe(true)
    expect(store.aTier2Zoom).toBe(0.45)
    expect(store.aTier3Zoom).toBe(0.3)

    const normal: Record<string, unknown> = { aTier2Zoom: 0.5, aTier3Zoom: 0.2 }
    expect(repairLegacyTierZooms('a', (k) => normal[k], (k, v) => (normal[k] = v), BASE_DEFAULTS)).toBe(false)
    expect(normal.aTier2Zoom).toBe(0.5)
  })
})

describe('thumbTierFields / thumbTierKeys', () => {
  it('带 displayMaxSide 的配置生成 8 项且键名一一对应', () => {
    const fields = thumbTierFields(DISPLAY_DEFAULTS, {
      prefix: 'img',
      group: '节点/缩略图',
      labelPrefix: '图片',
      tierNoun: '缩略图',
      firstTierName: '原图',
      qualityLabel: '缩略图清晰度',
      qualityDescription: '质量说明',
    })
    expect(Object.keys(fields)).toHaveLength(8)
    expect(Object.keys(fields).sort()).toEqual(thumbTierKeys('img', true).sort())
    expect(fields.imgTier3Zoom.default).toBe(0.3)
    expect(fields.imgDisplayMaxSide.default).toBe(1080)
    expect(fields.imgThumbQuality.default).toBe(80)
    expect(fields.imgThumbQuality.label).toBe('图片缩略图清晰度')
    expect(fields.imgThumbQuality.description).toBe('质量说明')
    expect(fields.imgTier2Width.description).toContain('第二档缩略图')
  })

  it('不带 displayMaxSide 的配置生成 7 项', () => {
    const fields = thumbTierFields(BASE_DEFAULTS, {
      prefix: 'vid',
      group: '节点/缩略图',
      tierNoun: '帧图',
      firstTierName: '原生帧',
      qualityLabel: '帧图清晰度',
      qualityDescription: '帧质量说明',
    })
    expect(Object.keys(fields)).toHaveLength(7)
    expect(Object.keys(fields).sort()).toEqual(thumbTierKeys('vid', false).sort())
    expect(fields.vidDisplayMaxSide).toBeUndefined()
    expect(fields.vidThumbQuality.label).toBe('帧图清晰度')
    expect(fields.vidTier2Zoom.description).toContain('帧图')
    expect(fields.vidTier2Zoom.description).toContain('原生帧')

    const withPrefix = thumbTierFields(BASE_DEFAULTS, {
      prefix: 'vid',
      group: '节点/缩略图',
      labelPrefix: '视频',
      tierNoun: '帧图',
      firstTierName: '原生帧',
      qualityLabel: '帧图清晰度',
      qualityDescription: '帧质量说明',
    })
    expect(withPrefix.vidThumbQuality.label).toBe('视频帧图清晰度')
    expect(withPrefix.vidTier2Zoom.description).toContain('视频')
  })
})
