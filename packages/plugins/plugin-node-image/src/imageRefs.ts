/**
 * imageRefs —— image 节点“资源引用 → 可显示地址”的入口（纯逻辑，零 Vue / 零 DOM）。
 *
 * 规则统一收在 canvas-data 的 resourceRefs：
 * - 节点数据只保存持久资源引用 `resourceId`；
 * - 显示地址统一是 `data.url`，每次现取、不写回 data；
 * - 解析顺序（引用 → 资源服务 → 回退 data.url）只有 `resolveMediaSrc` 一处实现。
 *
 * 本文件只保留插件原有的导出名与类型，作为薄包装委托给 canvas-data，保证调用方与测试不变。
 */

import {
  readMediaSourceFields,
  resolveMediaSrc,
  resourceResolvePort,
  type MediaSourceFields,
  type ResourceResolvePort,
} from '@plume-canvas/canvas-data'

/**
 * 只认 "按名字取服务" 这一件事（插件 ctx 与渲染上下文都满足）。
 *
 * 刻意用 `unknown` 而不是泛型：真实 ctx 的 tryGet 是泛型方法，泛型签名
 * 无法直接赋给“泛型接口字段”，写窄了会让调用方（含测试桩）类型不兼容。
 */
export interface ResourceResolverLike {
  tryGet?(name: string): unknown
  get?(name: string): unknown
}

/** 资源服务里本文件用到的最小形状 */
export type ImageResourcePort = ResourceResolvePort

/** 节点数据里与图片来源相关的两个字段（`resourceId` 与 `url`） */
export type ImageSourceFields = MediaSourceFields

/** 从 ctx 取资源服务；取不到返回 undefined（极简宿主 / 单测桩） */
export function imageResourcePort(ctx: ResourceResolverLike | undefined): ImageResourcePort | undefined {
  return resourceResolvePort(ctx)
}

/** 读节点上的资源引用与显示地址；都不是字符串时给空串 */
export function readImageSourceFields(data: Record<string, unknown> | undefined): ImageSourceFields {
  return readMediaSourceFields(data)
}

/**
 * 把节点数据换成“现在能直接给 <img src> 的地址”。
 *
 * 返回值只用于本次渲染，调用方不得写回 data ——“只存 ID”这条规矩靠这一点成立。
 */
export async function resolveImageSrc(
  ctx: ResourceResolverLike | undefined,
  data: Record<string, unknown> | undefined,
): Promise<string> {
  return resolveMediaSrc(ctx, data)
}
