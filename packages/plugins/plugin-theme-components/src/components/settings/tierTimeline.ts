/**
 * 设置页「画布显示档位」的纯逻辑。
 *
 * 只读现有设置 key，不另存一份状态：
 * - 低档尺寸  = Tier3Width / Tier3Height
 * - 中档尺寸  = Tier2Width / Tier2Height
 * - 高档尺寸  = DisplayMaxSide
 * - 中档阈值  = Tier3Zoom（低于它进入低档）
 * - 高档阈值  = Tier2Zoom（低于它进入中档）
 * - 质量      = ThumbQuality（三档共用）
 */
export type TierTimelineId = 'low' | 'mid' | 'high'
export type TierTimelineTone = 'info' | 'warn' | 'accent'

export interface TierTimelineTier {
  id: TierTimelineId
  name: string
  short: string
  /** 画布显示的最大边；null = 直接用原生尺寸（视频第一档） */
  maxSide: number | null
  /** 是否直接使用原始画面，不额外缩放 */
  native: boolean
  /** 这一档开始生效的缩放值 */
  threshold: number
  tone: TierTimelineTone
}

export interface TierTimelineModel {
  minZoom: number
  maxZoom: number
  quality: number
  midThreshold: number
  highThreshold: number
  tiers: Record<TierTimelineId, TierTimelineTier>
  order: TierTimelineId[]
}

/** 只保留夹阈值需要的四个数，加载态 / 可视化分档也能复用。 */
export interface TierThresholdBounds {
  minZoom: number
  maxZoom: number
  midThreshold: number
  highThreshold: number
}

const MIN_ZOOM_FLOOR = 0.05
const MIN_ZOOM_CEIL = 0.95
const MAX_ZOOM = 3
const MAX_THRESHOLD = 2.95
const DEFAULT_MIN_ZOOM = 0.2
const DEFAULT_LOW_SIDE = 160
const DEFAULT_MID_SIDE = 512
const DEFAULT_HIGH_SIDE = 1080
const DEFAULT_MID_THRESHOLD = 0.3
const DEFAULT_HIGH_THRESHOLD = 0.45
const DEFAULT_QUALITY = 80

function num(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function side(value: unknown, fallback: number, min: number): number {
  return clamp(Math.round(num(value, fallback)), min, 4096)
}

function isLegacyBadTierZooms(mid: number, high: number): boolean {
  return mid >= 1.9 && high >= 1.9
}

function normalizeThresholds(rawMid: number, rawHigh: number, minZoom: number): { mid: number; high: number } {
  // 旧版本把两个阈值都写成 2，设置页会出现两个三角形叠在一起。
  // 这里只做“显示层”修复；真正写回由 Task 2 的 repairLegacyTierZooms 负责。
  if (isLegacyBadTierZooms(rawMid, rawHigh)) {
    return {
      mid: Math.max(minZoom + 0.01, DEFAULT_MID_THRESHOLD),
      high: Math.max(minZoom + 0.02, DEFAULT_HIGH_THRESHOLD),
    }
  }

  const mid = clamp(rawMid, minZoom + 0.01, MAX_THRESHOLD - 0.01)
  const high = clamp(Math.max(rawHigh, mid + 0.01), mid + 0.01, MAX_THRESHOLD)
  return { mid, high }
}

export function tierTimelineModel(
  prefix: string,
  get: (key: string) => unknown,
  minZoomValue: unknown = DEFAULT_MIN_ZOOM,
): TierTimelineModel {
  const minZoom = clamp(num(minZoomValue, DEFAULT_MIN_ZOOM), MIN_ZOOM_FLOOR, MIN_ZOOM_CEIL)
  const rawMid = num(get(prefix + 'Tier3Zoom'), DEFAULT_MID_THRESHOLD)
  const rawHigh = num(get(prefix + 'Tier2Zoom'), DEFAULT_HIGH_THRESHOLD)
  const { mid, high } = normalizeThresholds(rawMid, rawHigh, minZoom)
  const video = prefix === 'video'

  const nativeHigh = video

  const tiers: Record<TierTimelineId, TierTimelineTier> = {
    low: {
      id: 'low',
      name: video ? '低清帧' : '低清档',
      short: '低清',
      maxSide: side(get(prefix + 'Tier3Width'), DEFAULT_LOW_SIDE, 16),
      native: false,
      threshold: minZoom,
      tone: 'info',
    },
    mid: {
      id: 'mid',
      name: video ? '中清帧' : '中清档',
      short: '中清',
      maxSide: side(get(prefix + 'Tier2Width'), DEFAULT_MID_SIDE, 32),
      native: false,
      threshold: mid,
      tone: 'warn',
    },
    high: {
      id: 'high',
      name: video ? '原生帧' : '高清档',
      short: video ? '原生' : '高清',
      maxSide: nativeHigh ? null : side(get(prefix + 'DisplayMaxSide'), DEFAULT_HIGH_SIDE, 256),
      native: nativeHigh,
      threshold: high,
      tone: 'accent',
    },
  }

  return {
    minZoom,
    maxZoom: MAX_ZOOM,
    quality: clamp(Math.round(num(get(prefix + 'ThumbQuality'), DEFAULT_QUALITY)), 1, 100),
    midThreshold: mid,
    highThreshold: high,
    tiers,
    order: ['low', 'mid', 'high'],
  }
}

export function tierRange(model: TierTimelineModel, id: TierTimelineId): [number, number] {
  if (id === 'low') return [model.minZoom, model.midThreshold]
  if (id === 'mid') return [model.midThreshold, model.highThreshold]
  return [model.highThreshold, model.maxZoom]
}

export function tierAtZoom(model: TierTimelineModel, zoom: number): TierTimelineId {
  if (zoom < model.midThreshold) return 'low'
  if (zoom < model.highThreshold) return 'mid'
  return 'high'
}

/** 对数刻度：0.2 → 3.0 在视觉上拉开，低倍率区间不至于挤成一条线。 */
export function zoomToPercent(zoom: number, minZoom: number, maxZoom: number): number {
  const min = Math.log(minZoom)
  const max = Math.log(maxZoom)
  return clamp(((Math.log(zoom) - min) / (max - min)) * 100, 0, 100)
}

export function percentToZoom(percent: number, minZoom: number, maxZoom: number): number {
  const min = Math.log(minZoom)
  const max = Math.log(maxZoom)
  return Math.exp(min + (clamp(percent, 0, 100) / 100) * (max - min))
}

export function formatZoom(value: number): string {
  return value.toFixed(2) + '×'
}

export function memoryMb(maxSide: number): number {
  return (maxSide * maxSide * 4) / 1024 / 1024
}

export function tierThresholdKey(prefix: string, id: TierTimelineId): string | null {
  if (id === 'mid') return prefix + 'Tier3Zoom'
  if (id === 'high') return prefix + 'Tier2Zoom'
  return null
}

/** 改一档的最大边时，写回哪几个 key。 */
export function tierSidePatch(prefix: string, id: TierTimelineId, maxSide: number): Record<string, number> {
  if (prefix === 'video' && id === 'high') return {}
  const value = clamp(Math.round(maxSide), 16, 4096)
  if (id === 'low') return { [prefix + 'Tier3Width']: value, [prefix + 'Tier3Height']: value }
  if (id === 'mid') return { [prefix + 'Tier2Width']: value, [prefix + 'Tier2Height']: value }
  return { [prefix + 'DisplayMaxSide']: value }
}

export function tierQualityKey(prefix: string): string {
  return prefix + 'ThumbQuality'
}

/** 「恢复默认」要写的全部键；图片有高清档尺寸，视频第一档是原生帧所以没有。 */
export function tierResetValues(prefix: string): Array<[string, number]> {
  const values: Array<[string, number]> = [
    [prefix + 'Tier3Width', DEFAULT_LOW_SIDE],
    [prefix + 'Tier3Height', DEFAULT_LOW_SIDE],
    [prefix + 'Tier2Width', DEFAULT_MID_SIDE],
    [prefix + 'Tier2Height', DEFAULT_MID_SIDE],
    [prefix + 'Tier3Zoom', DEFAULT_MID_THRESHOLD],
    [prefix + 'Tier2Zoom', DEFAULT_HIGH_THRESHOLD],
    [tierQualityKey(prefix), DEFAULT_QUALITY],
  ]
  if (prefix === 'image') values.push([prefix + 'DisplayMaxSide', DEFAULT_HIGH_SIDE])
  return values
}

/** 阈值夹在相邻档位之间，避免两个手柄重叠或穿过彼此。 */
export function clampTierThreshold(
  id: TierTimelineId,
  value: number,
  current: TierThresholdBounds,
): number {
  if (id === 'mid') {
    return round2(Math.min(current.highThreshold - 0.01, Math.max(current.minZoom + 0.01, value)))
  }
  if (id === 'high') {
    return round2(Math.min(current.maxZoom - 0.05, Math.max(current.midThreshold + 0.01, value)))
  }
  return current.minZoom
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100
}

export function firstOf(value: number | number[] | undefined): number {
  if (Array.isArray(value)) return value[0] ?? 0
  return typeof value === 'number' ? value : 0
}
