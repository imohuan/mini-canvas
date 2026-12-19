/**
 * arkClient —— 前端直接调火山方舟「内容生成」接口的薄客户端。
 *
 * 用户口径 2026-12-03：这个插件要在音频 / 视频顶栏做「音频分轨」和「视频翻译」。
 * 两者的接口都是 POST /api/v3/contents/generations（同步返回，见
 * https://console.volcengine.com/ark/region:cn-beijing/docs/seed-audio-1-5 ）：
 * - 分轨：content[].role = 'separate_audio'，返回多条带 type 的音轨；
 * - 翻译：content[].role = 'dubbing_video' + dubbing_config，返回音频 / 视频 / 字幕。
 *
 * 为什么在前端直调（不落到 cloud-server 的 provider）：
 * 方舟这个接口对浏览器 CORS 友好（实测预检通过），而视频翻译本身就是一次几十分钟的同步请求，
 * 放进后台任务队列只会多一套轮询；顶栏按钮需要的是「选完参数马上看到结果」。
 *
 * 本文件只做 HTTP 与错误翻译，不碰 Vue、不碰画布。
 */

export interface ArkConfig {
  apiKey: string
  baseUrl: string
  model: string
}

/** 方舟返回的一段音频 */
export interface ArkAudio {
  url: string
  /** 分轨时给：speaker / bgm / sfx，其它任务可能没有 */
  type?: string
  /** 分轨时给的中文说明（人声 / 背景音乐 / 所有音效） */
  description?: string
}

export interface ArkSubtitle {
  format: 'srt' | 'jsonl'
  url: string
}

export interface ArkGeneration {
  audios: ArkAudio[]
  videoUrl?: string
  subtitles: ArkSubtitle[]
  /** 源语言字幕（只有视频翻配返回） */
  subtitlesSource: ArkSubtitle[]
  durationMs?: number
}

/** 一次调用可选的输出开关（对应方舟的 include 字段） */
export interface ArkInclude {
  video?: boolean
  subtitles?: boolean
  subtitlesSource?: boolean
}

export class ArkError extends Error {
  constructor(message: string, readonly status?: number, readonly logId?: string) {
    super(message)
    this.name = 'ArkError'
  }
}

function trimBase(base: string): string {
  return String(base || '').trim().replace(/\/+$/, '')
}

/** 音频文件名 → MIME（分轨上传 data URL 用） */
export function mimeOfAudioName(name: string): string {
  const ext = (name.match(/\.([a-z0-9]+)(?:\?|#|$)/i)?.[1] ?? '').toLowerCase()
  if (ext === 'wav') return 'audio/wav'
  // 方舟只认 data URL 里的 wav / mp3 子类型；写 audio/mpeg 会被拒。
  if (ext === 'mp3') return 'audio/mp3'
  if (ext === 'ogg' || ext === 'opus') return 'audio/ogg'
  if (ext === 'm4a' || ext === 'aac') return 'audio/mp4'
  if (ext === 'flac') return 'audio/flac'
  return 'audio/mpeg'
}

/** blob → data URL（分轨用；视频不走这条，见 videoSource.ts）。mime 可覆盖 Blob 自带的类型。 */
export function blobToDataUrl(blob: Blob, mime?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const raw = String(reader.result || '')
      if (!mime || !raw.startsWith('data:')) {
        resolve(raw)
        return
      }
      const comma = raw.indexOf(',')
      resolve(comma >= 0 ? 'data:' + mime + ';base64,' + raw.slice(comma + 1) : raw)
    }
    reader.onerror = () => reject(new Error('读取音频文件失败'))
    reader.readAsDataURL(blob)
  })
}

/** 把 include 选项翻成方舟的字符串数组 */
export function includesOf(include?: ArkInclude): string[] {
  const out: string[] = []
  if (include?.video) out.push('video_url')
  if (include?.subtitles) out.push('subtitles.srt', 'subtitles.jsonl')
  if (include?.subtitlesSource) out.push('subtitles_source.srt', 'subtitles_source.jsonl')
  return out
}

/** 把方舟的错误码 / 英文原话翻成能照做的中文 */
export function translateArkError(status: number, body: unknown, logId?: string): ArkError {
  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const inner = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : {}
  const raw = String(inner.message ?? obj.message ?? obj.error ?? 'HTTP ' + status)
  const code = String(inner.code ?? obj.code ?? status)
  const suffix = logId ? '（logid ' + logId + '）' : ''
  if (status === 401 || /unauthor|invalid.*key|api\s*key/i.test(raw + code)) {
    return new ArkError('API Key 无效：到「设置 → 火山音频工具」里重新填方舟的 API Key' + suffix, status, logId)
  }
  if (status === 403 || /forbidden|permission|not.*open|未开通/i.test(raw)) {
    return new ArkError('这个 API Key 没权限调用 Seed Audio：去方舟控制台确认已开通该模型' + suffix, status, logId)
  }
  if (status === 429 || /rate|qps|too many/i.test(raw)) {
    return new ArkError('请求太频繁了，等一会儿再试' + suffix, status, logId)
  }
  if (/quota|balance|insufficient|arrear|欠费|余额/i.test(raw)) {
    return new ArkError('方舟账户余额或配额不足：' + raw + suffix, status, logId)
  }
  if (/audio.*(size|large|duration)|15\s*mb|90\s*mb|360\s*s/i.test(raw)) {
    return new ArkError('音频不符合要求：分轨最长 6 分钟 / 90 MB；参考音频最长 30 秒 / 15 MB（' + raw + '）' + suffix, status, logId)
  }
  if (/video.*(url|access|download|resolve)|公网/i.test(raw)) {
    return new ArkError(
      '方舟下载不到这段视频：视频翻译只收公网能访问的地址。' +
        '可以在设置里填「视频公网上传地址」，或先把视频放到公网再试' + suffix,
      status,
      logId,
    )
  }
  return new ArkError(raw + suffix, status, logId)
}

/**
 * 发一次内容生成请求（同步）。
 *
 * @param timeoutMs 视频翻配官方提示是「10 分钟级」，所以调用方给了较长的超时；
 *                  分轨按输入时长算，可以短一些。
 */
export async function callArk(
  cfg: ArkConfig,
  body: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ArkGeneration> {
  if (!cfg.apiKey) throw new ArkError('还没填方舟 API Key：设置 → 火山音频工具 → 方舟 API Key')
  const url = trimBase(cfg.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3') + '/contents/generations'
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const onAbort = (): void => ac.abort()
  signal?.addEventListener('abort', onAbort)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + cfg.apiKey,
      },
      body: JSON.stringify({ model: cfg.model || 'doubao-seed-audio-1-5-261128', ...body }),
      signal: ac.signal,
    })
    const raw = await res.text()
    let json: unknown = null
    try {
      json = raw ? JSON.parse(raw) : null
    } catch {
      throw new ArkError('方舟返回的不是 JSON（HTTP ' + res.status + '）', res.status)
    }
    const logId = res.headers.get('x-request-id') ?? undefined
    if (!res.ok) throw translateArkError(res.status, json, logId)
    return parseGeneration(json)
  } catch (err) {
    if (err instanceof ArkError) throw err
    if (err instanceof Error && err.name === 'AbortError') {
      if (signal?.aborted) throw new ArkError('已取消')
      throw new ArkError('方舟请求超时（' + Math.round(timeoutMs / 1000) + ' 秒）。视频翻译有时要十几分钟，可以重试')
    }
    const msg = err instanceof Error ? err.message : String(err)
    if (/failed to fetch|networkerror|load failed/i.test(msg)) {
      throw new ArkError('连不上方舟：检查网络或代理（' + url + '）')
    }
    throw new ArkError(msg || '方舟调用失败')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** 从响应里取出音频 / 视频 / 字幕；形状不稳时给空数组，让上层给一句人话 */
export function parseGeneration(json: unknown): ArkGeneration {
  const root = json && typeof json === 'object' ? (json as Record<string, unknown>) : {}
  const content = root.content && typeof root.content === 'object' ? (root.content as Record<string, unknown>) : {}
  const audios: ArkAudio[] = []
  for (const item of Array.isArray(content.audios) ? content.audios : []) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    if (typeof a.url !== 'string' || !a.url) continue
    audios.push({
      url: a.url,
      ...(typeof a.type === 'string' ? { type: a.type } : {}),
      ...(typeof a.description === 'string' ? { description: a.description } : {}),
    })
  }
  const pick = (list: unknown, formats: string[]): ArkSubtitle[] => {
    const out: ArkSubtitle[] = []
    for (const item of Array.isArray(list) ? list : []) {
      if (!item || typeof item !== 'object') continue
      const s = item as Record<string, unknown>
      const format = String(s.format ?? '').toLowerCase()
      if (typeof s.url === 'string' && s.url && formats.includes(format)) {
        out.push({ format: format as 'srt' | 'jsonl', url: s.url })
      }
    }
    return out
  }
  const usage = root.usage && typeof root.usage === 'object' ? (root.usage as Record<string, unknown>) : {}
  const duration = Number(usage.final_duration_ms ?? usage.duration_ms)
  return {
    audios,
    ...(typeof content.video_url === 'string' && content.video_url ? { videoUrl: content.video_url } : {}),
    subtitles: pick(content.subtitles, ['srt', 'jsonl']),
    subtitlesSource: pick(content.subtitles_source, ['srt', 'jsonl']),
    ...(Number.isFinite(duration) && duration > 0 ? { durationMs: duration } : {}),
  }
}

