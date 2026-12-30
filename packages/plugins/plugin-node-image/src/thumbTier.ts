/**
 * thumbTier —— 图片节点的档位配置预设（通用规则在 @plume-canvas/media-thumb）。
 *
 * 通用部分（阈值判定、坏值回落、设置字段、minZoom 兜底、三档目标框）都住在
 * `@plume-canvas/media-thumb` 的 tiers 模块；这里只保留图片节点的差异：
 * - 默认配置多一个 `displayMaxSide`（第一档画布显示变体的最大边）；
 * - 第一档目标框取 `displayMaxSide × displayMaxSide`（不走浏览器缩略图生成）；
 * - 设置字段文案用「缩略图 / 原图」，比视频多一项「第一档显示最大边」。
 */
import {
  readThumbTierConfig,
  repairLegacyTierZooms as repairLegacyTierZoomsGeneric,
  resolveThumbTier as resolveThumbTierGeneric,
  resolveThumbTierConfig,
  thumbTargetFor as thumbTargetForGeneric,
  thumbTierFields as thumbTierFieldsGeneric,
  thumbTierKeys as thumbTierKeysGeneric,
  type DisplayThumbTierConfig,
  type ThumbTier,
  type ThumbTierFieldDef,
} from '@plume-canvas/media-thumb'

export type { ThumbTier, ThumbTierFieldDef }
export type ThumbTierConfig = DisplayThumbTierConfig

/**
 * 默认值。尺寸取自实测常识：一屏几十个节点的画布里，卡片实际像素宽度多在 200-400 之间，
 * 第 2 档给 512 的框（缩小一档仍看得清）、第 3 档给 160 的框（只认个大概，解码量最小）。
 */
export const DEFAULT_THUMB_TIERS: ThumbTierConfig = Object.freeze({
  tier2Zoom: 0.45,
  tier2Width: 512,
  tier2Height: 512,
  tier3Zoom: 0.3,
  tier3Width: 160,
  tier3Height: 160,
  displayMaxSide: 1080,
  quality: 0.8,
})

/** 从「按 key 取值」的读取器解析配置（每一项各自独立回落，一项坏掉不连累其它项） */
export function resolveThumbTiers(prefix: string, get: (key: string) => unknown): ThumbTierConfig {
  return resolveThumbTierConfig(prefix, get, DEFAULT_THUMB_TIERS)
}

/** 从宿主服务表读配置（没有 settings 服务时整体回落默认，不抛错） */
export function readThumbTiers(
  prefix: string,
  ctx: { get<T = unknown>(name: string): T } | undefined,
): ThumbTierConfig {
  return readThumbTierConfig(prefix, ctx, DEFAULT_THUMB_TIERS)
}

/**
 * 当前缩放该用哪一档。
 *
 * zoom 非法（NaN / Infinity / 缺失）时按第 1 档处理：宁可正常显示原图，
 * 也不要因为一个坏数值把画面变成糊图。
 */
export function resolveThumbTier(
  zoom: unknown,
  cfg: ThumbTierConfig = DEFAULT_THUMB_TIERS,
  minZoom?: unknown,
): ThumbTier {
  return resolveThumbTierGeneric(zoom, cfg, minZoom)
}

/**
 * 该档的目标框。
 *
 * 图片的第 1 档目标框是 `displayMaxSide × displayMaxSide`（云端显示变体用；
 * 本地暂用原图，不在这里生成缩略图）。
 */
export function thumbTargetFor(
  tier: ThumbTier,
  cfg: ThumbTierConfig = DEFAULT_THUMB_TIERS,
): { width: number; height: number } | null {
  return thumbTargetForGeneric(tier, cfg)
}

/**
 * 修复历史版本留下的坏阈值（用户实测出现过 2 / 2，导致正常缩放永远进第三档）。
 *
 * 只在明显异常（>= 1.9）时写回默认 0.45 / 0.3；一般配置一律不动。
 */
export function repairLegacyTierZooms(
  prefix: string,
  get: (key: string) => unknown,
  set: (key: string, value: number) => void,
): boolean {
  return repairLegacyTierZoomsGeneric(prefix, get, set, DEFAULT_THUMB_TIERS)
}

const FIELD_OPTIONS = {
  tierNoun: '缩略图',
  firstTierName: '原图',
  qualityLabel: '缩略图清晰度',
  qualityDescription:
    '缩略图 / 帧图的编码质量（1-100）。数字大更清楚、内存占用更大。' +
    '清晰度与尺寸是两件事：尺寸决定解码多少像素（影响卡不卡），清晰度决定同等像素下压得多细。',
} as const

/**
 * 生成本插件的一组设置字段（8 项），键名前缀由调用方给。
 *
 * 键名必须带前缀：settings 是**全局同一张表、先声明者独占**，
 * 叫 `tier2Zoom` 这种通用名会跟别的插件抢同一个键（撞名会被静默跳过）。
 */
export function thumbTierFields(
  prefix: string,
  group: string,
  labelPrefix = '',
): Record<string, ThumbTierFieldDef> {
  return thumbTierFieldsGeneric(DEFAULT_THUMB_TIERS, {
    ...FIELD_OPTIONS,
    prefix,
    group,
    labelPrefix,
  })
}

/** 本插件的全部档位设置键（订阅 settings 变更时按它过滤） */
export function thumbTierKeys(prefix: string): string[] {
  return thumbTierKeysGeneric(prefix, true)
}
