/**
 * 可视化节点快捷键（用户 2026-11-27）：j 聚焦内容、k 全屏。
 *
 * 这里钉住两条契约：
 *   1. 只有「恰好选中一个可视化节点」才接管，其余一律让位（不抢别人的 j / k）；
 *   2. 聚焦参数必须是「四周 50px、不避界面条、不含节点上下控制栏」——
 *      多一个字少一个字都是行为变化（用户明确要求「只聚焦节点内容」）。
 */
import { describe, expect, it } from 'vitest'
import { UI_FOCUS_PADDING, resolveUiCommandTarget, uiFocusFitOptions } from '../nodeUiShortcuts'
import { computeFitTo } from '@plume-canvas/canvas-render'

const UI = 'ui'
const typeOf = (id: string): string | undefined =>
  ({ a: UI, b: 'image', c: UI } as Record<string, string>)[id]

describe('可视化节点快捷键目标判定', () => {
  it('恰好选中一个可视化节点 → 归它', () => {
    expect(resolveUiCommandTarget(['a'], typeOf, UI)).toBe('a')
  })

  it('没选中 / 选中别的类型 / 多选 → 让位', () => {
    expect(resolveUiCommandTarget([], typeOf, UI)).toBe('')
    expect(resolveUiCommandTarget(['b'], typeOf, UI)).toBe('')
    expect(resolveUiCommandTarget(['a', 'c'], typeOf, UI)).toBe('')
  })

  it('选中集里是幽灵 id（节点已删）→ 让位', () => {
    expect(resolveUiCommandTarget(['gone'], typeOf, UI)).toBe('')
  })
})

describe('聚焦参数', () => {
  it('★ 四周 50px，不避界面条，不含节点上下控制栏', () => {
    expect(UI_FOCUS_PADDING).toBe(50)
    expect(uiFocusFitOptions()).toEqual({ padding: 50, includeBars: 'none', includeNodeTopBar: false })
  })

  /**
   * 用画布真实的取景算法跑一遍参数：用户口径是「画布聚焦最大化，只留 50px」。
   * 直接算期望值，挡的是「参数被改成 heightRatio / 漏掉 padding」这类静默走样。
   */
  it('★ 实际取景：内容按 50px 留白铺满可用区域（最大化）', () => {
    const viewport = { w: 1000, h: 800 }
    // 节点内容 400×300：可用区 900×700 → min(900/400, 700/300) = 2.25
    const r = computeFitTo({
      rects: [{ id: 'n1', x: 0, y: 0, w: 400, h: 300 }],
      viewport,
      viewportState: { x: 0, y: 0, zoom: 1 },
      opts: uiFocusFitOptions(),
    })
    expect(r.zoom).toBeCloseTo(2.25, 5)
    // 居中：内容中心落在可用区中心（四边各留 50px）
    expect(r.viewport.x).toBeCloseTo(500 - 200 * 2.25, 5)
    expect(r.viewport.y).toBeCloseTo(400 - 150 * 2.25, 5)
  })
})
