/**
 * 画布图片的「显示变体」地址。
 *
 * 原图仍是节点里的 resourceId / 原始 URL；只有画布显示改用
 * `?variant=display&max=…&q=…`，编辑、裁剪、下载继续走原图。
 *
 * 只改本服务自己的画布资源地址；blob、data、外部域名一律不动。
 */
import type { ThumbTier, ThumbTierConfig } from './thumbTier'

const RESOURCE_PATH_RE = /^\/api\/canvases\/([A-Za-z0-9_-]{1,64})\/resources\/([^/?#]+)$/

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.round(value)))
}

function isSameOriginAbsolute(url: URL): boolean {
  const location = (globalThis as { location?: { origin?: string } }).location
  if (location?.origin) return url.origin === location.origin
  // SSR / 测试没有 location：只放行本机地址，避免把外部域名也当画布资源。
  return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
}

export function displayVariantUrl(
  src: string,
  opts: { maxSide: number; quality: number },
): string | undefined {
  const s = (src ?? '').trim()
  if (!s || s.startsWith('blob:') || s.startsWith('data:') || s.startsWith('//')) return undefined

  const absolute = /^[a-z][a-z0-9+.-]*:/i.test(s)
  let parsed: URL
  try {
    parsed = new URL(s, 'http://plume.invalid')
  } catch {
    return undefined
  }
  if (!RESOURCE_PATH_RE.test(parsed.pathname)) return undefined

  let origin = ''
  if (absolute) {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
    if (!isSameOriginAbsolute(parsed)) return undefined
    origin = parsed.origin
  }

  const maxSide = clampInt(opts.maxSide, 1, 4096)
  const quality = clampInt(opts.quality, 1, 100)
  return `${origin}${parsed.pathname}?variant=display&max=${maxSide}&q=${quality}&format=webp`
}

export function displayMaxSideFor(tier: ThumbTier, cfg: ThumbTierConfig): number {
  if (tier === 3) return Math.max(cfg.tier3Width, cfg.tier3Height)
  if (tier === 2) return Math.max(cfg.tier2Width, cfg.tier2Height)
  return cfg.displayMaxSide
}
