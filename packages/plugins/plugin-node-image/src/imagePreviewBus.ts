/**
 * imagePreviewBus —— 图片节点全屏预览的会话状态（module 级共享响应式，零 DOM）。
 *
 * 浮层与命令发起方是兄弟组件，只共享模块级 ref；与视频的 mediaPreviewBus 同一条设计。
 */
import { ref } from 'vue'

export interface ImagePreviewItem {
  name: string
  kind: 'image'
  url: string
}

const current = ref<ImagePreviewItem | null>(null)

export function openImagePreview(item: ImagePreviewItem): void {
  current.value = item
}

export function closeImagePreview(): void {
  current.value = null
}

export function imagePreviewItem(): ImagePreviewItem | null {
  return current.value
}
