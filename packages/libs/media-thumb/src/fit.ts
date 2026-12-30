/**
 * fit —— 「等比缩进目标框」的通用实现（纯逻辑：零 Vue / 零 DOM）。
 *
 * 图片与视频缩略图都用同一套规则：
 * - 只缩不放（放大只会更糊、还更占内存）；
 * - 目标框只是上限，输出尺寸按源画面比例算，不拉伸、不裁切；
 * - 源尺寸拿不到（0 / 非法 / 缺失）返回 null，调用方据此跳过生成、继续用原图。
 */
import type { BoxSize } from './types'

export interface FitResult {
  width: number
  height: number
  scaled: boolean
}

/** 等比缩放后装进 `box` 的实际尺寸；只缩不放 */
export function fitIntoBox(sourceWidth: unknown, sourceHeight: unknown, box: BoxSize): FitResult | null {
  if (typeof sourceWidth !== 'number' || typeof sourceHeight !== 'number') return null
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight)) return null
  if (sourceWidth <= 0 || sourceHeight <= 0) return null
  const boxW = Math.max(1, Math.round(box.width))
  const boxH = Math.max(1, Math.round(box.height))
  const ratio = Math.min(boxW / sourceWidth, boxH / sourceHeight, 1)
  return {
    width: Math.max(1, Math.round(sourceWidth * ratio)),
    height: Math.max(1, Math.round(sourceHeight * ratio)),
    scaled: ratio < 1,
  }
}

/** 同 fitIntoBox，但只返回尺寸（调用方不需要知道是否缩放） */
export function fitFrameIntoBox(
  sourceWidth: unknown,
  sourceHeight: unknown,
  box: BoxSize,
): { width: number; height: number } | null {
  const fit = fitIntoBox(sourceWidth, sourceHeight, box)
  return fit ? { width: fit.width, height: fit.height } : null
}
