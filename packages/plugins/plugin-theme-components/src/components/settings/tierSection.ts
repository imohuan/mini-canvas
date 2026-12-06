/**
 * 四套分档设置的菜单切片：图片 / 视频 / 可视化节点 / 加载态。
 *
 * 图片和视频的 Config 都把字段挂在同一个 group「节点/缩略图」里，
 * 菜单层用两个 section 收同一 group，再按字段前缀切片；
 * 可视化和加载态则只把各自的档位字段挑出来，同节里的普通配置继续显示。
 * 持久化 key 一律不变。
 */
import type { SettingEntry } from '@plume-canvas/canvas-render'

export const TIER_FIELD_KEYS = [
  'Tier2Zoom',
  'Tier2Width',
  'Tier2Height',
  'Tier3Zoom',
  'Tier3Width',
  'Tier3Height',
  'DisplayMaxSide',
  'ThumbQuality',
] as const

/** 设置皮 provide 的分档预览件 / 切片规则名；自绘页按同一名取。 */
export const SETTINGS_TIER_PREVIEW = 'settingsTierPreview'
export const SETTINGS_TIER_SPEC = 'settingsTierSpec'

export type TierPrefix = 'image' | 'video'
export type TierEditorKind = 'media' | 'raster' | 'loading'

export interface TierSectionSpec {
  /** 用哪套编辑器：媒体（图片/视频）、可视化节点、加载态 */
  kind: TierEditorKind
  /** 只有媒体档有字段前缀 */
  prefix?: TierPrefix
  title: string
  /** 编辑器上方的说明 */
  description: string
  /** 编辑器会接管的字段：这些字段不再让默认字段渲染器重复画一遍 */
  hiddenKeys: readonly string[]
}

const IMAGE_TIER_KEYS = TIER_FIELD_KEYS.map((suffix) => 'image' + suffix)
const VIDEO_TIER_KEYS = TIER_FIELD_KEYS.map((suffix) => 'video' + suffix)

/** 可视化节点的渲染分档字段（plugin-node-ui 的 uiNodeRaster*） */
export const RASTER_TIER_FIELD_KEYS = [
  'uiNodeRasterTier1Scale',
  'uiNodeRasterTier2Zoom',
  'uiNodeRasterTier2Scale',
  'uiNodeRasterTier3Zoom',
  'uiNodeRasterTier3Scale',
] as const

/** 加载态分档字段（plugin-theme-canvas 的 nodeLoading*） */
export const LOADING_TIER_FIELD_KEYS = [
  'nodeLoadingTier2Zoom',
  'nodeLoadingTier3Zoom',
] as const

const SPECS: Readonly<Record<string, TierSectionSpec>> = {
  'section/canvas/node/image-tiers': {
    kind: 'media',
    prefix: 'image',
    title: '图片分档',
    description: '按画布缩放自动切换显示尺寸；原图始终保留，编辑、裁剪、导出不受影响。',
    hiddenKeys: IMAGE_TIER_KEYS,
  },
  'section/canvas/node/video-tiers': {
    kind: 'media',
    prefix: 'video',
    title: '视频分档',
    description: '视频节点用三档帧图代替整段视频解码；三档各自有阈值、目标尺寸和清晰度。',
    hiddenKeys: VIDEO_TIER_KEYS,
  },
  'section/canvas/node/content': {
    kind: 'raster',
    title: '可视化节点分档',
    description: '画布缩小时按倍数重绘界面；倍数越大越清楚，也越占内存。',
    hiddenKeys: RASTER_TIER_FIELD_KEYS,
  },
  'section/canvas/node/loading-tiers': {
    kind: 'loading',
    title: '加载态分档',
    description: '画布缩小时自动简化加载动画；只换版式，不生成图片或视频。',
    hiddenKeys: LOADING_TIER_FIELD_KEYS,
  },
}

export function tierSectionSpec(sectionId: string): TierSectionSpec | undefined {
  return SPECS[sectionId]
}

/** 该 section 是否接受这个字段（非分档 section 不筛）。 */
export function tierSectionAllowsField(sectionId: string, fieldKey: string): boolean {
  const spec = tierSectionSpec(sectionId)
  if (!spec) return true
  // 图片 / 视频共用同一个 Config.group，必须只认自己的前缀，避免互相串场。
  if (spec.kind === 'media' && spec.prefix) {
    return TIER_FIELD_KEYS.some((suffix) => fieldKey === spec.prefix + suffix)
  }
  return !spec.hiddenKeys.includes(fieldKey)
}

/** 这个字段是否已经被分档编辑器接管（接管后默认字段渲染器不再重复画）。 */
export function tierSectionConsumesField(sectionId: string, fieldKey: string): boolean {
  const spec = tierSectionSpec(sectionId)
  if (!spec) return false
  if (spec.kind === 'media') {
    // 图片 / 视频两个 section 的所有档位字段都由 TierTimelineSettings 画。
    return TIER_FIELD_KEYS.some(
      (suffix) => fieldKey === 'image' + suffix || fieldKey === 'video' + suffix,
    )
  }
  return spec.hiddenKeys.includes(fieldKey)
}

/** 只保留本 section 对应的字段，并保持原顺序。 */
export function filterTierSectionFields(sectionId: string, fields: SettingEntry[]): SettingEntry[] {
  const spec = tierSectionSpec(sectionId)
  if (!spec) return fields
  return fields.filter((field) => tierSectionAllowsField(sectionId, field.key))
}

export interface TierPreviewRow {
  tier: 1 | 2 | 3
  zoom: number | null
  label: string
  tone: 'original' | 'middle' | 'small'
}

function num(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** 三行预览：第三档 → 第二档 → 第一档（从最省流到原图），和画布缩小的方向一致。 */
export function tierPreviewRows(prefix: TierPrefix, get: (key: string) => unknown): TierPreviewRow[] {
  const tier2Zoom = num(get(prefix + 'Tier2Zoom'), 0.45)
  const tier2Width = Math.round(num(get(prefix + 'Tier2Width'), 512))
  const tier2Height = Math.round(num(get(prefix + 'Tier2Height'), 512))
  const tier3Zoom = Math.min(num(get(prefix + 'Tier3Zoom'), 0.3), tier2Zoom)
  const tier3Width = Math.round(num(get(prefix + 'Tier3Width'), 160))
  const tier3Height = Math.round(num(get(prefix + 'Tier3Height'), 160))
  return [
    {
      tier: 3,
      zoom: tier3Zoom,
      label: '第三档 · ' + tier3Width + ' × ' + tier3Height,
      tone: 'small',
    },
    {
      tier: 2,
      zoom: tier2Zoom,
      label: '第二档 · ' + tier2Width + ' × ' + tier2Height,
      tone: 'middle',
    },
    {
      tier: 1,
      zoom: null,
      label: prefix === 'image' ? '第一档 · 画布显示图' : '第一档 · 原生帧',
      tone: 'original',
    },
  ]
}
