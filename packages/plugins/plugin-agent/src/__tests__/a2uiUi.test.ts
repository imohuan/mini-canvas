/**
 * A2UI 外壳的取件路径（`useA2UiComponent`）。
 *
 * 这 5 个 `<plume-*>` 自定义元素只会被 `vite.a2ui.ts` 打进独立 iframe 运行时：
 * 那里没有 CanvasProvider / ui 目录，所以始终使用自带的 9 个组件，
 * 不能从 canvas-render 引 `useUiComponent`（会把宿主渲染层打进 IIFE）。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { useA2UiComponent, type A2UiComponentName } from '../ui/render/a2uiUi.js'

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
  it('iframe 运行时 9 个外壳都有自带组件', () => {
    for (const name of NAMES) {
      const resolved = useA2UiComponent(name).value as { name?: string } | undefined
      expect(resolved, name).toBeTruthy()
      expect(resolved?.name, name).toBe(name)
    }
  })

  it('不依赖 canvas-render（避免把宿主渲染层打进 iframe IIFE）', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const source = readFileSync(path.resolve(here, '../ui/render/a2uiUi.ts'), 'utf8')
    expect(source).not.toMatch(/from\s+['"]@plume-canvas\/canvas-render['"]/)
    expect(source).not.toMatch(/import\s*\{[^}]*\buseUiComponent\b/)
  })
})
