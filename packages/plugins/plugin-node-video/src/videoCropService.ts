/**
 * videoCropService —— 视频"真裁剪"的前端入口（调后台 ffmpeg 插件）。
 *
 * ## 为什么要走后台
 *
 * 浏览器里没有能重编码的现成能力：MediaRecorder 只能实时重录（要播完整段、体积不可控），
 * wasm 版 ffmpeg 又是一个几十 MB 的依赖。后台本来就有 ffmpeg，裁剪交给它才是"真的换了文件"。
 *
 * ## 分工（别越界）
 *
 * - **后台**：读源视频 → ffmpeg crop 重编码 → 写进画布资源 → 返回新地址。**不写节点**。
 * - **前端（本文件）**：发起请求 → 拿到新地址 → 由调用方经 doc 写节点（进撤销栈、自动保存）。
 *
 * 节点数据归前端，是因为撤销 / 保存 / 实时同步都在前端那一侧；后台写节点会把一件事拆成两条历史。
 *
 * ## 失败即回落
 *
 * 后台没装插件、源视频是外链或本地 blob、ffmpeg 不存在……这些都返回 undefined，
 * 调用方按原来的"取景式裁剪"处理（记 cropRect，CSS 放大）。宁可退化成旧行为，也不让按钮点了没反应。
 */
import { withAdminToken } from '@plume-canvas/plugin-sdk'
import type { Rect } from './videoCrop'

/** 后台裁剪接口（插件 server/plugin-video-crop.js 提供） */
const CROP_ENDPOINT = '/api/video-crop'
/** 后台按时间切段接口（同一个插件提供） */
const CUT_ENDPOINT = '/api/video-cut'
/** 后台抽音轨接口（同一个插件提供） */
const AUDIO_ENDPOINT = '/api/video-audio'
/** 探测接口：判断后台有没有装真裁剪插件 */
const PING_ENDPOINT = '/api/video-crop/ping'
/** 单次请求的等待上限（大视频转码要时间；超过就放弃并回落） */
const CROP_TIMEOUT_MS = 120_000
/**
 * 探测后台能力（`/api/video-crop/ping`）的等待上限。
 *
 * 为什么必须很短（用户 2026-12-12「点了没反应」同类问题）：
 * 这条探测没有超时 —— 后台半死（连得上但迟迟不回包）时 `fetch` 永远不结束，
 * 用户点「裁剪 / 切段 / 抽音轨」就一直转圈，只能刷新页面。
 * 探测只是问"有没有"，正常几毫秒就回，给 5 秒足够。
 */
const PING_TIMEOUT_MS = 5_000
/** 源视频超过这个大小就不走后台（几十兆以上的转码要很久，阻塞体验） */
const MAX_SOURCE_BYTES = 200 * 1024 * 1024
/** 「不可用」结果的重试间隔：一次网络抖动不能把后台能力永久判死 */
export const BACKEND_PROBE_RETRY_MS = 30_000

/** 源视频字节数是否超过后台转码上限（未知大小不算超限，由后台读文件后再兜底） */
export function isSourceTooLarge(bytes: unknown): boolean {
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes > MAX_SOURCE_BYTES
}

export interface BackendCropResult {
  /** 新视频的同源地址（写进节点 `url` 用） */
  url: string
  /** 新视频的持久引用（写进节点 resourceId 用） */
  resourceId?: string
  /** 裁后画面尺寸（视频像素） */
  width: number
  height: number
}

/** 后台时间切段的结果：画面尺寸不变，所以只有地址与长度 */
export interface BackendCutResult {
  /** 新视频的同源地址（写进节点 `url` 用） */
  url: string
  /** 新视频的持久引用（写进节点 resourceId 用） */
  resourceId?: string
  /** 切出来的这一段有多长（秒） */
  duration: number
}

/** 后台抽音轨的结果：一段 mp3 的地址与长度 */
export interface BackendAudioResult {
  /** 新音频的同源地址 */
  url: string
  /** 新音频的持久引用（写进音频节点的 resourceId） */
  resourceId?: string
  /** 音频有多长（秒）；量不到为 0（调用方按需再读） */
  duration: number
}

/**
 * 后台给的失败原因（给人看的一句话）。
 *
 * 为什么单独写回调用方：后台已经把「为什么不行」说得很具体
 * （槽位名不认 / 源不是画布资源 / 文件不存在 / busy / ffmpeg 退出码），
 * 前端截成一句笼统的"后台处理失败"，用户就失去了判断下一步的依据
 * （本轮用户正是被那句笼统文案卡住，以为功能坏了）。
 */
export interface BackendFailure {
  /** 后台原文（不是前端编的） */
  message: string
  /** HTTP 状态；网络层失败时为 0 */
  status: number
}

/** 后台响应体里取错误文案（缺省给一句可读的兜底） */
function backendErrorOf(body: { error?: unknown; message?: unknown } | null, status: number): BackendFailure {
  const message =
    (typeof body?.message === 'string' && body.message.trim()) ||
    (typeof body?.error === 'string' && body.error.trim()) ||
    '后台处理失败（HTTP ' + status + '）'
  return { message, status }
}

/** 当前画布 id：URL `?canvas=` 优先，其次 hash 路由 `#/canvas/<id>`；都没有用 default（与全仓同一判据） */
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

/**
 * 后台是否具备真裁剪能力（装了这个插件、接口活着）。
 *
 * 成功结果在页面生命周期内缓存；失败只缓存一段时间（BACKEND_PROBE_RETRY_MS），
 * 否则一次瞬时网络抖动会把后台能力永久判成不可用，用户之后所有操作都只能回落。
 */
let backendAvailable: boolean | null = null
let backendCheckedAt = 0

export async function canCropOnBackend(): Promise<boolean> {
  if (backendAvailable === true) return true
  if (backendAvailable === false && Date.now() - backendCheckedAt < BACKEND_PROBE_RETRY_MS) return false
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), PING_TIMEOUT_MS) : null
  try {
    const res = await fetch(PING_ENDPOINT, { method: 'GET', ...(controller ? { signal: controller.signal } : {}) })
    backendAvailable = res.ok
  } catch {
    // 超时 / 连不上 / 404 都算"暂时没有"：调用点各自有回落，过一会儿重新探测
    backendAvailable = false
  } finally {
    backendCheckedAt = Date.now()
    if (timer) clearTimeout(timer)
  }
  return backendAvailable
}

/** 仅测试用：清掉探针缓存 */
export function resetCropBackendProbe(): void {
  backendAvailable = null
  backendCheckedAt = 0
}

/**
 * 请求后台把视频按框裁成新文件。
 *
 * @param srcUrl  节点当前的**可显示地址**（同源 `/api/canvases/<画布>/resources/<hash>`）
 * @param rect    视频像素坐标的裁剪框
 * @returns 成功给新地址；后台不可用 / 源不是画布资源 / 转码失败 → undefined（调用方回落）
 */
export async function cropVideoOnBackend(input: {
  nodeId: string
  srcUrl: string
  rect: Rect
  /** 源视频字节数（调用方从节点 data.videoSize 提供；超限不发送请求） */
  sourceBytes?: number
  /** 后台给了明确失败原因时回调（调用方据此把原因写到占位节点上） */
  onFailure?: (failure: BackendFailure) => void
}): Promise<BackendCropResult | undefined> {
  if (!input.nodeId || !input.srcUrl) return undefined
  if (isSourceTooLarge(input.sourceBytes)) {
    input.onFailure?.({ message: '源视频超过 200MB，不走上后台转码（请改用较小的视频）', status: 413 })
    return undefined
  }
  if (!(await canCropOnBackend())) return undefined

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), CROP_TIMEOUT_MS) : null
  try {
    const res = await fetch(CROP_ENDPOINT, {
      method: 'POST',
      headers: withAdminToken({ 'content-type': 'application/json' }),
      credentials: 'include',
      body: JSON.stringify({
        canvasId: currentCanvasId(),
        nodeId: input.nodeId,
        srcUrl: input.srcUrl,
        rect: {
          x: Math.round(input.rect.x),
          y: Math.round(input.rect.y),
          width: Math.round(input.rect.width),
          height: Math.round(input.rect.height),
        },
      }),
      ...(controller ? { signal: controller.signal } : {}),
    })
    const body = (await res.json().catch(() => null)) as
      | { ok?: boolean; url?: string; resourceId?: string; width?: number; height?: number; error?: string }
      | null
    if (!res.ok || !body?.ok || typeof body.url !== 'string') {
      input.onFailure?.(backendErrorOf(body, res.status))
      return undefined
    }
    if (typeof body.width !== 'number' || typeof body.height !== 'number' || body.width <= 0 || body.height <= 0) {
      input.onFailure?.({ message: '后台没返回裁剪后的画面尺寸', status: res.status })
      return undefined
    }
    return {
      url: body.url,
      ...(typeof body.resourceId === 'string' && body.resourceId ? { resourceId: body.resourceId } : {}),
      width: body.width,
      height: body.height,
    }
  } catch (err) {
    input.onFailure?.({ message: '连不上后台：' + (err instanceof Error ? err.message : String(err)), status: 0 })
    return undefined
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/** 源视频大小上限（供调用方判断要不要走后台；本地文件拿得到 size 才有意义） */
export const BACKEND_CROP_MAX_SOURCE_BYTES = MAX_SOURCE_BYTES

/**
 * 请求后台把视频按时间切成一个新文件（真剪辑：文件里只剩这一段）。
 *
 * 与裁剪共用同一个后台插件、同一个探针：能力判断问的是「这台后台有没有 ffmpeg 插件」，
 * 与操作是裁画面还是切时间无关。
 *
 * @param start 起始秒；@param end 结束秒
 * @returns 成功给新地址与长度；后台不可用 / 源不是画布资源 / 转码失败 → undefined（调用方回落）
 */
export async function cutVideoOnBackend(input: {
  nodeId: string
  srcUrl: string
  start: number
  end: number
  /** 源视频字节数（调用方从节点 data.videoSize 提供；超限不发送请求） */
  sourceBytes?: number
  /** 后台给了明确失败原因时回调（调用方据此把原因写到占位节点上） */
  onFailure?: (failure: BackendFailure) => void
}): Promise<BackendCutResult | undefined> {
  if (!input.nodeId || !input.srcUrl) return undefined
  if (!(input.end > input.start)) return undefined
  if (isSourceTooLarge(input.sourceBytes)) {
    input.onFailure?.({ message: '源视频超过 200MB，不走上后台转码（请改用较小的视频）', status: 413 })
    return undefined
  }
  if (!(await canCropOnBackend())) return undefined

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), CROP_TIMEOUT_MS) : null
  try {
    const res = await fetch(CUT_ENDPOINT, {
      method: 'POST',
      headers: withAdminToken({ 'content-type': 'application/json' }),
      credentials: 'include',
      body: JSON.stringify({
        canvasId: currentCanvasId(),
        nodeId: input.nodeId,
        srcUrl: input.srcUrl,
        start: input.start,
        end: input.end,
      }),
      ...(controller ? { signal: controller.signal } : {}),
    })
    const body = (await res.json().catch(() => null)) as
      | { ok?: boolean; url?: string; resourceId?: string; duration?: number; error?: string }
      | null
    if (!res.ok || !body?.ok || typeof body.url !== 'string') {
      input.onFailure?.(backendErrorOf(body, res.status))
      return undefined
    }
    if (typeof body.duration !== 'number' || !(body.duration > 0)) {
      input.onFailure?.({ message: '后台没返回剪辑后的时长', status: res.status })
      return undefined
    }
    return {
      url: body.url,
      ...(typeof body.resourceId === 'string' && body.resourceId ? { resourceId: body.resourceId } : {}),
      duration: body.duration,
    }
  } catch (err) {
    input.onFailure?.({ message: '连不上后台：' + (err instanceof Error ? err.message : String(err)), status: 0 })
    return undefined
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/**
 * 请求后台把视频的音轨抽成 mp3（视频 → 音频）。
 *
 * 与裁剪 / 切段共用同一条探针与同一个「同节点只跑一个任务」的判重：
 * 它们动的是同一份源文件的转码，两条同时跑只会互相拖慢（后台会回 409 busy）。
 *
 * @returns 成功给新地址与长度；后台不可用 / 源不是画布资源 / 没有音轨 → undefined（原因经 onFailure 回传）
 */
export async function extractAudioOnBackend(input: {
  nodeId: string
  srcUrl: string
  /** 源视频字节数（调用方从节点 data.videoSize 提供；超限不发送请求） */
  sourceBytes?: number
  /** 后台给了明确失败原因时回调（调用方据此把原因写到占位节点上） */
  onFailure?: (failure: BackendFailure) => void
}): Promise<BackendAudioResult | undefined> {
  if (!input.nodeId || !input.srcUrl) return undefined
  if (isSourceTooLarge(input.sourceBytes)) {
    input.onFailure?.({ message: '源视频超过 200MB，不走上后台转码（请改用较小的视频）', status: 413 })
    return undefined
  }
  if (!(await canCropOnBackend())) return undefined

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), CROP_TIMEOUT_MS) : null
  try {
    const res = await fetch(AUDIO_ENDPOINT, {
      method: 'POST',
      headers: withAdminToken({ 'content-type': 'application/json' }),
      credentials: 'include',
      body: JSON.stringify({
        canvasId: currentCanvasId(),
        nodeId: input.nodeId,
        srcUrl: input.srcUrl,
      }),
      ...(controller ? { signal: controller.signal } : {}),
    })
    const body = (await res.json().catch(() => null)) as
      | { ok?: boolean; url?: string; resourceId?: string; duration?: number; error?: string; message?: string }
      | null
    if (!res.ok || !body?.ok || typeof body.url !== 'string') {
      input.onFailure?.(backendErrorOf(body, res.status))
      return undefined
    }
    return {
      url: body.url,
      ...(typeof body.resourceId === 'string' && body.resourceId ? { resourceId: body.resourceId } : {}),
      duration: typeof body.duration === 'number' && body.duration > 0 ? body.duration : 0,
    }
  } catch (err) {
    input.onFailure?.({ message: '连不上后台：' + (err instanceof Error ? err.message : String(err)), status: 0 })
    return undefined
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}
