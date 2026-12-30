/**
 * audioRefs —— audio 节点“资源引用 → 可播放地址”的唯一解析处（纯逻辑，零 Vue / 零 DOM）。
 *
 * 目标形态：节点数据只保存持久资源引用 `resourceId`；播放地址现取、不写回 data。
 * 读 `data.url` / `resourceId`（用户 2026-12-02 统一字段）。
 */
import { isDisplayUrl } from '@plume-canvas/canvas-data'

/** 只认“按名字取服务”这一件事（插件 ctx 与渲染上下文都满足；用 unknown 兼容泛型 tryGet） */
export interface ResourceResolverLike {
  tryGet?(name: string): unknown
  get?(name: string): unknown
}

/** 资源服务里本文件用到的最小形状 */
export interface AudioResourcePort {
  resolve(ref: string): Promise<string | undefined>
}

/** 从 ctx 取资源服务；取不到返回 undefined（极简宿主 / 单测桩） */
export function audioResourcePort(ctx: ResourceResolverLike | undefined): AudioResourcePort | undefined {
  if (!ctx) return undefined
  const port = (typeof ctx.tryGet === 'function'
    ? ctx.tryGet('resources')
    : typeof ctx.get === 'function'
      ? ctx.get('resources')
      : undefined) as AudioResourcePort | undefined
  return port && typeof port.resolve === 'function' ? port : undefined
}

/** 节点数据里与音频来源相关的两个字段（用户 2026-12-02 统一：地址一律是 `url`） */
export interface AudioSourceFields {
  /** 持久资源引用 */
  resourceId: string
  /** 显示地址（`data.url`） */
  url: string
}

/** 读节点上的资源引用与显示地址；都不是字符串时给空串 */
export function readAudioSourceFields(data: Record<string, unknown> | undefined): AudioSourceFields {
  const resourceId = typeof data?.resourceId === 'string' ? data.resourceId : ''
  const url = typeof data?.url === 'string' ? data.url : ''
  return { resourceId, url }
}

/**
 * 把节点数据换成“现在能直接给播放器的地址”。
 *
 * 顺序：`resourceId` → 资源服务 resolve → 取不到时回退 `data.url`。
 * 解析结果只用于本次播放，调用方不得写回 data。
 */
export async function resolveAudioSrc(
  ctx: ResourceResolverLike | undefined,
  data: Record<string, unknown> | undefined,
): Promise<string> {
  const { resourceId, url: directUrl } = readAudioSourceFields(data)
  if (!resourceId) return directUrl
  // 旧写入方可能把已解析好的地址塞进 resourceId：它本身就是地址，不必再问资源服务。
  if (isDisplayUrl(resourceId)) return resourceId
  const port = audioResourcePort(ctx)
  if (port) {
    try {
      const url = await port.resolve(resourceId)
      if (url) return url
    } catch {
      // 资源服务异常按“取不到”处理
    }
  }
  return directUrl // 资源已删 / 极简宿主：用节点上的显示地址兜底
}

