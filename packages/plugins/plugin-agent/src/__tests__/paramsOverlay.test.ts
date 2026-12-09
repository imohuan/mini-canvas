import { describe, expect, it } from 'vitest'
import { paramsOverlayPosition } from '../ui/render/paramsOverlay.js'

const rect = { left: 20, top: 10, right: 140, bottom: 42, width: 120, height: 32 }

describe('宿主参数浮层定位', () => {
  it('默认贴在按钮下方，并夹在视口内', () => {
    expect(paramsOverlayPosition({ left: 100, top: 100 }, rect, { width: 1200, height: 800 })).toEqual({
      left: 120,
      top: 146,
      width: 340,
      maxHeight: 420,
      placement: 'below',
    })
  })

  it('下方不够时向上翻，右侧超出时向左夹', () => {
    const out = paramsOverlayPosition({ left: 900, top: 520 }, rect, { width: 1000, height: 620 })
    expect(out.placement).toBe('above')
    expect(out.left).toBe(648)
    expect(out.top).toBe(106)
  })
})
