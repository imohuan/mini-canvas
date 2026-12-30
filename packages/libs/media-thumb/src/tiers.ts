/**
 * tiers —— 「缩放档位 ⇄ 目标尺寸」与设置字段的通用规则（纯逻辑：零 Vue / 零 DOM）。
 *
 * 以前图片插件（thumbTier）与视频插件（videoThumbTier）各写一份几乎相同的实现：
 * 档位阈值、配置回落、设置字段、minZoom 兜底全部重复，还曾经各自漂移。
 * 收进这里后，两者的差异全部由调用方传入的 defaults / options 决定 ——
 * 本文件不认识「图片」「视频」：
 * - 配置默认值里有没有 `displayMaxSide` 决定是否解析/生成「第一档显示最大边」；
 * - 第二档描述里的名词、第一档称呼、质量字段文案由 options 给。
 */

export type ThumbTier = 1 | 2 | 3

/** 通用档位配置（第 2/3 档阈值 + 目标框 + 编码质量） */
export interface ThumbTierConfig {
  tier2Zoom: number
  tier2Width: number
  tier2Height: number
  tier3Zoom: number
  tier3Width: number
  tier3Height: number
  /** 编码质量 0-1（canvas.toBlob 的 quality） */
  quality: number
}

/** 带「第一档显示最大边」的配置（画布显示图用显示变体时） */
export interface DisplayThumbTierConfig extends ThumbTierConfig {
  /** 第一档（画布显示图）的最大边；原图不受影响 */
  displayMaxSide: number
}

function hasDisplayMaxSide<C extends ThumbTierConfig>(cfg: C): cfg is C & DisplayThumbTierConfig {
  return typeof (cfg as Partial<DisplayThumbTierConfig>).displayMaxSide === 'number'
}

/** 只认有限正数；否则回落 fallback */
function numOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

const MIN_ZOOM = 0.01
const MAX_TIER_SIDE = 4096

/**
 * 从「按 key 取值」的读取器解析配置（每一项各自独立回落，一项坏掉不连累其它项）。
 *
 * 默认值由调用方给；如果 defaults 里带 `displayMaxSide`，一并读取 `DisplayMaxSide`。
 */
export function resolveThumbTierConfig<C extends ThumbTierConfig>(
  prefix: string,
  get: (key: string) => unknown,
  defaults: C,
): C {
  const d = defaults
  const clampSide = (v: unknown, fallback: number): number =>
    Math.min(MAX_TIER_SIDE, Math.max(1, Math.round(numOr(v, fallback))))
  const tier2Zoom = Math.max(MIN_ZOOM, numOr(get(prefix + 'Tier2Zoom'), d.tier2Zoom))
  const tier3Zoom = Math.max(MIN_ZOOM, numOr(get(prefix + 'Tier3Zoom'), d.tier3Zoom))
  const base: ThumbTierConfig = {
    tier2Zoom,
    tier3Zoom: Math.min(tier3Zoom, tier2Zoom),
    tier2Width: clampSide(get(prefix + 'Tier2Width'), d.tier2Width),
    tier2Height: clampSide(get(prefix + 'Tier2Height'), d.tier2Height),
    tier3Width: clampSide(get(prefix + 'Tier3Width'), d.tier3Width),
    tier3Height: clampSide(get(prefix + 'Tier3Height'), d.tier3Height),
    quality: Math.min(1, Math.max(0.1, numOr(get(prefix + 'ThumbQuality'), d.quality * 100) / 100)),
  }
  if (hasDisplayMaxSide(d)) {
    return {
      ...base,
      displayMaxSide: Math.min(
        4096,
        Math.max(256, Math.round(numOr(get(prefix + 'DisplayMaxSide'), d.displayMaxSide))),
      ),
    } as unknown as C
  }
  return base as unknown as C
}

/** 从宿主服务表读配置（没有 settings 服务时整体回落默认，不抛错） */
export function readThumbTierConfig<C extends ThumbTierConfig>(
  prefix: string,
  ctx: { get<T = unknown>(name: string): T } | undefined,
  defaults: C,
): C {
  const settings = ctx?.get<{ get(key: string): unknown } | undefined>('settings')
  if (!settings || typeof settings.get !== 'function') return { ...defaults }
  return resolveThumbTierConfig(prefix, (key) => settings.get(key), defaults)
}

/**
 * 当前缩放该用哪一档。
 *
 * zoom 非法（NaN / Infinity / 缺失）时按第 1 档处理：宁可正常显示原图/原生帧，
 * 也不要因为一个坏数值把画面变成糊图。
 * minZoom 兜底保证「缩到画布最小必定进第三档」（与配置无关）。
 */
export function resolveThumbTier(
  zoom: unknown,
  cfg: ThumbTierConfig,
  minZoom?: unknown,
): ThumbTier {
  if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom <= 0) return 1
  if (typeof minZoom === 'number' && Number.isFinite(minZoom) && minZoom > 0 && zoom <= minZoom + 1e-6) return 3
  if (zoom < cfg.tier3Zoom) return 3
  if (zoom < cfg.tier2Zoom) return 2
  return 1
}

/**
 * 该档的目标框。
 *
 * 第 1 档有两种口径，由调用方决定：
 * - 不传 `firstTierBox`：用配置里的 `displayMaxSide` 当框（图片的画布显示变体）；没有该字段返回 null；
 * - 传 `firstTierBox`（含显式 null）：用调用方给的框（视频的原生帧尺寸 / 跳过生成）。
 * 第 2/3 档恒为配置里的目标框。
 */
export function thumbTargetFor(
  tier: ThumbTier,
  cfg: ThumbTierConfig,
  firstTierBox?: { width: number; height: number } | null,
): { width: number; height: number } | null {
  if (tier === 3) return { width: cfg.tier3Width, height: cfg.tier3Height }
  if (tier === 2) return { width: cfg.tier2Width, height: cfg.tier2Height }
  if (firstTierBox !== undefined) return firstTierBox
  if (hasDisplayMaxSide(cfg)) return { width: cfg.displayMaxSide, height: cfg.displayMaxSide }
  return null
}

/**
 * 修复历史版本留下的坏阈值（用户实测出现过 2 / 2，导致正常缩放永远进第三档）。
 *
 * 只在明显异常（>= 1.9）时写回 defaults 里的阈值；一般配置一律不动。
 */
export function repairLegacyTierZooms(
  prefix: string,
  get: (key: string) => unknown,
  set: (key: string, value: number) => void,
  defaults: Pick<ThumbTierConfig, 'tier2Zoom' | 'tier3Zoom'>,
): boolean {
  const tier2 = Number(get(prefix + 'Tier2Zoom'))
  const tier3 = Number(get(prefix + 'Tier3Zoom'))
  if (!(tier2 >= 1.9 || tier3 >= 1.9)) return false
  set(prefix + 'Tier2Zoom', defaults.tier2Zoom)
  set(prefix + 'Tier3Zoom', defaults.tier3Zoom)
  return true
}

/** 一条设置字段（内核 SettingSchema 用到的那几项） */
export interface ThumbTierFieldDef {
  type: 'number'
  default: number
  min: number
  max: number
  step: number
  label: string
  group: string
  description: string
}

/** 生成设置字段时的文案参数（把「缩略图 / 帧图」「原图 / 原生帧」交给调用方） */
export interface ThumbTierFieldOptions {
  prefix: string
  group: string
  labelPrefix?: string
  /** 第二/三档显示物的名词（如「缩略图」「帧图」） */
  tierNoun: string
  /** 第一档的称呼（如「原图」「原生帧」） */
  firstTierName: string
  /** 质量字段的标签 */
  qualityLabel: string
  /** 质量字段的说明 */
  qualityDescription: string
}

/**
 * 生成本插件的一组设置字段（默认 7 项；defaults 带 displayMaxSide 时多一项「第一档显示最大边」）。
 *
 * 键名必须带前缀：settings 是**全局同一张表、先声明者独占**，
 * 叫 `tier2Zoom` 这种通用名会跟别的插件抢同一个键（撞名会被静默跳过）。
 */
export function thumbTierFields<C extends ThumbTierConfig>(
  defaults: C,
  opts: ThumbTierFieldOptions,
): Record<string, ThumbTierFieldDef> {
  const { prefix, group } = opts
  const l = opts.labelPrefix ?? ''
  const noun = opts.tierNoun
  const fields: Record<string, ThumbTierFieldDef> = {
    [prefix + 'Tier2Zoom']: {
      type: 'number',
      default: defaults.tier2Zoom,
      min: 0.05,
      max: 2,
      step: 0.05,
      label: l + '第二档缩放阈值',
      group,
      description: `画布缩到该值以下时改用第二档${noun}（更省解码）。不小于该值时用${l || opts.firstTierName}。`,
    },
    [prefix + 'Tier2Width']: {
      type: 'number',
      default: defaults.tier2Width,
      min: 32,
      max: 4096,
      step: 16,
      label: l + '第二档宽度',
      group,
      description: `第二档${noun}的最大宽度（px；等比缩放，不拉伸、不裁切）。`,
    },
    [prefix + 'Tier2Height']: {
      type: 'number',
      default: defaults.tier2Height,
      min: 32,
      max: 4096,
      step: 16,
      label: l + '第二档高度',
      group,
      description: `第二档${noun}的最大高度（px）。`,
    },
    [prefix + 'Tier3Zoom']: {
      type: 'number',
      default: defaults.tier3Zoom,
      min: 0.05,
      max: 2,
      step: 0.05,
      label: l + '第三档缩放阈值',
      group,
      description:
        `画布缩到该值以下时改用第三档${noun}（最小、最省）。不超过第二档阈值。` +
        '★ 建议**高于**画布的最小缩放（「常规/画布」里的「最小缩放」），否则这一档平时够不着' +
        '（缩到画布最小时仍会进入第三档，这是兜底）。',
    },
    [prefix + 'Tier3Width']: {
      type: 'number',
      default: defaults.tier3Width,
      min: 16,
      max: 4096,
      step: 16,
      label: l + '第三档宽度',
      group,
      description: `第三档${noun}的最大宽度（px）。`,
    },
    [prefix + 'Tier3Height']: {
      type: 'number',
      default: defaults.tier3Height,
      min: 16,
      max: 4096,
      step: 16,
      label: l + '第三档高度',
      group,
      description: `第三档${noun}的最大高度（px）。`,
    },
  }
  if (hasDisplayMaxSide(defaults)) {
    fields[prefix + 'DisplayMaxSide'] = {
      type: 'number',
      default: defaults.displayMaxSide,
      min: 256,
      max: 4096,
      step: 16,
      label: l + '第一档显示最大边',
      group,
      description: '正常浏览时画布显示图的最大边（px）。只影响画布显示，原图、编辑、裁剪和导出不变。',
    }
  }
  fields[prefix + 'ThumbQuality'] = {
    type: 'number',
    default: Math.round(defaults.quality * 100),
    min: 1,
    max: 100,
    step: 1,
    label: l + opts.qualityLabel,
    group,
    description: opts.qualityDescription,
  }
  return fields
}

/** 本插件的全部档位设置键（订阅 settings 变更时按它过滤） */
export function thumbTierKeys(prefix: string, includeDisplayMaxSide = false): string[] {
  return [
    prefix + 'Tier2Zoom',
    prefix + 'Tier2Width',
    prefix + 'Tier2Height',
    prefix + 'Tier3Zoom',
    prefix + 'Tier3Width',
    prefix + 'Tier3Height',
    ...(includeDisplayMaxSide ? [prefix + 'DisplayMaxSide'] : []),
    prefix + 'ThumbQuality',
  ]
}
