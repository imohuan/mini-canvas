/**
 * 分批挂载（mountRaf）期间 store 并发更新/删除的回归。
 *
 * 现象：打开上百节点的大画布时进入分批挂载；此时远端/插件改节点（进度帧、位置），
 * 或用户删节点，下一帧 rAF 会用旧 stagedTarget 覆盖刚写入的更新，并把已删除节点复活。
 * 另外组件卸载必须取消未触发的 rAF，不能让它继续改渲染态。
 */
import { describe, expect, it, vi, afterEach } from 'vitest'
import { shallowRef } from 'vue'
import { NodeStore } from '@plume-canvas/canvas-data'
import { useCanvasRenderState } from '../canvas-host/useCanvasRenderState'

/** 可控 rAF 队列：可观察到调度/取消，并手动逐帧推进 */
function installRafQueue() {
  let nextId = 0
  const pending = new Map<number, FrameRequestCallback>()
  const scheduled: number[] = []
  const canceled: number[] = []
  const raf = vi.fn((cb: FrameRequestCallback) => {
    const id = ++nextId
    pending.set(id, cb)
    scheduled.push(id)
    return id
  })
  const caf = vi.fn((id: number) => {
    canceled.push(id)
    pending.delete(id)
  })
  vi.stubGlobal('requestAnimationFrame', raf)
  vi.stubGlobal('cancelAnimationFrame', caf)
  function flushFrame(): boolean {
    const entries = [...pending.entries()]
    pending.clear()
    if (entries.length === 0) return false
    for (const [, cb] of entries) cb(0)
    return true
  }
  return { raf, caf, scheduled, canceled, pending, flushFrame }
}

function makeStore(count: number) {
  const store = new NodeStore()
  store.registerType({ type: 'text', label: '文本', defaultSize: { w: 100, h: 40 } })
  store.addNodes(
    Array.from({ length: count }, (_, i) => ({
      id: `n${i}`,
      type: 'text',
      position: { x: i, y: 0 },
    })),
  )
  return store
}

function makeHook(store: NodeStore) {
  const host = {
    nodeStore: store,
    edgeStore: { getEdges: () => [] },
    selection: { ids: new Set<string>() },
    history: { canUndo: () => false, canRedo: () => false },
  }
  return useCanvasRenderState({
    hostRef: shallowRef(host as never),
    surfaceRef: shallowRef(undefined),
    cullIds: shallowRef(null),
    linkedIds: () => new Set<string>(),
    compactShellsEnabled: () => false,
    edgeVisual: () => undefined,
    pruneDragProtection: () => {},
    refreshCull: () => {},
    rebuildLinkedIds: () => {},
    log: { debug: () => {} },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useCanvasRenderState 分批挂载', () => {
  it('分批期间 store 更新立即生效；删除节点不复活；后续帧仍按 30 个渐进追加', () => {
    const raf = installRafQueue()
    const store = makeStore(100)
    const state = makeHook(store)

    state.syncNodesFromStore()
    // 首批 40 个（可见节点优先；这里无剔除）
    expect(state.nodes.value).toHaveLength(40)
    expect(raf.scheduled).toHaveLength(1)

    // 分批进行中：更新已挂载节点、删除已挂载节点、删除尚未挂载节点、新增节点
    store.updateNode('n1', { position: { x: 999, y: 888 } })
    store.removeNodes(['n2', 'n45'])
    store.addNodes([{ id: 'n-new', type: 'text', position: { x: 7, y: 7 } }])
    state.syncNodesFromStore()

    // 更新立即反映；删除立即消失；新节点继续排队（不一次挂上）
    const byId = () => new Map(state.nodes.value.map((n) => [n.id, n]))
    expect(byId().get('n1')?.position).toEqual({ x: 999, y: 888 })
    expect(byId().has('n2')).toBe(false)
    expect(byId().has('n45')).toBe(false)
    expect(byId().has('n-new')).toBe(false)

    // 逐帧推进：旧 stagedTarget 不能在下一帧覆盖更新 / 复活已删除节点
    expect(raf.flushFrame()).toBe(true)
    const afterFirst = new Map(state.nodes.value.map((n) => [n.id, n]))
    expect(afterFirst.get('n1')?.position).toEqual({ x: 999, y: 888 })
    expect(afterFirst.has('n2')).toBe(false)
    expect(afterFirst.has('n45')).toBe(false)
    // 本帧追加 30 个未发布节点（目标里已无 n45，所以仍能补满 30 个）→ 39 存活首批 + 30 = 69
    expect(state.nodes.value).toHaveLength(69)

    // 继续推完剩余帧
    let guard = 0
    while (raf.flushFrame() && guard++ < 10) {
      /* flush */
    }
    const final = new Map(state.nodes.value.map((n) => [n.id, n]))
    expect(state.nodes.value).toHaveLength(99) // 100 - 2 删除 + 1 新增
    expect(final.get('n1')?.position).toEqual({ x: 999, y: 888 })
    expect(final.has('n2')).toBe(false)
    expect(final.has('n45')).toBe(false)
    expect(final.has('n-new')).toBe(true)
    expect(raf.pending.size).toBe(0)
  })

  it('dispose 取消未触发的 rAF，且之后不再调度或写入', () => {
    const raf = installRafQueue()
    const store = makeStore(100)
    const state = makeHook(store)

    state.syncNodesFromStore()
    expect(raf.scheduled).toHaveLength(1)
    const pendingId = raf.scheduled[0]!
    const before = state.nodes.value.length

    state.dispose()
    expect(raf.canceled).toContain(pendingId)
    expect(raf.pending.size).toBe(0)

    // 卸载后再来 store 同步也不应重新起 rAF / 改状态
    state.syncNodesFromStore()
    expect(raf.scheduled).toHaveLength(1)
    expect(state.nodes.value.length).toBe(before)
  })

  it('小批量（<=40 新节点）不进分批', () => {
    const raf = installRafQueue()
    const store = makeStore(12)
    const state = makeHook(store)
    state.syncNodesFromStore()
    expect(state.nodes.value).toHaveLength(12)
    expect(raf.scheduled).toHaveLength(0)
  })
})
