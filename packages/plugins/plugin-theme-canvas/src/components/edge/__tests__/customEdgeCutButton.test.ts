/**
 * CustomEdge 剪切按钮的取件路径。
 *
 * 红线组件不直接 import `@plume-canvas/ui-kit`，而是通过 `useUiComponent('Button')`
 * 从默认主题登记的 `ui` 目录取件（全局尺寸配置 / 换主题才会生效）。
 * 这里用 SSR + 最小 canvas-render 替身锁住取件动作，避免以后又改回直接引组件库。
 */
import { describe, expect, it, vi } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'

const state = vi.hoisted(() => ({ calls: [] as string[] }))

vi.mock('@plume-canvas/canvas-render', async () => {
  const { reactive, ref } = await import('vue')
  const ctx = {
    tryGet: () => undefined,
    get: () => ({ removeEdges: () => {} }),
    on: () => () => {},
  }
  const edgeSelection = {
    selectedNodeIds: ref(new Set<string>()),
    selectedEdgeIds: ref(new Set<string>()),
  }
  const connectionState = { isConnecting: ref(false) }
  return {
    useCanvasRender: () => ({
      ctx,
      edgeVisual: reactive({}),
      edgeSelection,
      connectionState,
    }),
    useThemeColor: () => ref('#3b82f6'),
    useUiComponent: (name: string) => {
      state.calls.push(name)
      return ref({ name: 'StubButton', template: '<button data-probe="cut"><slot /></button>' })
    },
    RenderEvents: { NodeDrag: 'node-drag', NodeDragEnd: 'node-drag-end' },
  }
})

vi.mock('@plume-canvas/canvas-data', () => ({
  isTransient: () => false,
}))

import CustomEdge from '../CustomEdge.vue'

describe('CustomEdge 剪切按钮取件', () => {
  it('通过 ui 目录按名取 Button，而不是直接引 ui-kit', async () => {
    const app = createSSRApp({
      render: () => h(CustomEdge, { id: 'e1', source: 'a', target: 'b' }),
    })
    const html = await renderToString(app)
    expect(state.calls).toContain('Button')
    expect(html).toContain('edge-hit-area')
  })
})
