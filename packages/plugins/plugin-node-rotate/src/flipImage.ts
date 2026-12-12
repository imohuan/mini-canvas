/**
 * flipImage —— 图片节点的水平 / 垂直翻转（像素级重绘，与图片插件 rotateImage 同一套语义）。
 *
 * 为什么放本插件而不改 plugin-node-image：镜像入口只服务本插件的「旋转与镜像」模式；
 * 用到的服务（doc / resources / settings）都是跨插件公共契约，不 import 其它插件（硬规则）。
 *
 * 写回口径与图片插件一致：
 * - 新字节进资源库（resources.put），节点只留 resourceId + 显示地址 `url`；
 * - data 与卡片尺寸在同一次 doc.updateNode 里提交 → 一次撤销退干净；
 * - 环境不支持（node 单测 / 无 canvas）时各步骤安全返回 false，不写坏数据。
 */
import {
  DEFAULT_IMAGE_CARD_LIMITS,
  IMAGE_CARD_LIMIT_KEYS,
  fitMediaCard,
  readMediaCardLimits,
  type MediaCardLimits,
} from '@plume-canvas/plugin-sdk'
import type { Context } from '@plume-canvas/plugin-sdk'

export type FlipAxis = 'horizontal' | 'vertical'

/** 翻转的位图读写口（与图片插件 ExpandBitmapIO 同款设计：抽出来是为了 node 单测可注入假实现） */
export interface FlipBitmapIO {
  load(url: string): Promise<{ source: unknown; width: number; height: number } | null>
  paint(width: number, height: number, axis: FlipAxis, source: unknown): Promise<Blob | null>
  release(source: unknown): void
}

/** 读不到配置时的兜底值（与图片插件同一份来源，经 canvas-base 共享） */
const FALLBACK_LIMITS: MediaCardLimits = DEFAULT_IMAGE_CARD_LIMITS

/**
 * 读源图片的等待上限。
 *
 * 为什么要有（用户 2026-12-12「点了没反应」同类问题）：翻转 / 旋转要先读回原图，
 * 两条路（fetch + createImageBitmap、<img>）原来都没有时限 —— 图片地址挂住时
 * 永远不结束，用户点了按钮就一直"处理中"，只能刷新页面。
 * 本地资源几毫秒就回，给 30 秒足够。
 */
const LOAD_TIMEOUT_MS = 30_000

/**
 * 带时限的 fetch：到点 abort 并按"读不出来"收场。
 *
 * 不用 `AbortSignal.timeout()`：它走的是宿主自己的时钟，单测用假时钟时推不动，
 * 也就钉不住"到点一定结束"这条契约。自己管 setTimeout 更可控。
 */
async function fetchWithTimeout(url: string): Promise<Response> {
  if (typeof AbortController === 'undefined') return fetch(url)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), LOAD_TIMEOUT_MS)
  try {
    return await fetch(url, { signal: ac.signal })
  } finally {
    clearTimeout(timer)
  }
}

/** 本文件用到的 doc / resources / settings 最小形状（按名字取服务，不认具体实现） */
interface DocPort {
  getNode(id: string): { type: string; data: Record<string, unknown> } | undefined
  updateNode(id: string, patch: { data: Record<string, unknown>; size?: { w: number; h: number } }): void
}
interface ResourcesPort {
  put(blob: Blob, opts?: { kind?: string; name?: string }): Promise<string>
  resolve(ref: string): Promise<string | undefined>
}
interface SettingsPort {
  get(key: string): unknown
}

function docOf(ctx: Context): DocPort | undefined {
  try {
    return ctx.get<DocPort>('doc') ?? undefined
  } catch {
    return undefined
  }
}

function resourcesOf(ctx: Context): ResourcesPort | undefined {
  try {
    return ctx.tryGet<ResourcesPort | undefined>('resources') ?? undefined
  } catch {
    return undefined
  }
}

/**
 * 读图片尺寸限制（设置面板可配；读不到用兜底值，不猜）。
 *
 * settings 是内核能力层的**内置服务**（ctx.tryGet('settings') 拿到的是 SettingsStore 真身，
 * get(key) 同步返回），不走 services 表 —— ctx.inject('settings', …) 会被内置服务挡住。
 * 测试要注入自定义读取口走 overrides 参数，与图片插件 readImageFitLimits(svc) 同一条缝。
 */
export function readFitLimits(
  ctx: Context,
  overrides?: { get(key: string): unknown },
): MediaCardLimits {
  const settings: SettingsPort | undefined = overrides ?? (ctx.tryGet<SettingsPort>('settings') as SettingsPort | undefined)
  const host = {
    get<T = unknown>(name: string): T {
      return (name === 'settings' ? settings : undefined) as T
    },
  }
  return readMediaCardLimits(host, IMAGE_CARD_LIMIT_KEYS, FALLBACK_LIMITS)
}

/** 卡片尺寸 = 图片等比 + 最短边 / 最长边；算不出（非法尺寸）返回 undefined → 不动尺寸 */
export function cardSizePatch(
  width: number,
  height: number,
  limits: MediaCardLimits,
): { w: number; h: number } | undefined {
  const fit = fitMediaCard(width, height, limits, FALLBACK_LIMITS)
  return fit ? { w: fit.width, h: fit.height } : undefined
}

/** 「现在能真正读到像素」的地址：`data.url` 优先，只有引用时交给资源服务现取 */
async function displayUrlOf(ctx: Context, data: Record<string, unknown> | undefined): Promise<string | undefined> {
  const direct = typeof data?.url === 'string' ? data.url : ''
  if (direct) return direct
  const ref = typeof data?.resourceId === 'string' ? data.resourceId : ''
  if (!ref) return undefined
  const resources = resourcesOf(ctx)
  if (!resources) return undefined
  try {
    return (await resources.resolve(ref)) || undefined
  } catch {
    return undefined
  }
}

/**
 * 翻转一张图片节点：取图 → 按轴镜像重绘 → 存资源库 → 写回 data + 卡片尺寸（一次写完）。
 * @returns 是否写成功（节点不存在 / 没有图 / 环境不支持 / 资源库缺失 → false）
 */
export async function flipImageNode(
  ctx: Context,
  nodeId: string,
  axis: FlipAxis,
  io: FlipBitmapIO = defaultFlipIO,
): Promise<boolean> {
  const doc = docOf(ctx)
  const node = doc?.getNode(nodeId)
  if (!doc || !node || node.type !== 'image') return false
  const data = node.data ?? {}
  const sourceUrl = await displayUrlOf(ctx, data)
  if (!sourceUrl) {
    ctx.tryGet<{ notify(m: string, o?: object): unknown }>('canvas')?.notify('翻转失败：取不到图片地址', { followPointer: true, durationMs: 0 })
    return false
  }
  const loaded = await io.load(sourceUrl)
  if (!loaded || !(loaded.width > 0) || !(loaded.height > 0)) {
    if (loaded) io.release(loaded.source)
    ctx.tryGet<{ notify(m: string, o?: object): unknown }>('canvas')?.notify('翻转失败：图片读不出来', { followPointer: true, durationMs: 0 })
    return false
  }
  let blob: Blob | null = null
  try {
    blob = await io.paint(loaded.width, loaded.height, axis, loaded.source)
  } finally {
    io.release(loaded.source)
  }
  if (!blob) return false
  const resources = resourcesOf(ctx)
  if (!resources?.put) {
    ctx.tryGet<{ notify(m: string, o?: object): unknown }>('canvas')?.notify('翻转失败：资源库不可用', { followPointer: true, durationMs: 0 })
    return false
  }
  let resourceId = ''
  try {
    resourceId = await resources.put(blob, { kind: 'image' })
  } catch {
    ctx.tryGet<{ notify(m: string, o?: object): unknown }>('canvas')?.notify('翻转失败：资源库写入出错', { followPointer: true, durationMs: 0 })
    return false
  }
  if (!resourceId) {
    ctx.tryGet<{ notify(m: string, o?: object): unknown }>('canvas')?.notify('翻转失败：资源库没有返回引用', { followPointer: true, durationMs: 0 })
    return false
  }
  let displayUrl: string | undefined
  try {
    displayUrl = (await resources.resolve(resourceId)) || undefined
  } catch {
    displayUrl = undefined
  }
  if (!displayUrl) {
    ctx.tryGet<{ notify(m: string, o?: object): unknown }>('canvas')?.notify('翻转失败：新地址解析不出来', { followPointer: true, durationMs: 0 })
    return false
  }
  // 翻转不换宽高，但卡片尺寸仍按上限重算（原节点可能是按旧上限/手工调过的尺寸）
  const size = cardSizePatch(loaded.width, loaded.height, readFitLimits(ctx))
  doc.updateNode(nodeId, {
    data: {
      ...data,
      resourceId,
      url: displayUrl,
      imageWidth: loaded.width,
      imageHeight: loaded.height,
      imageSize: undefined,
    },
    ...(size ? { size } : {}),
  })
  return true
}

/** 释放位图（ImageBitmap 需要显式 close，<img> 不用） */
function releaseSource(source: unknown): void {
  const maybe = source as { close?: () => void } | undefined
  if (typeof maybe?.close === 'function') maybe.close()
}

/** 生产实现：全部走浏览器原生能力（fetch + createImageBitmap，退回 <img>；node 环境返回 null） */
export const defaultFlipIO: FlipBitmapIO = {
  async load(url: string): Promise<{ source: unknown; width: number; height: number } | null> {
    if (typeof document === 'undefined') return null
    // 主路：fetch + createImageBitmap（跨域 blob 更稳）；失败（CSP/网络/dataURL 限制）退回 <img> 解码
    if (typeof createImageBitmap === 'function' && typeof fetch === 'function') {
      try {
        const res = await fetchWithTimeout(url)
        if (res.ok) {
          const blob = await res.blob()
          const bitmap = await createImageBitmap(blob)
          return { source: bitmap as unknown, width: bitmap.width, height: bitmap.height }
        }
      } catch {
        /* 落到 <img> 退路 */
      }
    }
    return new Promise((resolve) => {
      const img = new Image()
      /**
       * <img> 退路同样要有时限（用户 2026-12-12「点了没反应」同类问题）：
       * 图片地址挂住（CDN 半死 / 跨域卡住）时 onload / onerror 都不触发，
       * 翻转 / 旋转就永远停在"处理中"，用户只能刷新页面。
       * 到点按"读不出来"收场，调用方本来就有对应提示。
       */
      const timer = setTimeout(() => {
        img.onload = null
        img.onerror = null
        resolve(null)
      }, LOAD_TIMEOUT_MS)
      img.onload = () => {
        clearTimeout(timer)
        resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight })
      }
      img.onerror = () => {
        clearTimeout(timer)
        resolve(null)
      }
      img.src = url
    })
  },
  async paint(width: number, height: number, axis: FlipAxis, source: unknown): Promise<Blob | null> {
    if (typeof document === 'undefined' || width <= 0 || height <= 0) return null
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const c2d = canvas.getContext('2d')
    if (!c2d) return null
    c2d.save()
    if (axis === 'horizontal') {
      c2d.translate(width, 0)
      c2d.scale(-1, 1)
    } else {
      c2d.translate(0, height)
      c2d.scale(1, -1)
    }
    c2d.drawImage(source as CanvasImageSource, 0, 0)
    c2d.restore()
    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob && blob.size > 0 ? blob : null), 'image/png')
    })
  },
  release(source: unknown): void {
    releaseSource(source)
  },
}
