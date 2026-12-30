/**
 * 指针按下 / 批量连线手势的异常复位：
 * pointercancel、窗口失焦、页面隐藏、组件卸载都不能把 pointerDown / batchSide 卡在 true。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { bindPointerPressWatchers, pointerDown, POINTER_DOWN_CLASS } from '../pointerPress'
import { useBatchConnect } from '../selection-frame/useBatchConnect'

function makeTarget() {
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
    dispatch(type: string, event: unknown = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event)
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0
    },
  }
}

function makeDocument() {
  const target = makeTarget()
  const classes = new Set<string>()
  return Object.assign(target, {
    visibilityState: 'visible' as 'visible' | 'hidden',
    body: {
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        contains: (c: string) => classes.has(c),
      },
    },
  })
}

describe('pointerPress 复位路径', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('pointercancel / 窗口失焦 / 页面隐藏 / 指针移动发现已松开 → 清掉按下态', () => {
    const doc = makeDocument()
    const win = makeTarget()
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', win)
    const release = bindPointerPressWatchers()
    try {
      const down = { target: { closest: () => null } }
      doc.dispatch('pointerdown', down)
      expect(pointerDown.value).toBe(true)
      expect(doc.body.classList.contains(POINTER_DOWN_CLASS)).toBe(true)

      doc.dispatch('pointercancel', {})
      expect(pointerDown.value).toBe(false)
      expect(doc.body.classList.contains(POINTER_DOWN_CLASS)).toBe(false)

      doc.dispatch('pointerdown', down)
      win.dispatch('blur', {})
      expect(pointerDown.value).toBe(false)

      doc.dispatch('pointerdown', down)
      doc.visibilityState = 'hidden'
      doc.dispatch('visibilitychange', {})
      expect(pointerDown.value).toBe(false)

      doc.dispatch('pointerdown', down)
      doc.dispatch('pointermove', { buttons: 0 })
      expect(pointerDown.value).toBe(false)
    } finally {
      release()
    }
  })

  it('最后一个使用方卸载时解除监听并复位（重挂载安全）', () => {
    const doc = makeDocument()
    const win = makeTarget()
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', win)
    const r1 = bindPointerPressWatchers()
    const r2 = bindPointerPressWatchers()
    try {
      expect(doc.listenerCount('pointerdown')).toBe(1)
      doc.dispatch('pointerdown', { target: { closest: () => null } })
      expect(pointerDown.value).toBe(true)

      r1()
      expect(pointerDown.value).toBe(true) // 还有另一个使用方，监听仍在

      r2()
      expect(pointerDown.value).toBe(false)
      expect(doc.body.classList.contains(POINTER_DOWN_CLASS)).toBe(false)
      expect(doc.listenerCount('pointerdown')).toBe(0)
      doc.dispatch('pointerdown', { target: { closest: () => null } })
      expect(pointerDown.value).toBe(false)
    } finally {
      r1()
      r2()
    }
  })
})

describe('useBatchConnect 异常取消', () => {
  afterEach(() => vi.unstubAllGlobals())

  function makeBatch() {
    const activeConnection = ref(null)
    const hoverNode = ref(null)
    const suppressHandles = ref(false)
    const batch = useBatchConnect({
      sel: () => ({ ids: new Set(['a']) }),
      layout: () => undefined,
      nodeStore: () => ({ getNodes: () => [], types: new Map() }),
      edgeStore: () => undefined,
      graph: () => ({ transaction: (_reason, fn) => fn({ connectEdge: () => null }) }),
      screenToFlowPoint: (x, y) => ({ x, y }),
      pane: { value: null },
      viewport: { value: { x: 0, y: 0, zoom: 1 } },
      handleParams: {} as never,
      connectionState: {
        activeConnection,
        hoverNode,
        suppressHandles,
      } as never,
      snapZone: {} as never,
    })
    return { batch, activeConnection, hoverNode, suppressHandles }
  }

  it('pointercancel 会撤掉监听并清干净批量连线状态', () => {
    const doc = makeDocument()
    const win = makeTarget()
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', win)
    const { batch, activeConnection, hoverNode, suppressHandles } = makeBatch()

    batch.onBatchConnectStart(
      {
        button: 0,
        clientX: 10,
        clientY: 20,
        stopPropagation() {},
        preventDefault() {},
      } as unknown as MouseEvent,
      'source',
    )
    expect(batch.batchSide.value).toBe('source')
    expect(activeConnection.value).not.toBeNull()
    expect(hoverNode.value).toBeNull()
    expect(suppressHandles.value).toBe(true)
    expect(win.listenerCount('pointercancel')).toBe(1)

    win.dispatch('pointercancel', {})
    expect(batch.batchSide.value).toBeNull()
    expect(batch.batchCursor.value).toBeNull()
    expect(activeConnection.value).toBeNull()
    expect(suppressHandles.value).toBe(false)
    expect(win.listenerCount('pointermove')).toBe(0)
    expect(win.listenerCount('pointercancel')).toBe(0)
  })

  it('卸载取消（cancelBatchConnect）同样复位状态', () => {
    const doc = makeDocument()
    const win = makeTarget()
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', win)
    const { batch, activeConnection, suppressHandles } = makeBatch()
    batch.onBatchConnectStart(
      {
        button: 0,
        clientX: 0,
        clientY: 0,
        stopPropagation() {},
        preventDefault() {},
      } as unknown as MouseEvent,
      'target',
    )
    batch.cancelBatchConnect()
    expect(batch.batchSide.value).toBeNull()
    expect(activeConnection.value).toBeNull()
    expect(suppressHandles.value).toBe(false)
  })
})
