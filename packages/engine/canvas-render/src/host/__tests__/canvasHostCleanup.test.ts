/**
 * 拖线全局监听 / 剔除 rAF 的卸载清理回归。
 *
 * 连接拖线在 onConnectStart 挂 document mousemove/mouseup，culling.onVisibleRectFrame
 * 挂 rAF；组件中途卸载（切画布/关面板）不会走 onConnectEnd，必须在 cleanup dispose 里回收，
 * 否则监听与回调泄漏到下一次挂载。
 */
import { describe, expect, it, vi, afterEach } from 'vitest'
import { shallowRef } from 'vue'
import { useCanvasConnections } from '../canvas-host/useCanvasConnections'
import { useCanvasCulling } from '../canvas-host/useCanvasCulling'

afterEach(() => {
  vi.unstubAllGlobals()
})

const noopLog = {
  debug: () => {},
  log: () => {},
  warn: () => {},
}

describe('useCanvasConnections.dispose', () => {
  it('卸载时摘掉拖线期间挂的 document 监听并取消 rAF', () => {
    type Listener = { type: string; fn: EventListener; capture: boolean }
    const listeners: Listener[] = []
    const doc = {
      addEventListener(type: string, fn: EventListener, capture?: boolean) {
        listeners.push({ type, fn, capture: capture === true })
      },
      removeEventListener(type: string, fn: EventListener, capture?: boolean) {
        const i = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === (capture === true))
        if (i >= 0) listeners.splice(i, 1)
      },
    }
    vi.stubGlobal('document', doc)
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return 77
    }))
    const cancel = vi.fn()
    vi.stubGlobal('cancelAnimationFrame', cancel)

    const connections = useCanvasConnections({
      hostRef: shallowRef(undefined),
      surfaceRef: shallowRef(undefined),
      edges: () => [],
      edgeDefaultType: () => 'custom',
      log: noopLog,
    })

    connections.onConnectStart({ nodeId: 'a', handleId: 'source', handleType: 'source' })
    expect(listeners.map((l) => l.type).sort()).toEqual(['mousemove', 'mouseup'])
    expect(connections.connectionState.isConnecting.value).toBe(true)

    // 触发一次 mousemove 进入 rAF 节流路径
    const move = listeners.find((l) => l.type === 'mousemove')!
    move.fn({ clientX: 10, clientY: 20 } as MouseEvent)
    expect(rafCallbacks).toHaveLength(1)

    connections.dispose()
    expect(listeners).toEqual([])
    expect(cancel).toHaveBeenCalledWith(77)
    expect(connections.connectionState.isConnecting.value).toBe(false)
    expect(connections.dragFlowPoint.value).toBeNull()

    // 重复 dispose 安全
    expect(() => connections.dispose()).not.toThrow()
  })
})

describe('useCanvasCulling.dispose', () => {
  it('卸载时取消视口帧 rAF，之后不再调度或重灌', () => {
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb)
      return 11
    }))
    const cancel = vi.fn()
    vi.stubGlobal('cancelAnimationFrame', cancel)
    const syncNodesFromStore = vi.fn()

    const culling = useCanvasCulling({
      hostRef: shallowRef(undefined),
      surfaceRef: shallowRef(undefined),
      interactionSettings: { visibleCullEnabled: true } as never,
      syncNodesFromStore,
      isNodeDragging: () => false,
    })

    culling.onVisibleRectFrame()
    expect(rafCallbacks).toHaveLength(1)
    expect(culling.onVisibleRectFrame(), '同帧只调度一次').toBeUndefined()
    expect(rafCallbacks).toHaveLength(1)

    culling.dispose()
    expect(cancel).toHaveBeenCalledWith(11)

    // 即使旧回调被外部误触发，卸载后也不应再调用 syncNodesFromStore
    rafCallbacks[0]!(0)
    expect(syncNodesFromStore).not.toHaveBeenCalled()

    // 卸载后新的视口帧回调不再调度 rAF
    culling.onVisibleRectFrame()
    expect(rafCallbacks).toHaveLength(1)
  })
})
