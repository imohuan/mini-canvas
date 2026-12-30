/**
 * videoThumbTier —— 视频节点的档位配置预设（通用规则在 @plume-canvas/media-thumb）。
 *
 * 通用部分（阈值判定、坏值回落、设置字段、minZoom 兜底、三档目标框）都住在
 * `@plume-canvas/media-thumb` 的 tiers 模块；这里只保留视频节点的差异：
 * - 视频**三档都是帧图**（1 对 3）：第 1 档 = 定格那一帧的原生尺寸，也要真的生成一张帧图；
 * - 设置字段文案用「帧图 / 原生帧」，且没有「第一档显示最大边」（视频没有显示变体）。
 */
import {
  readThumbTierConfig,
  resolveThumbTier,
  resolveThumbTierConfig,
  thumbTargetFor,
  thumbTierFields as thumbTierFieldsGeneric,
  thumbTierKeys as thumbTierKeysGeneric,
  type ThumbTierConfig,
  type ThumbTier,
  type ThumbTierFieldDef,
} from '@plume-canvas/media-thumb'

export type VideoThumbTier = ThumbTier
export type VideoThumbTierConfig = ThumbTierConfig
export type VideoThumbTierFieldDef = ThumbTierFieldDef

/** 默认值：视频帧通常比图片缩略图大一点才看得清，所以尺寸与图片那套独立 */
export const DEFAULT_VIDEO_THUMB_TIERS: VideoThumbTierConfig = Object.freeze({
  tier2Zoom: 0.45,
  tier2Width: 512,
  tier2Height: 512,
  // 与图片插件同口径：必须明显高于画布默认最小缩放 0.2，否则这一档够不着
  tier3Zoom: 0.3,
  tier3Width: 160,
  tier3Height: 160,
  quality: 0.8,
})

/** 从「按 key 取值」的读取器解析配置（每项各自回落） */
export function resolveVideoThumbTiers(prefix: string, get: (key: string) => unknown): VideoThumbTierConfig {
  return resolveThumbTierConfig(prefix, get, DEFAULT_VIDEO_THUMB_TIERS)
}

/** 从宿主服务表读配置（没有 settings 服务时整体回落默认） */
export function readVideoThumbTiers(
  prefix: string,
  ctx: { get<T = unknown>(name: string): T } | undefined,
): VideoThumbTierConfig {
  return readThumbTierConfig(prefix, ctx, DEFAULT_VIDEO_THUMB_TIERS)
}

/**
 * 当前缩放该用哪一档。
 *
 * zoom 非法按第 1 档（宁可正常显示原生帧）；minZoom 兜底保证「缩到画布最小必定进第 3 档」。
 */
export function resolveVideoThumbTier(
  zoom: unknown,
  cfg: VideoThumbTierConfig = DEFAULT_VIDEO_THUMB_TIERS,
  minZoom?: unknown,
): VideoThumbTier {
  return resolveThumbTier(zoom, cfg, minZoom)
}

/**
 * 该档的目标框。
 *
 * 视频的第 1 档也要真的生成一张帧图（不播放时页面里没有 video 元素），
 * 所以第 1 档给的是**定格那一帧的原生尺寸**（fitIntoBox 不会放大）。
 */
export function videoThumbTargetFor(
  tier: VideoThumbTier,
  cfg: VideoThumbTierConfig = DEFAULT_VIDEO_THUMB_TIERS,
  sourceSize: { width: number; height: number } = { width: 0, height: 0 },
): { width: number; height: number } {
  const box = { width: sourceSize.width, height: sourceSize.height }
  return thumbTargetFor(tier, cfg, box) ?? box
}

const FIELD_OPTIONS = {
  tierNoun: '帧图',
  firstTierName: '原生帧',
  qualityLabel: '帧图清晰度',
  qualityDescription: '预览帧图的编码质量（1-100）。数字大更清楚、内存占用更大。与尺寸是两件事。',
} as const

/** 设定字段（与图片插件同款，前缀与分组不同） */
export function videoThumbTierFields(
  prefix: string,
  group: string,
  labelPrefix = '',
): Record<string, VideoThumbTierFieldDef> {
  return thumbTierFieldsGeneric(DEFAULT_VIDEO_THUMB_TIERS, {
    ...FIELD_OPTIONS,
    prefix,
    group,
    labelPrefix,
  })
}

/** 本插件的全部档位设置键 */
export function videoThumbTierKeys(prefix: string): string[] {
  return thumbTierKeysGeneric(prefix, false)
}
