<script setup lang="ts">
/**
 * ImageFullscreenOverlay —— 图片节点全屏预览浮层（注册在 overlay 槽，Teleport 到 body）。
 *
 * 视觉整只交给主题注册的 MediaViewer；本组件只把 imagePreviewBus 状态翻译成 item prop。
 */
import { computed } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import { closeImagePreview, imagePreviewItem } from './imagePreviewBus'

defineOptions({ inheritAttrs: false })

const MediaViewer = useUiComponent('mediaViewer')

const viewerItem = computed(() => {
  const current = imagePreviewItem()
  if (!current) return null
  return { name: current.name, kind: current.kind, url: current.url }
})
</script>

<template>
  <Teleport to="body">
    <MediaViewer :item="viewerItem" @close="closeImagePreview()" />
  </Teleport>
</template>
