import { describe, expect, it } from "vitest"
import {
  imagePointAtScreen,
  screenPointOfImagePoint,
  zoomOffsetAtPoint,
  type ImageZoomPoint,
  type ImageZoomState,
} from "../media-viewer/imageZoom"

const CENTER: ImageZoomPoint = { x: 500, y: 400 }

function state(overrides: Partial<ImageZoomState> = {}): ImageZoomState {
  return { scale: 1, rotation: 0, flip: false, offsetX: 0, offsetY: 0, ...overrides }
}

function expectPinned(
  before: ImageZoomState,
  nextScale: number,
  pointer: ImageZoomPoint,
): void {
  const anchor = imagePointAtScreen(before, pointer, CENTER)
  const offset = zoomOffsetAtPoint(before, nextScale, pointer, CENTER)
  const after = { ...before, scale: nextScale, ...offset }
  const landed = screenPointOfImagePoint(after, anchor, CENTER)
  expect(landed.x).toBeCloseTo(pointer.x, 6)
  expect(landed.y).toBeCloseTo(pointer.y, 6)
}

describe("全屏图片以鼠标为中心缩放", () => {
  it("未旋转时，鼠标下的点在放大后仍停在原处", () => {
    const before = state()
    const pointer = { x: 620, y: 310 }
    expect(zoomOffsetAtPoint(before, 1.5, pointer, CENTER)).toEqual({
      offsetX: -60,
      offsetY: 45,
    })
    expectPinned(before, 1.5, pointer)
  })

  it("缩小同样钉住鼠标下的点", () => {
    expectPinned(state({ scale: 2, offsetX: 40, offsetY: -30 }), 0.5, { x: 430, y: 520 })
  })

  it("旋转 + 镜像之后，缩放仍钉住鼠标下的点", () => {
    expectPinned(
      state({ scale: 1.2, rotation: 90, flip: true, offsetX: 35, offsetY: -20 }),
      2.4,
      { x: 640, y: 280 },
    )
  })
})
