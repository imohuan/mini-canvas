/**
 * 火山引擎（火山方舟）· Seed Audio 1.5 音频生成 —— 直连官方接口。
 *
 * 接口：POST https://ark.cn-beijing.volces.com/api/v3/contents/generations
 * 鉴权：Authorization: Bearer <方舟 API Key>
 * 模型：doubao-seed-audio-1-5-261128
 *
 * 和 1.0 的区别（不是换个地址那么简单）：
 *   - 1.0 走 openspeech 的 /api/v3/tts/create，正文叫 text_prompt，参考音频放 references；
 *   - 1.5 走方舟的 contents/generations，正文和素材统一放 content[]，
 *     每段素材必须带 role（reference_audio / reference_video），
 *     返回是 content.audios[]（可能多条），不再返回 base64。
 *
 * 两条路合成一个动作：
 *   - 只写文字 → 文生音频；
 *   - 再连参考音频 → 克隆音色（最多 6 段，写 @音频1 / @音频2 引用）；
 *   - 再连一段参考视频 → 音视频参考（TAV2A），按参考音色给视频配音。
 *
 * 参考视频必须是公网 http(s) 地址（方舟要自己来下载）。本地视频请在
 * 「设置 → 平台 → 火山引擎」里填「视频公网上传地址」，provider 会先上传换地址。
 */
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ARK_DEFAULT_BASE = 'https://ark.cn-beijing.volces.com/api/v3'
const DEFAULT_MODEL = 'doubao-seed-audio-1-5-261128'
const MAX_PROMPT = 10000
const MAX_AUDIO_REFS = 6
const MAX_AUDIO_BYTES = 15 * 1024 * 1024
const MAX_VIDEO_BYTES = 200 * 1024 * 1024
const MAX_VIDEO_SECONDS = 360

function injected() {
  return typeof __mcProviderConfig === 'undefined' ? { accounts: [], values: {}, byId: {} } : __mcProviderConfig
}

function accountValues(values) {
  const inj = injected()
  const preferred = values && typeof values.__accountId === 'string' ? values.__accountId : ''
  if (preferred && inj.byId && inj.byId[preferred]) return inj.byId[preferred]
  const fallback = inj.defaultId && inj.byId && inj.byId[inj.defaultId]
  if (fallback) return fallback
  const accounts = inj.accounts || []
  if (accounts.length > 0) return accounts[0].values || {}
  return inj.values || {}
}

/** 1.0 时代存的是 openspeech 地址：留着会把请求发到错的地方，直接当没填 */
function isLegacyBase(b) {
  return /openspeech|tts\/create/i.test(String(b || ''))
}

/**
 * 方舟地址。
 *
 * 1.0 用的是 openspeech，同一个平台 id 的旧配置里可能还留着那个地址。
 * 所以这里先读新键 arkBaseUrl；只有 baseUrl 明确不是 openspeech 时才认它
 * （用户自己手改成方舟地址的情况）。两代接口不通用，宁可回落到默认值。
 */
function baseOf(values) {
  const ark = values && typeof values.arkBaseUrl === 'string' ? values.arkBaseUrl.trim() : ''
  const legacyKey = values && typeof values.baseUrl === 'string' ? values.baseUrl.trim() : ''
  const raw = ark || (legacyKey && !isLegacyBase(legacyKey) ? legacyKey : '')
  const b = raw && !isLegacyBase(raw) ? raw : process.env.ARK_BASE || ARK_DEFAULT_BASE
  const s = String(b).replace(/\/+$/, '')
  // 只给了域名（https://ark.cn-beijing.volces.com）时补上 /api/v3
  if (/^https?:\/\/[^/]+$/i.test(s)) return s + '/api/v3'
  return s
}

function endpointOf(values) {
  const b = baseOf(values)
  if (/\/contents\/generations$/i.test(b)) return b
  return b + '/contents/generations'
}

function keyOf(values) {
  if (values && typeof values.apiKey === 'string' && values.apiKey.trim()) return values.apiKey.trim()
  return process.env.ARK_API_KEY || ''
}

/**
 * 没读到 Key 时，别只报「没填」—— 把读到的账号数和键名一起说出来。
 *
 * 真踩过：配置文件里明明有一把 Key，但注入形状不对（比如只有账号级的值、
 * 没有平台级 values），用户看到的却是「还没填」，只能猜。带上诊断信息一眼就知道
 * 是「没保存」还是「保存到了另一份配置」。
 */
function authHelp(values) {
  const inj = injected()
  const accounts = Array.isArray(inj.accounts) ? inj.accounts : []
  const keys = values && typeof values === 'object' ? Object.keys(values) : []
  const looksLegacy =
    (values && typeof values.appId === 'string' && values.appId.trim() !== '') ||
    (values && typeof values.accessKey === 'string' && values.accessKey.trim() !== '')
  return (
    '还没读到方舟 API Key：到「设置 → 集成 → 平台 → 火山引擎 · 音频生成 → 配置」填' +
    '方舟控制台「API Key 管理」创建的那串' +
    (looksLegacy ? '（现在填的是旧版 1.0 的 App ID / Access Key，两套不能混用）' : '') +
    '。诊断：读到 ' + accounts.length + ' 个账号，字段 ' + (keys.length ? keys.join('、') : '（空）') +
    '；账号 id ' + accounts.map((a) => a && a.id).filter(Boolean).join('、')
  )
}

function modelOf(values, actionDef) {
  const fromCfg = values && typeof values.model === 'string' ? values.model.trim() : ''
  return fromCfg || (actionDef && actionDef.model) || DEFAULT_MODEL
}

async function callJson(url, init, timeoutMs, values) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + keyOf(values),
      ...(init.headers || {}),
    }
    const res = await fetch(url, { ...init, headers, signal: ac.signal })
    const text = await res.text()
    let body = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      throw new Error('方舟返回的不是 JSON（HTTP ' + res.status + '）')
    }
    const logId = res.headers.get('x-request-id') || res.headers.get('x-tt-logid') || ''
    if (!res.ok) {
      throw new Error(translateError(res.status, body, logId))
    }
    return body || {}
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('方舟请求超时（' + Math.round(timeoutMs / 1000) + ' 秒），长文本或带视频的任务要更久')
    }
    const msg = err instanceof Error ? err.message : String(err)
    if (/fetch failed|ECONNREFUSED|Failed to fetch|NetworkError|ENOTFOUND|ETIMEDOUT/i.test(msg)) {
      throw new Error('连不上方舟（' + baseOf(values) + '），请检查网络或代理设置')
    }
    throw new Error(msg || '方舟调用失败')
  } finally {
    clearTimeout(timer)
  }
}

/** 把方舟的错误对象 / 英文原话翻成能照做的中文 */
function translateError(status, body, logId) {
  const obj = body && typeof body === 'object' ? body : {}
  const inner = obj.error && typeof obj.error === 'object' ? obj.error : {}
  const raw = String(inner.message || obj.message || obj.error || 'HTTP ' + status)
  const code = String(inner.code || obj.code || status)
  const suffix = logId ? '（logid ' + logId + '）' : ''
  if (status === 401 || /unauthor|invalid.*key|api\s*key/i.test(raw + code)) {
    return (
      '方舟 API Key 无效：这里要填方舟控制台「API Key 管理」创建的 Key，' +
      '不是语音合成（openspeech）的 App ID / Access Key' + suffix
    )
  }
  if (status === 403 || /forbidden|permission|not.*open|未开通|access.*denied/i.test(raw)) {
    return '这个 API Key 没有权限调用 Seed Audio 1.5：去方舟控制台确认模型已开通' + suffix
  }
  if (status === 429 || /rate|qps|too many|concurren/i.test(raw)) {
    return '请求太频繁了（Seed Audio 1.5 同一模型最多 5 个并发），等一会儿再试' + suffix
  }
  if (/quota|balance|insufficient|arrear|欠费|余额/i.test(raw)) {
    return '方舟账户余额或配额不足：' + raw + suffix
  }
  if (/video.*(url|access|download|resolve|public|scheme)|download.*video/i.test(raw)) {
    return (
      '方舟下载不到这段参考视频：视频必须是公网能访问的 http(s) 地址。' +
      '到「设置 → 平台 → 火山引擎 → 视频公网上传地址」填一个上传接口，或先把视频放到公网' + suffix
    )
  }
  if (/audio.*(size|large|duration)|15\s*mb|90\s*mb|180\s*s|total.*duration/i.test(raw)) {
    return '参考音频不符合要求：最多 6 段、每段 2～30 秒 / 15 MB，总时长不超过 180 秒（' + raw + '）' + suffix
  }
  if (/text|prompt/i.test(raw) && /empty|required|length|long/i.test(raw)) {
    return '提示词有问题：必须写具体台词，最长 10000 字（' + raw + '）' + suffix
  }
  return raw + suffix
}

function dataUrlInfo(url) {
  const s = String(url || '')
  const m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(s)
  if (!m) return null
  const bytes = m[2] ? Math.floor((m[3].length * 3) / 4) : decodeURIComponent(m[3]).length
  return { mime: m[1] || '', bytes }
}

function isHttp(url) {
  return /^https?:\/\//i.test(String(url || ''))
}

/** 公网可达的判断：localhost / 内网段不算（方舟访问不到） */
function isPublicHttp(url) {
  const s = String(url || '').trim()
  if (!isHttp(s)) return false
  try {
    const host = new URL(s).hostname.toLowerCase()
    if (host === 'localhost' || host === '0.0.0.0' || host === '::1' || host === '[::1]') return false
    if (/^127\./.test(host)) return false
    if (/^10\./.test(host)) return false
    if (/^192\.168\./.test(host)) return false
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false
    if (/^169\.254\./.test(host)) return false
    return true
  } catch {
    return false
  }
}

function mimeOfDataUrl(url) {
  const m = /^data:([^;,]+)/i.exec(String(url || ''))
  return m ? m[1] : 'application/octet-stream'
}

/** 方舟只认 data URL 里的 audio/wav、audio/mp3 两个子类型；audio/mpeg 会被拒。 */
function needsAudioPreprocess(url) {
  const m = /^data:([^;,]+)/i.exec(String(url || ''))
  if (!m) return false
  const mime = m[1].trim().toLowerCase()
  return mime !== 'audio/wav' && mime !== 'audio/mp3'
}

function audioExtOfDataUrl(url, name) {
  const mime = mimeOfDataUrl(url).toLowerCase()
  if (mime === 'audio/mpeg' || mime === 'audio/mp3') return '.mp3'
  if (mime === 'audio/wav' || mime === 'audio/x-wav') return '.wav'
  if (mime === 'audio/mp4' || mime === 'audio/m4a') return '.m4a'
  if (mime === 'audio/ogg' || mime === 'audio/opus') return '.ogg'
  if (mime === 'audio/flac') return '.flac'
  if (mime === 'audio/aac') return '.aac'
  if (mime === 'audio/webm') return '.webm'
  const fromName = String(name || '').match(/\.([a-z0-9]+)(?:\?|#|$)/i)?.[1]
  return fromName ? '.' + fromName.toLowerCase() : '.bin'
}

/**
 * 用 ffmpeg 把参考音频统一转成方舟稳定接受的 WAV（24 kHz / 单声道 / PCM 16bit）。
 *
 * 为什么必须做：画布资源里的 MP3 会被解析成 `data:audio/mpeg;base64,...`，
 * 但方舟的音频参考只认 `wav` / `mp3` 子类型，会报
 * `supported audio subtypes: wav, mp3`。另外 m4a / ogg 等格式也需要先转码。
 * 转换只发生在本机临时目录，结果只用于这一次请求，不修改画布里的原文件。
 */
function preprocessAudioDataUrl(url, name) {
  return new Promise((resolve, reject) => {
    const s = String(url || '').trim()
    if (!needsAudioPreprocess(s)) {
      resolve(s)
      return
    }
    const comma = s.indexOf(',')
    if (!/^data:/i.test(s) || comma < 0) {
      reject(new Error('参考音频预处理失败：不是合法的 data URL'))
      return
    }
    const meta = s.slice(5, comma)
    const payload = s.slice(comma + 1)
    let bytes
    try {
      bytes = /;base64/i.test(meta)
        ? Buffer.from(payload, 'base64')
        : Buffer.from(decodeURIComponent(payload), 'utf8')
    } catch (err) {
      reject(new Error('参考音频预处理失败：读取音频字节失败（' + (err instanceof Error ? err.message : String(err)) + '）'))
      return
    }
    if (!bytes.byteLength) {
      reject(new Error('参考音频预处理失败：音频内容为空'))
      return
    }

    let dir = ''
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      if (dir) void fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
      fn(value)
    }

    void (async () => {
      try {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plume-seed-audio-'))
        const src = path.join(dir, 'input' + audioExtOfDataUrl(s, name))
        const dst = path.join(dir, 'output.wav')
        await fs.writeFile(src, bytes)
        await new Promise((resolveFfmpeg, rejectFfmpeg) => {
          const ff = spawn(
            'ffmpeg',
            [
              '-y',
              '-hide_banner',
              '-loglevel',
              'error',
              '-i',
              src,
              '-vn',
              '-ac',
              '1',
              '-ar',
              '24000',
              '-c:a',
              'pcm_s16le',
              '-map_metadata',
              '-1',
              dst,
            ],
            { windowsHide: true },
          )
          let stderr = ''
          ff.stderr.on('data', (chunk) => {
            stderr = (stderr + String(chunk)).slice(-2000)
          })
          ff.on('error', (err) => {
            rejectFfmpeg(
              new Error(
                '参考音频预处理失败：后台没有安装 ffmpeg（' +
                  (err instanceof Error ? err.message : String(err)) +
                  '）',
              ),
            )
          })
          ff.on('close', (code) => {
            if (code === 0) resolveFfmpeg()
            else {
              rejectFfmpeg(
                new Error(
                  '参考音频预处理失败（ffmpeg 退出码 ' +
                    code +
                    '）：' +
                    (stderr.trim().slice(-300) || '无法读取音频'),
                ),
              )
            }
          })
        })
        const out = await fs.readFile(dst)
        if (out.byteLength > MAX_AUDIO_BYTES) {
          throw new Error('参考音频「' + (name || '未命名') + '」预处理后超过 15 MB，请换短一点的片段')
        }
        finish(resolve, 'data:audio/wav;base64,' + out.toString('base64'))
      } catch (err) {
        finish(reject, err instanceof Error ? err : new Error(String(err)))
      }
    })()
  })
}

async function uploadVideo(values, dataUrl, name) {
  const endpoint = values && typeof values.videoUploadUrl === 'string' ? values.videoUploadUrl.trim() : ''
  if (!endpoint) return ''
  const comma = dataUrl.indexOf(',')
  if (comma < 0) throw new Error('参考视频没有可上传的字节')
  const bytes = Buffer.from(dataUrl.slice(comma + 1), 'base64')
  if (bytes.byteLength > MAX_VIDEO_BYTES) {
    throw new Error('参考视频「' + (name || '未命名') + '」超过 200 MB，请换短一点的片段')
  }
  const token = values && typeof values.videoUploadToken === 'string' ? values.videoUploadToken.trim() : ''
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: mimeOfDataUrl(dataUrl) }), name || 'video.mp4')
  let res
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      body: form,
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    })
  } catch (err) {
    throw new Error('上传参考视频失败（连不上 ' + endpoint + '）：' + (err instanceof Error ? err.message : String(err)))
  }
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    throw new Error('上传服务返回的不是 JSON（HTTP ' + res.status + '）')
  }
  const obj = json && typeof json === 'object' ? json : {}
  const url = typeof obj.url === 'string' ? obj.url.trim() : ''
  if (!res.ok || !isPublicHttp(url)) {
    const why = typeof obj.error === 'string' ? obj.error : 'HTTP ' + res.status
    throw new Error('上传参考视频失败：' + why + '（上传服务要在 JSON 里返回公网 url）')
  }
  return url
}

/**
 * 参考视频 → 方舟能下载的地址。
 *
 * - 已经是公网 http(s) → 直接用；
 * - 配了「视频公网上传地址」→ 把字节 POST 过去换公网地址；
 * - 都没有 → 明确报错。官方文档只收 http(s) / TOS URI，发 data URL 必然被拒，
 *   与其花一次失败的钱，不如当场说清楚去配哪里。
 */
async function prepareVideo(values, url, name) {
  const raw = String(url || '').trim()
  if (isPublicHttp(raw)) return raw
  if (/^data:/i.test(raw)) {
    const uploaded = await uploadVideo(values, raw, name)
    if (uploaded) return uploaded
    const info = dataUrlInfo(raw)
    if (info && info.bytes > MAX_VIDEO_BYTES) {
      throw new Error('参考视频「' + (name || '未命名') + '」超过 200 MB，请换短一点的片段')
    }
    throw new Error(
      '这段参考视频不在公网：方舟只收能自己下载的 http(s) 地址。' +
        '到「设置 → 平台 → 火山引擎 → 视频公网上传地址」填一个上传接口（返回 JSON 的 url），' +
        '或先把视频放到公网再试',
    )
  }
  throw new Error(
    '参考视频地址不可用（' + (raw || '空') + '）：方舟需要能自己下载的 http(s) 地址，' +
      '请把视频放到公网，或在设置里填「视频公网上传地址」',
  )
}

/**
 * 连进来的素材 → content 数组的素材部分。
 *
 * 音频编号（@音频1 = 第 1 段参考音频）和数组必须出自同一次遍历，
 * 分成两遍很容易错位（错一位就换成别人在说话）。
 * 图片：1.5 支持，但不能和音频 / 视频同时传，本动作只做「文本 + 音视频参考」，
 * 所以明确声明不收图片；万一连了也跳过并提示。
 */
function collectMedia(input) {
  const audios = []
  const indexById = new Map()
  const skipped = []
  let video = null
  for (const r of input.resources || []) {
    if (!r) continue
    if (r.kind === 'audio') {
      const url = typeof r.url === 'string' ? r.url.trim() : ''
      if (!url) {
        skipped.push('空音频')
        continue
      }
      if (audios.length >= MAX_AUDIO_REFS) break
      const info = dataUrlInfo(url)
      if (info && info.bytes > MAX_AUDIO_BYTES) {
        throw new Error('参考音频「' + (r.name || '未命名') + '」超过 15 MB，请换短一点的片段')
      }
      if (!/^data:audio\//i.test(url) && !isHttp(url)) {
        skipped.push('不认识的音频地址')
        continue
      }
      const n = audios.length + 1
      audios.push({ url, name: r.name || '', index: n })
      if (typeof r.id === 'string' && r.id) indexById.set(r.id, n)
      continue
    }
    if (r.kind === 'video') {
      const url = typeof r.url === 'string' ? r.url.trim() : ''
      if (!url) {
        skipped.push('空视频')
        continue
      }
      if (video) {
        skipped.push('多出来的视频')
        continue
      }
      video = { url, name: r.name || '' }
      continue
    }
    if (r.kind) skipped.push(r.kind)
  }
  if (skipped.length > 0) {
    console.warn('[seed-audio-volc] 这个动作只收参考音频 / 1 段参考视频，已忽略：' + [...new Set(skipped)].join('、'))
  }
  return { audios, video, indexById }
}

/** 提示词分段 → 纯文本（tag 换成 @音频N；视频不能 @，直接省略） */
function buildPrompt(input, indexById) {
  let out = ''
  for (const seg of input.prompts || []) {
    if (!seg || typeof seg.value !== 'string') continue
    if (seg.type === 'tag') {
      const n = indexById.get(seg.value)
      if (n) out += '@音频' + n
      else console.warn('[seed-audio-volc] 提示词里的素材 ' + seg.value + ' 不是参考音频，已省略')
    } else {
      out += seg.value
    }
  }
  return out
}

/** 采样率按格式兜底：ogg_opus 只支持 48000，其它默认 44100（1.5 不再支持 40000） */
function sampleRateFor(format, value) {
  if (format === 'ogg_opus') return 48000
  const n = typeof value === 'number' ? value : Number(value)
  if (Number.isFinite(n) && n > 0) return n
  return 44100
}

function mimeFor(format) {
  switch (format) {
    case 'wav':
      return 'audio/wav'
    case 'ogg_opus':
      return 'audio/ogg'
    case 'pcm':
      return 'audio/L16'
    default:
      return 'audio/mpeg'
  }
}

/** 采样率写成给人看的样子：44100 → 44.1kHz，48000 → 48kHz */
function khzLabel(rate) {
  const n = Number(rate)
  if (!Number.isFinite(n) || n <= 0) return '—'
  const k = n / 1000
  return (Number.isInteger(k) ? String(k) : k.toFixed(1)) + 'kHz'
}

/**
 * 价格（方舟「模型价格」页，2026-12-03 核对）：
 *   文生音频 / 多模态参考生音频（输入不含视频）1.00 元/分钟；
 *   多模态参考生音频（输入包含视频）6.00 元/分钟。
 * 按输出的 usage.duration_ms 计费，所以这里只能按提示词长度估个秒数。
 */
const PRICE_PER_MIN = { plain: 1.0, withVideo: 6.0 }

function estimateSeconds(input) {
  const text = String((input && (input.promptText || input.summary)) || '')
  const chars = [...text].length
  if (chars === 0) return 0
  // 中文朗读大约每秒 4.5 个字；夹英文会慢一些，取 4 字/秒更稳
  const seconds = chars / 4
  return Math.min(MAX_VIDEO_SECONDS, Math.max(2, seconds))
}

function priceOf(input) {
  const seconds = estimateSeconds(input)
  if (!seconds) return undefined
  const video = input && input.resources && input.resources.video > 0
  const perMin = video ? PRICE_PER_MIN.withVideo : PRICE_PER_MIN.plain
  return (seconds / 60) * perMin
}

const actionId = 'seed-audio-volc:generate'

const action = {
  id: actionId,
  // 标题要短：底栏那格只有两百多像素，长标题会被截断。
  title: 'Seed Audio 1.5',
  description:
    '方舟直连。写台词就能生成对白 / 旁白；连参考音频写 @音频1 克隆音色；再连一段视频，按这个音色给视频配音',
  group: '火山引擎 · 音频',
  nodeTypes: ['audio'],
  needsPrompt: true,
  order: 20,
  model: DEFAULT_MODEL,
  pollIntervalMs: 3000,
  pollTimeoutMs: 600000,
  /**
   * 收哪些参考素材：1 段视频 + 最多 6 段音频，图片不收（文档规定图片不能和音频/视频同时传）。
   * 不写 caps 等于「什么都收」，底栏就不会拦住拖错的素材。
   */
  caps: { maxReferenceVideos: 1, maxReferenceAudios: MAX_AUDIO_REFS, maxReferenceImages: 0 },
  fields: [
    {
      key: 'format', label: '格式', type: 'grid', default: 'mp3',
      options: [
        { label: 'MP3', value: 'mp3' },
        { label: 'WAV', value: 'wav' },
        { label: 'PCM', value: 'pcm' },
        { label: 'OGG', value: 'ogg_opus' },
      ],
      description: 'MP3 体积小；WAV 音质原始但文件大；OGG 只支持 48k 采样率。',
    },
    {
      key: 'sampleRate', label: '采样率', type: 'select', default: 44100,
      options: [
        { label: '8 kHz', value: 8000 },
        { label: '16 kHz', value: 16000 },
        { label: '24 kHz', value: 24000 },
        { label: '32 kHz', value: 32000 },
        { label: '44.1 kHz', value: 44100 },
        { label: '48 kHz', value: 48000 },
      ],
      description: '越高越清晰、文件越大。人声 24 kHz 够用，音乐 / 音效用 44.1 kHz；选 OGG 会强制 48 kHz。',
    },
    {
      key: 'speechRate', label: '语速', type: 'number', min: -50, max: 100, step: 5, default: 0,
      description: '0 是原速；-50 是 0.5 倍慢，100 是 2 倍快。带视频参考时请保持 0，否则音画会不同步。',
    },
    {
      key: 'pitchRate', label: '音调', type: 'number', min: -12, max: 12, step: 1, default: 0,
      description: '往下调声音更低沉，往上调更尖。',
    },
    {
      key: 'loudnessRate', label: '音量', type: 'number', min: -50, max: 100, step: 5, default: 0,
      description: '0 是原始音量；-50 减半，100 加倍。',
    },
    {
      key: 'watermark', label: '结尾水印', type: 'boolean', default: false,
      description: '打开后音频结尾会加一段节奏标识；默认不加。',
    },
  ],
  templates: [
    {
      id: 'seed-audio-volc:tpl-ref',
      name: '参考音色读台词',
      description: '选一段音频，用它本来的声音说话',
      prompt: '@音频1 用这个声音说：今天的雨下得好大啊，你带伞了吗？',
    },
    {
      id: 'seed-audio-volc:tpl-video',
      name: '给视频配音',
      description: '连一段视频 + 一段参考音频，按这个音色给视频配音',
      prompt:
        '旁白必须绑定 @音频1，所有旁白台词都使用这个音色。\n' +
        '旁白（@音频1，语气自然温和，语速平稳）说道：那年夏天，我们一起看过的海，到现在还记得。',
    },
    {
      id: 'seed-audio-volc:tpl-dialog',
      name: '两人对话',
      description: '参考音色 + 描述出来的男声，一来一回',
      prompt:
        '@音频1 用这个甜美轻快的少女声说：你终于回来啦，我等了你好久。\n' +
        '然后一个四十多岁的低沉沙哑中年男人，语速很慢、带着一点疲惫，接着说：路上堵车，我也没办法啊。',
    },
    {
      id: 'seed-audio-volc:tpl-scene',
      name: '纯描述音效',
      description: '不连参考素材也能用：雨夜、街道、远处车流',
      prompt: '雨夜的街道，雨点密密地打在铁皮雨棚上，远处有汽车驶过溅起水花，偶尔一声闷雷。一个年轻男人小声说：这雨，什么时候才停啊。',
    },
  ],
  selectLabel(input) {
    const v = (input && input.values) || {}
    const format = String(v.format || 'mp3').toUpperCase()
    const rate = sampleRateFor(String(v.format || 'mp3'), v.sampleRate)
    const video = input && input.resources && input.resources.video > 0
    const audio = input && input.resources && input.resources.audio > 0
    const mode = video ? '视频配音' : audio ? '参考音色' : '文生音频'
    return format + ' · ' + khzLabel(rate) + ' · ' + mode
  },
  sendLabel(input) {
    const price = priceOf(input)
    if (!price || !Number.isFinite(price)) return '—'
    return '约 ¥' + price.toFixed(2)
  },
}

export default {
  id: 'seed-audio-volc',
  title: '火山引擎 · 音频生成',
  description:
    '豆包 Seed Audio 1.5 官方接口：文本生成音频 + 音视频参考（1 段视频 + 最多 6 段音频），按参考音色给视频配音',
  // 豆包官方品牌图标（与 Agent 图标表里的 doubao 同一个 SVG）。
  // 这里必须写成完整 <svg>，不能只写名字：平台管理列表只认 SVG / 图片地址，
  // 写名字会退回成「火」字兜底（用户 2026-11-17 截图）。
  icon:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">' +
    '<path fill="#1E37FC" d="M5.31 15.756c.172-3.75 1.883-5.999 2.549-6.739-3.26 2.058-5.425 5.658-6.358 8.308v1.12C1.501 21.513 4.226 24 7.59 24a6.59 6.59 0 0 0 2.2-.375c.353-.12.7-.248 1.039-.378.913-.899 1.65-1.91 2.243-2.992-4.877 2.431-7.974.072-7.763-4.5l.002.001z"/>' +
    '<path fill="#37E1BE" d="M22.57 10.283c-1.212-.901-4.109-2.404-7.397-2.8.295 3.792.093 8.766-2.1 12.773a12.782 12.782 0 0 1-2.244 2.992c3.764-1.448 6.746-3.457 8.596-5.219 2.82-2.683 3.353-5.178 3.361-6.66a2.737 2.737 0 0 0-.216-1.084v-.002z"/>' +
    '<path fill="#A569FF" d="M14.303 1.867C12.955.7 11.248 0 9.39 0 7.532 0 5.883.677 4.545 1.807 2.791 3.29 1.627 5.557 1.5 8.125v9.201c.932-2.65 3.097-6.25 6.357-8.307.5-.318 1.025-.595 1.569-.829 1.883-.801 3.878-.932 5.746-.706-.222-2.83-.718-5.002-.87-5.617h.001z"/>' +
    '<path fill="#1E37FC" d="M17.305 4.961a199.47 199.47 0 0 1-1.08-1.094c-.202-.213-.398-.419-.586-.622l-1.333-1.378c.151.615.648 2.786.869 5.617 3.288.395 6.185 1.898 7.396 2.8-1.306-1.275-3.475-3.487-5.266-5.323z"/>' +
    '</svg>',
  config: [
    {
      key: 'arkBaseUrl', label: '服务地址', type: 'string', default: ARK_DEFAULT_BASE,
      placeholder: ARK_DEFAULT_BASE,
      description: '方舟的服务地址，一般不用改。旧版 1.0 的 openspeech 地址不再使用（两代接口不通用）。',
    },
    {
      key: 'apiKey', label: '方舟 API Key', type: 'secret',
      description:
        '方舟控制台「API Key 管理」里创建的那串。注意不是语音合成（openspeech）的 App ID / Access Key，两套不能混用。',
    },
    {
      key: 'model', label: '模型 ID', type: 'string', default: DEFAULT_MODEL,
      placeholder: DEFAULT_MODEL,
      description: '默认 Seed Audio 1.5；开通了推理接入点时也可以填接入点 ID。',
    },
    {
      key: 'videoUploadUrl', label: '视频公网上传地址（可选）', type: 'string', default: '',
      placeholder: 'https://your-domain.com/upload',
      description:
        '参考视频必须是公网地址，方舟才能下载。填了这一项，本地视频会先 POST 到这里换公网地址；' +
        '返回 JSON 里的 url 字段会被使用。',
    },
    {
      key: 'videoUploadToken', label: '上传服务 token（可选）', type: 'secret',
      description: '会作为 Authorization: Bearer <token> 发给你填的上传地址。留空就不带。',
    },
  ],
  actions: [action],

  async submit(actionDef, input) {
    try {
      const values = accountValues(input.values)
      const v = input.values || {}
      if (!keyOf(values)) return { error: authHelp(values) }

      const { audios, video, indexById } = collectMedia(input)
      let prompt = buildPrompt(input, indexById)
      // 连了参考音频却没写 @音频N：补一句，否则模型不知道要学哪段声音
      if (audios.length > 0 && !/@音频\d/.test(prompt)) {
        prompt = '参考 @音频1 的音色、语气和说话方式。\n' + prompt
      }
      prompt = prompt.trim()
      if (!prompt) {
        return { error: '请写一句台词或描述，例如：@音频1 用这个声音说：你好呀。' }
      }
      if ([...prompt].length > MAX_PROMPT) {
        return { error: '提示词太长了（' + [...prompt].length + ' 字），最多 ' + MAX_PROMPT + ' 字' }
      }

      const format = typeof v.format === 'string' && v.format ? v.format : 'mp3'
      for (const a of audios) {
        a.url = await preprocessAudioDataUrl(a.url, a.name)
      }
      const content = [{ type: 'text', text: prompt }]
      if (video) {
        content.push({
          type: 'video_url',
          video_url: { url: await prepareVideo(values, video.url, video.name) },
          role: 'reference_video',
        })
      }
      for (const a of audios) {
        content.push({ type: 'audio_url', audio_url: { url: a.url }, role: 'reference_audio' })
      }

      const body = {
        model: modelOf(values, actionDef),
        content,
        output_format: format,
        audio_config: {
          sample_rate: sampleRateFor(format, v.sampleRate),
          speech_rate: num(v.speechRate, 0),
          pitch_rate: num(v.pitchRate, 0),
          loudness_rate: num(v.loudnessRate, 0),
        },
        watermark: v.watermark === true,
      }

      const res = await callJson(endpointOf(values), {
        method: 'POST',
        body: JSON.stringify(body),
      }, 300000, values)

      const urls = []
      const list = res && res.content && Array.isArray(res.content.audios) ? res.content.audios : []
      for (const item of list) {
        if (item && typeof item.url === 'string' && item.url) urls.push(item.url)
      }
      if (urls.length === 0 && res && typeof res.audio === 'string' && res.audio) {
        // 兼容少数网关 / 老响应：只给 base64 时包成 data URL
        urls.push('data:' + mimeFor(format) + ';base64,' + res.audio)
      }
      if (urls.length === 0) return { error: '生成完成但没有拿到音频地址' }

      const usage = res && res.usage && typeof res.usage === 'object' ? res.usage : {}
      const durMs = Number(usage.final_duration_ms || usage.duration_ms)
      console.log(
        '[seed-audio-volc] 生成完成 ' +
          (Number.isFinite(durMs) && durMs > 0 ? Math.round(durMs / 1000) : '?') +
          ' 秒，音频 ' + urls.length + ' 条，参考音频 ' + audios.length + ' 段' + (video ? '、参考视频 1 段' : ''),
      )
      return { done: true, urls: [...new Set(urls)] }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  },
}

function num(v, fallback) {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : fallback
}

