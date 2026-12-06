/**
 * Provider 的媒体上下文（`ctx.media`）。
 *
 * 目标：provider 不再被迫接收「原图转 Base64」这一种形态。它可以直接拿压缩后的
 * data URL、本机路径或可访问 URL，也可以只读元信息。
 *
 * 安全边界由 resolveBytes 负责：只认本画布资源、上传资产和本服务同源地址。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parseResourceNameFromUrl, toResourceUrl, type CanvasResourceStore } from '../store/canvasResources.js'
import { parseAssetNameFromUrl, type AssetStore } from '../store/assetStore.js'
import { mimeFromName, sniffMimeFromHead } from '../store/mime.js'
import { imageSizeFromBytes } from './mediaSize.js'
import { renderImageVariant, type VariantFormat } from '../media/imageVariant.js'

export interface ProviderMediaOptions {
  maxSide?: number
  quality?: number
  format?: VariantFormat
}

export interface ProviderMediaInfo {
  width?: number
  height?: number
  bytes?: number
  mime?: string
}

export interface ProviderMediaApi {
  toDataUrl(ref: string, opts?: ProviderMediaOptions): Promise<string>
  toLocalPath(ref: string, opts?: ProviderMediaOptions): Promise<string | undefined>
  toUrl(ref: string, opts?: ProviderMediaOptions & { absolute?: boolean }): string | undefined
  info(ref: string): Promise<ProviderMediaInfo | undefined>
}

export interface MediaApiInput {
  canvasId: string
  resolveBytes: (
    canvasId: string,
    ref: string,
  ) => Promise<{ bytes: Uint8Array; name: string } | undefined>
  canvasResources: Pick<CanvasResourceStore, 'read' | 'localPath' | 'stat' | 'dataRoot'>
  assetStore: Pick<AssetStore, 'readFile' | 'localPath'>
  dataRoot: string
  baseUrl?: () => string | undefined
}

const DEFAULT_MAX_SIDE = 2048
const DEFAULT_QUALITY = 82

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

function hasProcessing(opts: ProviderMediaOptions | undefined): boolean {
  return !!opts && (opts.maxSide !== undefined || opts.quality !== undefined || opts.format !== undefined)
}

function normalizedOptions(opts: ProviderMediaOptions | undefined): {
  maxSide: number
  quality: number
  format: VariantFormat
} {
  return {
    maxSide: clampInt(opts?.maxSide, DEFAULT_MAX_SIDE, 256, 4096),
    quality: clampInt(opts?.quality, DEFAULT_QUALITY, 40, 95),
    format: opts?.format === 'jpeg' || opts?.format === 'png' ? opts.format : 'webp',
  }
}

function extForMime(mime: string): string {
  if (mime === 'image/jpeg') return '.jpg'
  if (mime === 'image/png') return '.png'
  if (mime === 'image/webp') return '.webp'
  if (mime === 'image/gif') return '.gif'
  if (mime === 'video/mp4') return '.mp4'
  if (mime === 'video/webm') return '.webm'
  if (mime === 'audio/mpeg') return '.mp3'
  if (mime === 'audio/wav') return '.wav'
  return '.bin'
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}

export function createMediaApi(input: MediaApiInput): ProviderMediaApi {
  function mimeOf(bytes: Uint8Array, name: string): string {
    const byName = mimeFromName(name)
    if (byName !== 'application/octet-stream') return byName
    return sniffMimeFromHead(bytes.subarray(0, 16)) ?? byName
  }

  function localRefPath(ref: string): string | undefined {
    const resourceName = parseResourceNameFromUrl(ref, input.canvasId)
    if (resourceName) return input.canvasResources.localPath(input.canvasId, resourceName)
    const assetName = parseAssetNameFromUrl(ref)
    if (assetName) return input.assetStore.localPath(assetName)
    return undefined
  }

  async function writeCache(bytes: Uint8Array, ext: string): Promise<string> {
    const dir = path.join(input.dataRoot, 'cache', 'provider-refs')
    await fs.mkdir(dir, { recursive: true })
    const key = createHash('sha256').update(bytes).digest('hex').slice(0, 32)
    const file = path.join(dir, key + ext)
    if (!(await exists(file))) {
      const tmp = file + '.tmp-' + process.pid + '-' + Date.now()
      await fs.writeFile(tmp, bytes)
      await fs.rename(tmp, file)
    }
    return file
  }

  return {
    async toDataUrl(ref, opts) {
      const got = await input.resolveBytes(input.canvasId, ref)
      if (!got) throw new Error('无法读取参考素材：' + ref)
      let bytes = got.bytes
      let mime = mimeOf(bytes, got.name)
      if (hasProcessing(opts) && mime.startsWith('image/')) {
        const variant = await renderImageVariant(bytes, normalizedOptions(opts))
        if (variant) {
          bytes = variant.bytes
          mime = variant.mime
        }
      }
      return 'data:' + mime + ';base64,' + Buffer.from(bytes).toString('base64')
    },

    async toLocalPath(ref, opts) {
      const original = localRefPath(ref)
      if (!hasProcessing(opts)) return original
      const got = await input.resolveBytes(input.canvasId, ref)
      if (!got) return original
      const mime = mimeOf(got.bytes, got.name)
      if (mime.startsWith('image/')) {
        const variant = await renderImageVariant(got.bytes, normalizedOptions(opts))
        if (variant) return writeCache(variant.bytes, extForMime(variant.mime))
      }
      return original ?? writeCache(got.bytes, extForMime(mime))
    },

    toUrl(ref, opts) {
      const resourceName = parseResourceNameFromUrl(ref, input.canvasId)
      if (!resourceName) return ref
      const base = toResourceUrl(input.canvasId, resourceName)
      let url = base
      if (hasProcessing(opts)) {
        const o = normalizedOptions(opts)
        url = base + '?variant=display&max=' + o.maxSide + '&q=' + o.quality + '&format=' + o.format
      }
      if (opts?.absolute) {
        const origin = input.baseUrl?.()
        if (origin) url = origin.replace(/\/+$/, '') + url
      }
      return url
    },

    async info(ref) {
      const got = await input.resolveBytes(input.canvasId, ref)
      if (!got) return undefined
      const mime = mimeOf(got.bytes, got.name)
      const size = mime.startsWith('image/') ? imageSizeFromBytes(got.bytes) : null
      return {
        mime,
        bytes: got.bytes.byteLength,
        ...(size ? { width: size.width, height: size.height } : {}),
      }
    },
  }
}
