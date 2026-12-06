/**
 * 设置页「画布显示档位」时间轴的纯逻辑。
 *
 * 关键点：
 * - 三档顺序固定：低清（画布最小缩放开始）→ 中清 → 高清。
 * - 旧版本把两个阈值都写成 2 时，设置页不能出现两个叠在一起的手柄。
 * - 写回时只动现有 settings key，不新增存储。
 */
import { describe, expect, it } from 'vitest'
import {
  formatZoom,
  memoryMb,
  percentToZoom,
  tierAtZoom,
  tierQualityKey,
  tierRange,
  tierSidePatch,
  tierThresholdKey,
  tierTimelineModel,
  zoomToPercent,
} from '../tierTimeline'

function read(store: Record<string, unknown>) {
  return (key: string) => store[key]
}

describe('档位时间轴模型', () => {
  it('默认值：160 → 512 → 1080，起点用画布最小缩放', () => {
    const model = tierTimelineModel('image', read({}), 0.2)
    expect(model.order).toEqual(['low', 'mid', 'high'])
    expect(model.tiers.low.maxSide).toBe(160)
    expect(model.tiers.mid.maxSide).toBe(512)
    expect(model.tiers.high.maxSide).toBe(1080)
    expect(model.tiers.low.threshold).toBe(0.2)
    expect(model.midThreshold).toBe(0.3)
    expect(model.highThreshold).toBe(0.45)
    expect(model.quality).toBe(80)
  })

  it('区间首尾相接，不重叠也不留空', () => {
    const model = tierTimelineModel('image', read({}), 0.2)
    expect(tierRange(model, 'low')).toEqual([model.minZoom, model.midThreshold])
    expect(tierRange(model, 'mid')).toEqual([model.midThreshold, model.highThreshold])
    expect(tierRange(model, 'high')).toEqual([model.highThreshold, model.maxZoom])
    expect(tierRange(model, 'low')[1]).toBe(tierRange(model, 'mid')[0])
    expect(tierRange(model, 'mid')[1]).toBe(tierRange(model, 'high')[0])
  })

  it('旧配置两个阈值都是 2：显示层修成不重叠的默认值', () => {
    const model = tierTimelineModel('image', read({ imageTier3Zoom: 2, imageTier2Zoom: 2 }), 0.2)
    expect(model.midThreshold).toBeLessThan(model.highThreshold)
    expect(model.midThreshold).toBe(0.3)
    expect(model.highThreshold).toBe(0.45)
  })

  it('阈值顺序写反时按中档不大于高档收敛', () => {
    const model = tierTimelineModel('image', read({ imageTier3Zoom: 0.8, imageTier2Zoom: 0.4 }), 0.2)
    expect(model.midThreshold).toBeLessThan(model.highThreshold)
    expect(model.midThreshold).toBe(0.8)
    expect(model.highThreshold).toBeGreaterThan(0.8)
  })

  it('画布缩放到哪一档是纯函数', () => {
    const model = tierTimelineModel('image', read({}), 0.2)
    expect(tierAtZoom(model, 0.2)).toBe('low')
    expect(tierAtZoom(model, 0.29)).toBe('low')
    expect(tierAtZoom(model, 0.3)).toBe('mid')
    expect(tierAtZoom(model, 0.44)).toBe('mid')
    expect(tierAtZoom(model, 0.45)).toBe('high')
    expect(tierAtZoom(model, 3)).toBe('high')
  })

  it('视频前缀读数不串到图片，第一档是原生帧', () => {
    const model = tierTimelineModel(
      'video',
      read({
        videoTier3Width: 320,
        imageTier3Width: 96,
        videoTier2Width: 800,
        videoDisplayMaxSide: 1440,
      }),
      0.2,
    )
    expect(model.tiers.low.maxSide).toBe(320)
    expect(model.tiers.mid.maxSide).toBe(800)
    expect(model.tiers.high.maxSide).toBeNull()
    expect(model.tiers.high.native).toBe(true)
  })
})

describe('写回 key', () => {
  it('改最大边时写宽高两个 key（高清只写一个）', () => {
    expect(tierSidePatch('image', 'low', 200)).toEqual({
      imageTier3Width: 200,
      imageTier3Height: 200,
    })
    expect(tierSidePatch('image', 'mid', 640)).toEqual({
      imageTier2Width: 640,
      imageTier2Height: 640,
    })
    expect(tierSidePatch('image', 'high', 1440)).toEqual({ imageDisplayMaxSide: 1440 })
  })

  it('最大边夹在 16–4096', () => {
    expect(tierSidePatch('image', 'low', 1)).toEqual({
      imageTier3Width: 16,
      imageTier3Height: 16,
    })
    expect(tierSidePatch('image', 'high', 99999)).toEqual({ imageDisplayMaxSide: 4096 })
  })

  it('阈值与质量只写现有 key，低档没有阈值 key', () => {
    expect(tierThresholdKey('image', 'low')).toBeNull()
    expect(tierThresholdKey('image', 'mid')).toBe('imageTier3Zoom')
    expect(tierThresholdKey('image', 'high')).toBe('imageTier2Zoom')
    expect(tierQualityKey('video')).toBe('videoThumbQuality')
  })
})

describe('显示换算', () => {
  it('对数刻度可往返', () => {
    for (const zoom of [0.2, 0.3, 0.75, 1, 2, 3]) {
      expect(percentToZoom(zoomToPercent(zoom, 0.2, 3), 0.2, 3)).toBeCloseTo(zoom, 6)
    }
  })

  it('缩放与内存文案稳定', () => {
    expect(formatZoom(0.45)).toBe('0.45×')
    expect(memoryMb(512)).toBeCloseTo(1, 0)
  })
})
