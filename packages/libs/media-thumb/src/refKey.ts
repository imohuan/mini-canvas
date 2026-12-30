/**
 * refKey —— 缩略图 / 帧图的「源标识 + 引用名」通用规则（纯逻辑：零 Vue / 零 DOM）。
 *
 * 名字要「可推算」：生成缩略图很贵，名字能算出来就能先问资源库「这个名字存在吗」。
 * 名字里必须编进**所有影响内容的参数**（调用方拼好 param 传进来）。
 *
 * 差异全部参数化：
 * - 长度上限（图片 120；视频走云端槽位上限 64）；
 * - 超长时是否用短哈希替换源名再试（视频有，图片没有）；
 * - 允许字符集固定为 `[A-Za-z0-9_-]`（服务端槽位校验要求，且要能进 URL 路径与存储键）。
 */

/** 允许的字符集：不收点号（服务端槽位只收 [A-Za-z0-9_-]，点号会让请求 400） */
const UNSAFE_NAME = /[^A-Za-z0-9_-]/g
/** 源文件名允许点号（扩展名） */
const UNSAFE_SOURCE_TAIL = /[^A-Za-z0-9_.-]/g

/** 源文件名尾巴的长度上限；超过就退化成哈希 */
export const DEFAULT_MAX_SOURCE_TAIL = 64

/** FNV-1a 32 位（确定性、够短；只用来做「同一源同名」的标识，不做安全用途） */
export function hash32(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * 源标识：从源地址里取一个短而稳的指纹。
 *
 * 优先取文件名（画布资源名本身就是内容哈希，天然稳定且短）；
 * 取不到（外链、dataURL、本地 res- 引用）就用 FNV-1a 的 16 进制 ——
 * **必须是确定性的**，否则同一个源每次算出不同名字，命中率就等于零。
 */
export function sourceKeyOf(src: string, maxTailLength = DEFAULT_MAX_SOURCE_TAIL): string {
  const cleaned = (typeof src === 'string' ? src : '').split('?')[0].split('#')[0]
  const tail = cleaned.split('/').pop() ?? ''
  const plain = tail.replace(UNSAFE_SOURCE_TAIL, '')
  if (plain && plain.length <= maxTailLength) return plain
  return hash32(cleaned || 'empty')
}

export interface MediaRefOptions {
  /** 名字总长上限；超长按 fallbackToShortHash 处理 */
  maxLength: number
  /** 超长时用「源标识的 8 位哈希」替换源名再试一次（仍超长 → undefined） */
  fallbackToShortHash?: boolean
}

/**
 * 拼一个引用名。
 * @returns 名字；参数缺失或总长超限 → undefined（调用方按「不缓存、直接生成」处理）
 */
export function makeMediaRef(
  prefix: string,
  src: string,
  param: string,
  options: MediaRefOptions,
): string | undefined {
  const srcKey = sourceKeyOf(src)
  const cleanParam = String(param ?? '').replace(UNSAFE_NAME, '')
  if (!srcKey || !cleanParam) return undefined
  const name = (prefix + '-' + srcKey + '-' + cleanParam).replace(UNSAFE_NAME, '-')
  if (name.length <= options.maxLength) return name
  if (!options.fallbackToShortHash) return undefined
  // 源名太长（长文件名 / 外链）→ 用 8 位确定性哈希代替源名；仍是「同一源同名」。
  const short = (prefix + '-' + hash32(srcKey) + '-' + cleanParam).replace(UNSAFE_NAME, '-')
  return short.length <= options.maxLength ? short : undefined
}

/**
 * 一档缩略图的参数串：**档位 + 目标尺寸 + 质量**。
 *
 * 三者缺一不可（改了宽高/质量而名字不变会一直命中旧图）。
 * 尺寸为 0/非法时按 0 记，调用方本来就只在尺寸有效时才生成。
 */
export function thumbSizeQualityParam(
  tier: number,
  width: number,
  height: number,
  quality: number,
): string {
  const w = Number.isFinite(width) && width > 0 ? Math.round(width) : 0
  const h = Number.isFinite(height) && height > 0 ? Math.round(height) : 0
  const q = Number.isFinite(quality) && quality > 0 ? Math.round(quality * 100) : 0
  return 't' + tier + 'w' + w + 'h' + h + 'q' + q
}
