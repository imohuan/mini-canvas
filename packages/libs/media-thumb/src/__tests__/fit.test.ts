import { describe, expect, it } from 'vitest'
import { fitFrameIntoBox, fitIntoBox } from '../fit'

describe('fitIntoBox：等比装框、只缩不放', () => {
  it('等比缩放并标记 scaled', () => {
    expect(fitIntoBox(4000, 3000, { width: 512, height: 512 })).toEqual({ width: 512, height: 384, scaled: true })
    expect(fitIntoBox(900, 1600, { width: 512, height: 512 })).toEqual({ width: 288, height: 512, scaled: true })
  })

  it('本来就更小 → 原样（不放大）', () => {
    expect(fitIntoBox(100, 80, { width: 512, height: 512 })).toEqual({ width: 100, height: 80, scaled: false })
    expect(fitIntoBox(1600, 800, { width: 1600, height: 800 })).toEqual({ width: 1600, height: 800, scaled: false })
  })

  it('目标框是上限，输出尺寸按画面比例（16:9 不拉伸）', () => {
    expect(fitIntoBox(1280, 720, { width: 512, height: 512 })).toEqual({ width: 512, height: 288, scaled: true })
    expect(fitIntoBox(720, 1280, { width: 512, height: 512 })).toEqual({ width: 288, height: 512, scaled: true })
  })

  it('源尺寸拿不到 → null', () => {
    expect(fitIntoBox(0, 0, { width: 512, height: 512 })).toBeNull()
    expect(fitIntoBox(NaN, 100, { width: 512, height: 512 })).toBeNull()
    expect(fitIntoBox(undefined, 100, { width: 512, height: 512 })).toBeNull()
    expect(fitIntoBox(100, Infinity, { width: 512, height: 512 })).toBeNull()
    expect(fitIntoBox(-5, 10, { width: 512, height: 512 })).toBeNull()
  })

  it('非法目标框按最小 1px 处理', () => {
    expect(fitIntoBox(100, 100, { width: 0, height: 0 })).toEqual({ width: 1, height: 1, scaled: true })
  })
})

describe('fitFrameIntoBox：同规则，只返回尺寸', () => {
  it('与 fitIntoBox 一致但不带 scaled', () => {
    expect(fitFrameIntoBox(1920, 1080, { width: 512, height: 512 })).toEqual({ width: 512, height: 288 })
    expect(fitFrameIntoBox(1600, 800, { width: 1600, height: 800 })).toEqual({ width: 1600, height: 800 })
    expect(fitFrameIntoBox(100, 50, { width: 512, height: 512 })).toEqual({ width: 100, height: 50 })
  })

  it('源尺寸拿不到 → null', () => {
    expect(fitFrameIntoBox(0, 0, { width: 512, height: 512 })).toBeNull()
    expect(fitFrameIntoBox(undefined, 100, { width: 512, height: 512 })).toBeNull()
  })
})
