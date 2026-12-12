/**
 * mediaSource —— 取素材字节、存回画布资源、准备视频的公网地址。
 *
 * 三条边界（都来自接口文档，不是随意规定的）：
 * 1. 分轨输入可以是 base64（data URL），所以本地音频直接读字节编码即可；
 * 2. 视频翻译只收公网 HTTP(S) 地址或 TOS URI —— 画布资源地址是内网/同源地址，
 *    方舟下载不到。所以要么视频本身已经是公网地址，要么用户配了「视频公网上传地址」；
 * 3. 字幕只能落成画布认识的扩展名（.txt / .json），所以字幕内容既存一份 .txt，
 *    也直接写进一个文本节点，用户能当场改、能复制。
 */
import type { ArkAudio, ArkSubtitle } from './arkClient'

/** 画布资源地址（同源相对路径） */
export function isCanvasResourceUrl(url: string): boolean {
  return url.startsWith('/api/canvases/') || url.startsWith('/canvases/')
}

/** 公网可访问的 http(s) 地址（方舟能自己来下载的那种） */
export function isPublicHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

/** 当前画布 id：URL ?canvas= 优先，其次 #/canvas/<id>，都没有用 default（与全仓同一判据） */
export function currentCanvasId(): string {
  if (typeof window === 'undefined') return 'default'
  try {
    const q = new URLSearchParams(window.location.search).get('canvas')
    if (q && /^[A-Za-z0-9_-]{1,64}$/.test(q)) return q
    const m = /\/canvas\/([A-Za-z0-9_-]{1,64})/.exec(window.location.hash)
    if (m) return m[1]
  } catch {
    /* 取不到就回落默认画布 */
  }
  return 'default'
}

/** 把一段可访问地址读成 Blob（同源资源会自动带 cookie） */
/**
 * 下载结果文件（方舟生成的音视频 / 字幕）的整体超时。
 *
 * 为什么要有（用户 2026-12-12「点了没反应」同类问题）：下载只有外部 signal，
 * 上游 CDN 挂住时 `fetch` 永远不结束 → 顶栏一直停在「正在翻译视频…」，用户只能刷新。
 * 视频翻配的结果文件可能上百 MB，所以给到 5 分钟。
 */
export const DOWNLOAD_TIMEOUT_MS = 5 * 60_000

/**
 * 把一段可访问地址读成 Blob（同源资源会自动带 cookie）。
 *
 * 自带超时闸：到点就 abort，并按超时给一句人话（与 arkClient 同一口径），
 * 免得调用方只能看到浏览器那句冷冰冰的 AbortError。
 */
export async function fetchBlob(url: string, signal?: AbortSignal, timeoutMs = DOWNLOAD_TIMEOUT_MS): Promise<Blob> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const onAbort = (): void => ac.abort()
  signal?.addEventListener('abort', onAbort)
  try {
    const res = await fetch(url, { signal: ac.signal })
    if (!res.ok) throw new Error('读取素材失败（HTTP ' + res.status + '）')
    return await res.blob()
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      if (signal?.aborted) throw new Error('已取消')
      throw new Error('下载结果超时（超过 ' + Math.round(timeoutMs / 1000) + ' 秒），可以重试')
    }
    throw err
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * 下载一段文本（字幕文件）。
 *
 * 与 fetchBlob 同一套超时口径 —— 字幕很小，调用方给的时限更短。
 */
export async function fetchText(url: string, signal?: AbortSignal, timeoutMs = 60_000): Promise<string> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const onAbort = (): void => ac.abort()
  signal?.addEventListener('abort', onAbort)
  try {
    const res = await fetch(url, { signal: ac.signal })
    if (!res.ok) throw new Error('读取字幕失败（HTTP ' + res.status + '）')
    return await res.text()
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      if (signal?.aborted) throw new Error('已取消')
      throw new Error('下载字幕超时（超过 ' + Math.round(timeoutMs / 1000) + ' 秒），可以重试')
    }
    throw err
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** 资源服务里本文件用到的部分 */
interface ResourcePort {
  put(blob: Blob, opts?: { kind?: string; name?: string }): Promise<string>
  resolve(ref: string): Promise<string | undefined>
}

/** 把字节存进画布资源库，返回持久引用与当前可用地址 */
export async function saveMedia(
  ctx: { tryGet<T = unknown>(name: string): T | undefined },
  blob: Blob,
  kind: 'audio' | 'video' | 'text',
  name: string,
): Promise<{ resourceId: string; url: string }> {
  const store = ctx.tryGet<ResourcePort>('resources')
  if (!store) throw new Error('画布没有资源服务，存不进结果')
  const resourceId = await store.put(blob, { kind, name })
  const url = await store.resolve(resourceId)
  return { resourceId, url: url ?? '' }
}

/** 分轨结果里的一轨该叫什么（type 优先，没有就用 description） */
export function trackLabel(track: ArkAudio, index: number): string {
  const map: Record<string, string> = {
    speaker: '人声',
    bgm: '背景音乐',
    sfx: '音效',
    music: '音乐',
    vocal: '人声',
  }
  if (track.description) return track.description
  if (track.type && map[track.type]) return map[track.type]
  if (track.type) return track.type
  return '音轨 ' + (index + 1)
}

/** 提取出来的音频文件名（音轨名 + 扩展名） */
export function audioFileName(label: string, url: string): string {
  const ext = (url.match(/\.([a-z0-9]+)(?:\?|#|$)/i)?.[1] ?? 'wav').toLowerCase()
  const safe = label.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '音轨'
  return safe + '.' + ext
}

/** 字幕文件名（方舟给的是 srt / jsonl） */
export function subtitleFileName(prefix: string, sub: ArkSubtitle): string {
  return prefix + '.' + sub.format
}

/**
 * 准备一个方舟能下载的视频地址。
 *
 * - 节点上的地址已经是公网 http(s) → 直接用；
 * - 否则有「视频公网上传地址」→ 把字节 POST 过去，读返回 JSON 的 url；
 * - 都没有 → 给出清楚的失败原因（不是悄悄发一个内网地址让方舟报错）。
 */
export async function preparePublicVideo(
  nodeUrl: string,
  blob: Blob,
  fileName: string,
  upload: { url: string; token: string; signal?: AbortSignal },
): Promise<{ url: string; uploaded: boolean }> {
  if (isPublicHttpUrl(nodeUrl)) return { url: nodeUrl, uploaded: false }
  const endpoint = upload.url.trim()
  if (!endpoint) {
    throw new Error(
      '这段视频不在公网：方舟需要能自己下载的 http(s) 地址。' +
        '到「设置 → 火山音频工具 → 视频公网上传地址」填一个上传地址，或先把视频放到公网。',
    )
  }
  const form = new FormData()
  form.append('file', blob, fileName || 'video.mp4')
  const res = await fetch(endpoint, {
    method: 'POST',
    body: form,
    headers: upload.token.trim() ? { authorization: 'Bearer ' + upload.token.trim() } : {},
    signal: upload.signal,
  })
  const text = await res.text()
  let json: unknown = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    throw new Error('上传服务返回的不是 JSON（HTTP ' + res.status + '）')
  }
  const obj = json && typeof json === 'object' ? (json as Record<string, unknown>) : {}
  const url = typeof obj.url === 'string' ? obj.url : ''
  if (!res.ok || !isPublicHttpUrl(url)) {
    const why = typeof obj.error === 'string' ? obj.error : 'HTTP ' + res.status
    throw new Error('上传视频失败：' + why + '（上传服务要在 JSON 里返回公网 url）')
  }
  return { url, uploaded: true }
}

