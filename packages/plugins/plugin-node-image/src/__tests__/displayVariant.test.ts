import { describe, it, expect } from 'vitest'
import { displayMaxSideFor, displayVariantUrl } from '../displayVariant'
import { DEFAULT_THUMB_TIERS, repairLegacyTierZooms, thumbTargetFor } from '../thumbTier'

describe('displayVariantUrl', () => {
  it('给云端画布资源追加变体参数', () => {
    expect(displayVariantUrl('/api/canvases/c1/resources/abc.png?x=1', { maxSide: 1080, quality: 80 })).toBe(
      '/api/canvases/c1/resources/abc.png?variant=display&max=1080&q=80&format=webp',
    )
  })

  it('本地 blob / data 地址不改编', () => {
    expect(displayVariantUrl('blob:http://x/1', { maxSide: 1080, quality: 80 })).toBeUndefined()
    expect(displayVariantUrl('data:image/png;base64,AAA', { maxSide: 1080, quality: 80 })).toBeUndefined()
  })

  it('外部域名不改编（避免把别人的地址也加上我们的参数）', () => {
    expect(
      displayVariantUrl('https://evil.example.com/api/canvases/c1/resources/a.png', {
        maxSide: 1080,
        quality: 80,
      }),
    ).toBeUndefined()
  })

  it('同源绝对地址保留 origin', () => {
    expect(
      displayVariantUrl('http://127.0.0.1:8865/api/canvases/c1/resources/a.png', {
        maxSide: 512,
        quality: 82,
      }),
    ).toBe('http://127.0.0.1:8865/api/canvases/c1/resources/a.png?variant=display&max=512&q=82&format=webp')
  })
})

describe('displayMaxSideFor', () => {
  it('三档取各自的最大边', () => {
    expect(displayMaxSideFor(1, DEFAULT_THUMB_TIERS)).toBe(1080)
    expect(displayMaxSideFor(2, DEFAULT_THUMB_TIERS)).toBe(512)
    expect(displayMaxSideFor(3, DEFAULT_THUMB_TIERS)).toBe(160)
  })
})

describe('thumbTargetFor 第一档', () => {
  it('第一档返回显示变体框，不再返回 null', () => {
    expect(thumbTargetFor(1)).toEqual({ width: 1080, height: 1080 })
  })
})

describe('repairLegacyTierZooms', () => {
  it('旧的 2 / 2 配置写回默认阈值', () => {
    const store: Record<string, unknown> = { imageTier2Zoom: 2, imageTier3Zoom: 2 }
    const changed = repairLegacyTierZooms(
      'image',
      (k) => store[k],
      (k, v) => {
        store[k] = v
      },
    )
    expect(changed).toBe(true)
    expect(store.imageTier2Zoom).toBe(DEFAULT_THUMB_TIERS.tier2Zoom)
    expect(store.imageTier3Zoom).toBe(DEFAULT_THUMB_TIERS.tier3Zoom)
  })

  it('正常配置不动', () => {
    const store: Record<string, unknown> = { imageTier2Zoom: 0.5, imageTier3Zoom: 0.3 }
    expect(repairLegacyTierZooms('image', (k) => store[k], (k, v) => (store[k] = v))).toBe(false)
    expect(store.imageTier2Zoom).toBe(0.5)
  })
})
