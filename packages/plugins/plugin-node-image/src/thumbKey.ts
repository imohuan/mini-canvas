/**
 * thumbKey —— 缩略图 / 帧图的**引用名规则**（图片节点预设；通用实现在 @plume-canvas/media-thumb）。
 *
 * 名字里必须编进**所有影响内容的参数**（这条踩过坑）：
 * 2026-10-15 用户实测报的「我在配置中重新设置了最大宽高……它依然使用的是之前的图片」——
 * 当时的名字只有 `t2q80`（档位 + 质量），**没带尺寸**，所以把第二档从 512 改成 1024
 * 名字还是同一个、命中那张 512 的旧图。
 * 现在名字是 `t2w512h512q80`：档位、**目标宽高**、质量，一个都不少。
 *
 * 图片节点的差异：名字总长上限 120，超长直接放弃缓存（不用短哈希兜底）。
 */
import { makeMediaRef, thumbSizeQualityParam } from '@plume-canvas/media-thumb'

export { hash32, sourceKeyOf } from '@plume-canvas/media-thumb'

/** 名字总长上限（超长就退化成「自命名」，调用方按未命中处理） */
export const MAX_REF_LENGTH = 120

/**
 * 一档缩略图的参数串：**档位 + 目标尺寸 + 质量**。
 *
 * 三者缺一不可（见文件头那段「改了宽高还是旧图」的教训）。尺寸为 0/非法时按 0 记，
 * 调用方本来就只在尺寸有效时才生成。
 */
export function thumbRefParam(tier: number, width: number, height: number, quality: number): string {
  return thumbSizeQualityParam(tier, width, height, quality)
}

/**
 * 拼一个引用名。
 * @returns 名字；参数缺失或总长超限 → undefined（调用方按「不缓存、直接生成」处理）
 */
export function makeThumbRef(prefix: string, src: string, param: string): string | undefined {
  return makeMediaRef(prefix, src, param, { maxLength: MAX_REF_LENGTH })
}
