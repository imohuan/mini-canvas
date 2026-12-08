/**
 * 图片缩放的光标锚定计算。
 *
 * MediaViewer 的图片变换是：
 *   translate(offset) scale(scale) rotate(rotation) scaleX(flip)
 * transform-origin 固定在图片中心（也就是舞台中心）。只改 scale 时，图片会围着中心
 * 变大变小；这里反算 offset，让鼠标下面的那个图片点在缩放前后停在原地。
 */

export interface ImageZoomState {
  scale: number
  rotation: number
  flip: boolean
  offsetX: number
  offsetY: number
}

export interface ImageZoomPoint {
  x: number
  y: number
}

interface LinearTransform {
  a: number
  b: number
  c: number
  d: number
}

/** scale + rotate + scaleX 的线性部分（不含 translate）。 */
function linearTransform(state: Pick<ImageZoomState, "scale" | "rotation" | "flip">): LinearTransform {
  const rad = (state.rotation * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const flip = state.flip ? -1 : 1
  return {
    a: state.scale * cos * flip,
    b: -state.scale * sin,
    c: state.scale * sin * flip,
    d: state.scale * cos,
  }
}

/** 屏幕上的一点，对应图片自身坐标里的哪一点（坐标原点 = 变换中心）。 */
export function imagePointAtScreen(
  state: ImageZoomState,
  screen: ImageZoomPoint,
  center: ImageZoomPoint,
): ImageZoomPoint {
  const { a, b, c, d } = linearTransform(state)
  const det = a * d - b * c
  if (!det || !Number.isFinite(det)) return { x: 0, y: 0 }
  const vx = screen.x - center.x - state.offsetX
  const vy = screen.y - center.y - state.offsetY
  return {
    x: (d * vx - b * vy) / det,
    y: (-c * vx + a * vy) / det,
  }
}

/** 图片自身坐标里的一点，变换后落在屏幕的哪个位置。 */
export function screenPointOfImagePoint(
  state: ImageZoomState,
  point: ImageZoomPoint,
  center: ImageZoomPoint,
): ImageZoomPoint {
  const { a, b, c, d } = linearTransform(state)
  return {
    x: center.x + state.offsetX + a * point.x + b * point.y,
    y: center.y + state.offsetY + c * point.x + d * point.y,
  }
}

/**
 * 把图片从当前 scale 缩放到 nextScale，返回新的 offset。
 *
 * pointer 是鼠标屏幕坐标，center 是图片变换中心（舞台中心）的屏幕坐标。
 * 结果是：鼠标压着的那个图片点在缩放后仍然在鼠标下面。
 */
export function zoomOffsetAtPoint(
  state: ImageZoomState,
  nextScale: number,
  pointer: ImageZoomPoint,
  center: ImageZoomPoint,
): Pick<ImageZoomState, "offsetX" | "offsetY"> {
  const anchor = imagePointAtScreen(state, pointer, center)
  const scaled = screenPointOfImagePoint(
    { ...state, scale: nextScale, offsetX: 0, offsetY: 0 },
    anchor,
    center,
  )
  return {
    offsetX: pointer.x - scaled.x,
    offsetY: pointer.y - scaled.y,
  }
}
