/**
 * 素材探测 —— 「这段参考素材有多大」。
 *
 * 为什么放后台：token 计价的模型会把**输入素材**也折算成 token
 * （图片按分辨率、视频按「秒 × 宽 × 高 × 帧率 ÷ 1024」）。界面上只有地址，没有尺寸；
 * 后台可以把画布里的字节取回来，用 mediaSize 里现成的容器头解析拿到宽高 / 时长。
 *
 * 取不到就**不猜**：探测结果里只放确实读到的那几项，provider 自己决定要不要跳过。
 */
import type { MediaProbe } from '../tasks/mediaSize.js'
import { mediaKindFromName, probeMedia } from '../tasks/mediaSize.js'

export interface ResourceProbeResult extends MediaProbe {
  /** 素材类型（image / video / audio），由调用方给的 kind 决定 */
  kind: string
}

export type ResourceProbe = (url: string, kind: string) => Promise<ResourceProbeResult | undefined>

/**
 * 用「取本服务字节」的能力造一个探测函数。
 *
 * 只对画布内 / 本服务地址有效：外部地址一律返回 undefined（不做 SSRF，也不替 provider 下载大文件）。
 */
export function makeResourceProbe(opts: {
  fetchBytes: (url: string) => Promise<Uint8Array | undefined>
}): ResourceProbe {
  /**
   * 结果缓存（用户 2026-12-02）。
   *
   * 底栏在拖参数、改时长时会反复问价；同一个视频每次重读几十 MB 太浪费，
   * 也会让「改一下就出价」变成「改一下等几秒」。同一地址 + 类型只量一次。
   */
  const cache = new Map<string, ResourceProbeResult | undefined>()
  const MAX_CACHE = 200
  return async (url, kind) => {
    const raw = String(url ?? '').trim()
    if (!raw) return undefined
    const key = kind + '|' + raw
    if (cache.has(key)) return cache.get(key)
    const result = await probeOnce(raw, kind, opts)
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string)
    cache.set(key, result)
    return result
  }
}

async function probeOnce(
  raw: string,
  kind: string,
  opts: { fetchBytes: (url: string) => Promise<Uint8Array | undefined> },
): Promise<ResourceProbeResult | undefined> {
    // data URL 直接解 base64，不经过自请求
    let bytes: Uint8Array | undefined
    if (/^data:/i.test(raw)) {
      const comma = raw.indexOf(',')
      if (comma < 0) return undefined
      try {
        bytes = new Uint8Array(Buffer.from(raw.slice(comma + 1), 'base64'))
      } catch {
        return undefined
      }
    } else {
      bytes = await opts.fetchBytes(raw)
    }
    if (!bytes || bytes.byteLength === 0) return undefined
    const name =
      kind === 'video' ? 'probe.mp4' : kind === 'audio' ? 'probe.mp3' : kind === 'image' ? 'probe.png' : 'probe.bin'
    const probe = probeMedia(bytes, name)
    return { ...probe, kind }
}

/** 文件名 → 媒体类型（给没有 kind 的地址做兜底） */
export function kindFromUrl(url: string): string {
  const name = String(url ?? '').split('?')[0].split('/').pop() ?? ''
  const k = mediaKindFromName(name)
  return k === 'unknown' ? 'image' : k
}
