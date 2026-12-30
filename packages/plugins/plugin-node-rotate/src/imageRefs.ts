/**
 * imageRefs —— 读 image 节点「有没有图」的两个来源字段（委托 canvas-data 的 readMediaSourceFields）。
 *
 * 为什么不 import plugin-node-image 的同名文件：插件之间不互相 import 是硬规则；
 * 字段读取规则统一在 canvas-data 的 resourceRefs，这里只保留插件原有导出名。
 */
import { readMediaSourceFields, type MediaSourceFields } from '@plume-canvas/canvas-data'

/** 持久资源引用与显示地址 */
export type ImageSourceFields = MediaSourceFields

/** 读节点上的资源引用与显示地址；都不是字符串时给空串 */
export function readImageSourceFields(data: Record<string, unknown> | undefined): ImageSourceFields {
  return readMediaSourceFields(data)
}
