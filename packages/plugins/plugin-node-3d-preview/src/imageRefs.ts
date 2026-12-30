/**
 * imageRefs —— 3D 预览读图片时用的资源引用解析（纯逻辑，零 Vue / 零 DOM）。
 *
 * 契约：节点数据只保存 `resourceId`，显示地址现取；规则统一在 canvas-data 的
 * resourceRefs（`resolveMediaSrc` / `resourceResolvePort`）。本文件保留插件原有导出名。
 */

import {
  isDisplayUrl,
  resolveMediaSrc,
  resourceResolvePort,
  type ResourceResolvePort,
} from '@plume-canvas/canvas-data'

/** 只认“按名字取服务”这一件事（用 unknown 兼容真实 ctx 的泛型 tryGet） */
export interface ResourceResolverLike {
  tryGet?(name: string): unknown
  get?(name: string): unknown
}

export type ImageResourcePort = ResourceResolvePort

/** 从 ctx 取资源服务；取不到返回 undefined */
export function imageResourcePort(ctx: ResourceResolverLike | undefined): ImageResourcePort | undefined {
  return resourceResolvePort(ctx)
}

/**
 * 图片显示地址：`resourceId` 优先，解析不出来再退回 `data.url`。
 * 结果只用于本次渲染，不写回任何节点 data。
 */
export async function resolveImageSrc(
  ctx: ResourceResolverLike | undefined,
  data: Record<string, unknown> | undefined,
): Promise<string> {
  return resolveMediaSrc(ctx, data)
}

/** 能直接交给 `<img>` / 纹理加载器的地址（直接复用数据层那份） */
export { isDisplayUrl }
