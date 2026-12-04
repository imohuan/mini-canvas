/**
 * 可视化节点快捷键（用户 2026-12-04）：k 全屏；聚焦键 G 已移到 plugin-auto-layout。
 *
 * 这里钉住一条契约：只有「恰好选中一个可视化节点」才接管 k，其余一律让位。
 * （G 的取景参数与目标判定在 plugin-auto-layout 的测试里钉。）
 */
import { describe, expect, it } from 'vitest'
import { resolveUiCommandTarget } from '../nodeUiShortcuts'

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
