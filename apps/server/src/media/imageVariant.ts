/**
 * 画布显示变体：按需把原图缩成小尺寸 WebP。
 *
 * 为什么不在上传时直接改原图：原图还要用于编辑、裁剪、导出和下载。
 * 这里只生成「显示用」的派生字节，原文件始终只读。
 *
 * 安全边界：
 * - 输入像素超过 3 亿直接拒绝；16114×7741（约 1.25 亿）这类大图仍会生成变体。
 * - 解码走 sequentialRead，实测 1.25 亿像素图只占约 66 MB 内存。
 * - 只输出 webp / jpeg / png 三种格式。
 */
import { createHash } from 'node:crypto'
import sharp from 'sharp'

export type VariantFormat = 'webp' | 'jpeg' | 'png'

export interface VariantOptions {
  maxSide: number
  quality: number
  format: VariantFormat
}

export interface VariantResult {
  bytes: Uint8Array<ArrayBuffer>
  mime: string
  width: number
  height: number
}

export interface VariantCacheKeyInput {
  canvasId: string
  sourceName: string
  sourceSize: number
  sourceMtimeMs: number
  maxSide: number
  quality: number
  format: VariantFormat
}

const DEFAULT_MAX_SIDE = 1080
const DEFAULT_QUALITY = 82
const MIN_MAX_SIDE = 256
const MAX_MAX_SIDE = 4096
const MIN_QUALITY = 40
const MAX_QUALITY = 95
export const MAX_INPUT_PIXELS = 300_000_000

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

export function normalizeVariantOptions(query: {
  max?: string
  q?: string
  format?: string
}): VariantOptions {
  const format = query.format === 'jpeg' || query.format === 'png' ? query.format : 'webp'
  return {
    maxSide: clampInt(query.max, DEFAULT_MAX_SIDE, MIN_MAX_SIDE, MAX_MAX_SIDE),
    quality: clampInt(query.q, DEFAULT_QUALITY, MIN_QUALITY, MAX_QUALITY),
    format,
  }
}

export function variantCacheKey(input: VariantCacheKeyInput): string {
  return createHash('sha256')
    .update(
      [
        input.canvasId,
        input.sourceName,
        input.sourceSize,
        Math.round(input.sourceMtimeMs),
        input.maxSide,
        input.quality,
        input.format,
      ].join('\0'),
    )
    .digest('hex')
    .slice(0, 32)
}

export function isWithinInputLimit(width: number, height: number): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return false
  if (width <= 0 || height <= 0) return false
  return width * height <= MAX_INPUT_PIXELS
}

const MIME_BY_FORMAT: Record<VariantFormat, string> = {
  webp: 'image/webp',
  jpeg: 'image/jpeg',
  png: 'image/png',
}

export async function renderImageVariant(
  bytes: Uint8Array,
  opts: VariantOptions,
): Promise<VariantResult | undefined> {
  try {
    const meta = await sharp(bytes, {
      limitInputPixels: MAX_INPUT_PIXELS,
      sequentialRead: true,
    }).metadata()
    if (!meta.width || !meta.height || !isWithinInputLimit(meta.width, meta.height)) return undefined

    let pipeline = sharp(bytes, {
      limitInputPixels: MAX_INPUT_PIXELS,
      sequentialRead: true,
    })
      .rotate()
      .resize({
        width: opts.maxSide,
        height: opts.maxSide,
        fit: 'inside',
        withoutEnlargement: true,
      })

    if (opts.format === 'jpeg') pipeline = pipeline.jpeg({ quality: opts.quality, mozjpeg: true })
    else if (opts.format === 'png') pipeline = pipeline.png({ compressionLevel: 8 })
    else pipeline = pipeline.webp({ quality: opts.quality, alphaQuality: 100, effort: 4 })

    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true })
    const out = new Uint8Array(data.byteLength)
    out.set(data)
    return { bytes: out, mime: MIME_BY_FORMAT[opts.format], width: info.width, height: info.height }
  } catch {
    return undefined
  }
}
