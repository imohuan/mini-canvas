/**
 * audioRefs —— audio 节点“资源引用 → 可播放地址”的入口（纯逻辑，零 Vue / 零 DOM）。
 *
 * 规则统一收在 canvas-data 的 resourceRefs：`resolveMediaSrc`（引用 → 资源服务 →
 * 回退 `data.url`，含「引用本身已是地址」的 isDisplayUrl 兜底）、
 * `readMediaSourceFields`、`resourceResolvePort`。
 * 本文件保留插件原有导出名与类型，作为薄包装委托给 canvas-data。
 */

import {
  readMediaSourceFields,
  resolveMediaSrc,
  resourceResolvePort,
  type MediaSourceFields,
  type ResourceResolvePort,
} from '@plume-canvas/canvas-data'

/** 只认“按名字取服务”这一件事（插件 ctx 与渲染上下文都满足；用 unknown 兼容泛型 tryGet） */
export interface ResourceResolverLike {
  tryGet?(name: string): unknown
  get?(name: string): unknown
}

/** 资源服务里本文件用到的最小形状 */
export type AudioResourcePort = ResourceResolvePort

/** 节点数据里与音频来源相关的两个字段（`resourceId` 与 `url`） */
export type AudioSourceFields = MediaSourceFields

/** 从 ctx 取资源服务；取不到返回 undefined（极简宿主 / 单测桩） */
export function audioResourcePort(ctx: ResourceResolverLike | undefined): AudioResourcePort | undefined {
  return resourceResolvePort(ctx)
}

/** 读节点上的资源引用与显示地址；都不是字符串时给空串 */
export function readAudioSourceFields(data: Record<string, unknown> | undefined): AudioSourceFields {
  return readMediaSourceFields(data)
}

/**
 * 把节点数据换成“现在能直接给播放器的地址”。
 *
 * 解析结果只用于本次播放，调用方不得写回 data。
 */
export async function resolveAudioSrc(
  ctx: ResourceResolverLike | undefined,
  data: Record<string, unknown> | undefined,
): Promise<string> {
  return resolveMediaSrc(ctx, data)
}
