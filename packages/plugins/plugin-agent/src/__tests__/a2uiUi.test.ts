/**
 * A2UI 外壳的取件路径（`useA2UiComponent`）。
 *
 * 这 5 个 `<plume-*>` 自定义元素会被 `vite.a2ui.ts` 打进独立 iframe 运行时：
 * 那里没有 CanvasProvider / ui 目录，不能因为 `useUiComponent` 拿不到上下文就崩。
 * 有宿主上下文时要优先走 ui 目录（全局尺寸配置、换主题才生效）。
 *
 * 用轻量替身隔离 canvas-render / ui-kit，避免测试为了两个分支去加载整个组件库。
 */
import { describe, expect, it, vi } from 'vitest'
import { useA2UiComponent, type A2UiComponentName } from '../ui/render/a2uiUi.js'

const mockState = vi.hoisted(() => ({
  hasProvider: false,
  registered: undefined as unknown,
}))

vi.mock('@plume-canvas/canvas-render', () => ({
  useUiComponent: () => {
    if (!mockState.hasProvider) throw new Error('[useCanvasContext] 缺少应用上下文')
    return { value: mockState.registered }
  },
}))

vi.mock('@plume-canvas/ui-kit', () => {
  const component = (name: string): { name: string } => ({ name })
  return {
    Button: component('Button'),
    Input: component('Input'),
    Select: component('Select'),
    SelectContent: component('SelectContent'),
    SelectItem: component('SelectItem'),
    SelectTrigger: component('SelectTrigger'),
    SelectValue: component('SelectValue'),
    Slider: component('Slider'),
    Switch: component('Switch'),
  }
})

const NAMES: A2UiComponentName[] = [
  'Button',
  'Input',
  'Select',
  'SelectContent',
  'SelectItem',
  'SelectTrigger',
  'SelectValue',
  'Slider',
  'Switch',
]

describe('A2UI 外壳按名取件', () => {
  it('没有 CanvasProvider（iframe / 树外）时不崩，9 个外壳都有自带组件', () => {
    mockState.hasProvider = false
    for (const name of NAMES) {
      const resolved = useA2UiComponent(name).value as { name?: string } | undefined
      expect(resolved, name).toBeTruthy()
      expect(resolved?.name, name).toBe(name)
    }
  })

  it('有宿主上下文时优先用 ui 目录里的登记件（不是自带原件）', () => {
    const Registered = { name: 'RegisteredButton' }
    mockState.hasProvider = true
    mockState.registered = Registered
    expect(useA2UiComponent('Button').value).toBe(Registered)
  })
})
