/**
 * 整组拖动松手广播（NodeDragEnd）必须给出「最终绝对坐标」。
 *
 * 回归：以前发的是 start.abs（拖拽前坐标），下游分镜组/分组按这个位置判断落点，
 * 拖到目标上也会被判成没动。这里锁住 position = 起手绝对坐标 + 拖拽位移。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useGroupDrag } from '../selection-frame/useGroupDrag'

function makeWindowStub() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  return {
    addEventListener(type: string, fn: (...args: unknown[]) => void) {
      const set = listeners.get(type) ?? new Set()
      set.add(fn)
      listeners.set(type, set)
    },
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      listeners.get(type)?.delete(fn)
    },
    listeners,
  }
}

describe('useGroupDrag NodeDragEnd 坐标', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('松手事件发最终绝对坐标（不是起手坐标）', () => {
    vi.stubGlobal('window', makeWindowStub())
    const emit = vi.fn()
    const updated: Array<{ id: string; patch: { position: { x: number; y: number } } }> = []
    const rects: Record<string, { id: string; x: number; y: number; w: number; h: number }> = {
      a: { id: 'a', x: 10, y: 20, w: 100, h: 80 },
      b: { id: 'b', x: 110, y: 220, w: 100, h: 80 },
    }
    const drag = useGroupDrag({
      ctx: { emit } as never,
      viewport: ref({ x: 0, y: 0, zoom: 1 }) as never,
      sel: () => ({ ids: new Set(['a', 'b']), set: () => {} }),
      layout: () => ({
        getNodeRect: (id: string) => rects[id] ?? null,
        absolutePosition: (id: string) => ({ x: rects[id]?.x ?? 0, y: rects[id]?.y ?? 0 }),
      }) as never,
      nodeStore: () => ({
        getNodes: () => [{ id: 'a' }, { id: 'b' }],
        getNode: (id: string) => ({ id }),
      }),
      graph: () => ({ updateNodes: (entries) => updated.push(...entries) }),
      frame: ref({ outer: { id: '', x: 0, y: 0, w: 220, h: 280 } }) as never,
      isDragging: ref(false),
      dragStartUnion: ref(null),
      dragDelta: ref({ x: 0, y: 0 }),
      lastClient: ref(null),
      dragStartPositions: ref(new Map()),
      livePositions: ref(new Map()),
      updateNodeVisual: () => {},
      dragFrameGeometry: () => null,
      refreshFrame: () => {},
      pointInRect: () => true,
      screenToFlowPoint: (x, y) => ({ x, y }),
    })

    drag.startGroupDrag(100, 100)
    drag.onDragMove({ clientX: 150, clientY: 140 } as MouseEvent)
    drag.onDragUp()

    expect(updated.map((e) => [e.id, e.patch.position])).toEqual([
      ['a', { x: 60, y: 60 }],
      ['b', { x: 160, y: 260 }],
    ])
    expect(emit).toHaveBeenCalledTimes(2)
    expect(emit).toHaveBeenNthCalledWith(1, 'canvas:node:drag-end', {
      nodeId: 'a',
      position: { x: 60, y: 60 },
    })
    expect(emit).toHaveBeenNthCalledWith(2, 'canvas:node:drag-end', {
      nodeId: 'b',
      position: { x: 160, y: 260 },
    })
    drag.stopGroupDrag()
  })
})
