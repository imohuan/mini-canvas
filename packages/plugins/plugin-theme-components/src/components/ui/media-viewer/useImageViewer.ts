import { computed, ref } from "vue"
import { zoomOffsetAtPoint, type ImageZoomPoint } from "./imageZoom"

export interface ImageViewerOptions {
  isImage: () => boolean
}

/** 图片/视频变换：缩放、拖拽、旋转、翻转、重置。 */
export function useImageViewer(options: ImageViewerOptions) {
  const MIN_SCALE = 0.25
  const MAX_SCALE = 5

  // ===== 图片变换（AxImageViewer 同款：缩放 / 拖拽 / 旋转 / 翻转） =====
  const scale = ref(1)
  const rotation = ref(0)
  const flip = ref(false)
  const offsetX = ref(0)
  const offsetY = ref(0)
  const dragging = ref(false)
  let dragStartX = 0
  let dragStartY = 0

  const imageStyle = computed(() => ({
    transform: `translate(${offsetX.value}px, ${offsetY.value}px) scale(${scale.value}) rotate(${rotation.value}deg) scaleX(${flip.value ? -1 : 1})`,
    transition: dragging.value ? "none" : "transform 0.2s ease",
  }))

  function resetTransform(): void {
    scale.value = 1
    rotation.value = 0
    flip.value = false
    offsetX.value = 0
    offsetY.value = 0
  }
  function zoomIn(): void { scale.value = Math.min(scale.value + 0.25, MAX_SCALE) }
  function zoomOut(): void { scale.value = Math.max(scale.value - 0.25, MIN_SCALE) }
  function rotateImg(): void { rotation.value = (rotation.value + 90) % 360 }
  function toggleFlip(): void { flip.value = !flip.value }

  /** 视频的旋转 / 翻转：套在**视频舞台盒**上（不碰插件内部的播放状态，也不改视频元素本身） */
  const videoTransform = computed(() => ({
    transform: `rotate(${rotation.value}deg) scaleX(${flip.value ? -1 : 1})`,
    transition: "transform 0.2s ease",
  }))

  /** 图片的变换中心：舞台正中（图片在舞台里 flex 居中，缩放前后中心都不动）。 */
  function stageCenter(e: WheelEvent): ImageZoomPoint | null {
    const root = e.currentTarget as HTMLElement | null
    const stage = root?.querySelector?.(".mv-stage") as HTMLElement | null
    if (!stage) return null
    const rect = stage.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }

  function handleWheel(e: WheelEvent): void {
    if (!options.isImage()) return
    e.preventDefault()
    const nextScale = Math.min(
      Math.max(scale.value + (e.deltaY > 0 ? -0.1 : 0.1), MIN_SCALE),
      MAX_SCALE,
    )
    if (nextScale === scale.value) return
    const center = stageCenter(e)
    if (center) {
      const offset = zoomOffsetAtPoint(
        {
          scale: scale.value,
          rotation: rotation.value,
          flip: flip.value,
          offsetX: offsetX.value,
          offsetY: offsetY.value,
        },
        nextScale,
        { x: e.clientX, y: e.clientY },
        center,
      )
      offsetX.value = offset.offsetX
      offsetY.value = offset.offsetY
    }
    scale.value = nextScale
  }
  function handleMouseDown(e: MouseEvent): void {
    if (!options.isImage()) return
    if ((e.target as HTMLElement).closest(".mv-controls")) return
    dragging.value = true
    dragStartX = e.clientX - offsetX.value
    dragStartY = e.clientY - offsetY.value
  }
  function handleMouseMove(e: MouseEvent): void {
    if (!dragging.value) return
    offsetX.value = e.clientX - dragStartX
    offsetY.value = e.clientY - dragStartY
  }
  function handleMouseUp(): void { dragging.value = false }

  return {
    scale,
    rotation,
    flip,
    offsetX,
    offsetY,
    dragging,
    imageStyle,
    videoTransform,
    resetTransform,
    zoomIn,
    zoomOut,
    rotateImg,
    toggleFlip,
    handleWheel,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
  }
}

