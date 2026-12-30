import { describe, expect, it, vi } from 'vitest'
import { Context } from '@plume-canvas/canvas-data'
import { NodeStore, EdgeStore, Selection, History, GraphDocument, createDocService, type CanvasNode } from '@plume-canvas/canvas-data'
import { CommandRegistry } from '@plume-canvas/kernel'
import { autoLayoutPlugin } from '../autoLayoutPlugin'

/** 最小 view stub（render 层服务的只读子集 + 取景；node 测试无 DOM） */
function makeView(nodeStore: NodeStore) {
  const state = { x: 0, y: 0, zoom: 1 }
  return {
    getNodeRect(id: string) {
      const n = nodeStore.getNode(id)
      if (!n) return null
      return { id, x: n.position.x, y: n.position.y, w: n.size?.w ?? 200, h: n.size?.h ?? 100 }
    },
    nodeSize(id: string) {
      const n = nodeStore.getNode(id)
      return { w: n?.size?.w ?? 200, h: n?.size?.h ?? 100 }
    },
    getViewport: () => ({ ...state }),
    setViewport: (v: { x: number; y: number; zoom: number }) => Object.assign(state, v),
    fitView: () => undefined,
    fitTo: (_target?: unknown, _opts?: unknown) => true,
    getRootEl: () => null,
  }
}

function makeCtx() {
  const ctx = new Context()
  const nodeStore = new NodeStore()
  nodeStore.registerType({ type: 'text', label: '文本', defaultSize: { w: 200, h: 100 } })
  const edgeStore = new EdgeStore()
  const selection = new Selection()
  ctx.inject('selection', selection)
  const history = new History({
    snapshot: () => JSON.parse(JSON.stringify(nodeStore.getNodes())) as CanvasNode[],
    restore: (nodes) => nodeStore.replaceAll((nodes as CanvasNode[]) ?? []),
  })
  // 5c：数据那一格只有 doc 一个名字（四个老服务名已下线）
  ctx.inject('doc', createDocService({ nodeStore, edgeStore, graph: new GraphDocument(nodeStore, edgeStore, selection, history), history }))
  const command = new CommandRegistry()
  ctx.inject('command', command)
  const view = makeView(nodeStore)
  ctx.inject('view', view as never)
  ctx.plugin(autoLayoutPlugin)
  return { ctx, nodeStore, edgeStore, command, view }
}

function addNode(ns: NodeStore, x: number, y: number, w = 200, h = 100): string {
  ns.addNodes([{ type: 'text', position: { x, y }, size: { w, h } }])
  return ns.getNodes().at(-1)!.id
}

describe('auto-layout 配置分组（二级分类）', () => {
  it('设置分组按「一级/二级」分层，而不是扁平一级', async () => {
    const { ctx } = makeCtx()
    await ctx.start()
    const groups = ctx.get<{ groups(): string[] }>('settings').groups()
    expect(groups).toContain('布局/自动布局方向')
    expect(groups).toContain('布局/自动布局间距')
    expect(groups).toContain('布局/自动布局聚焦')
    expect(groups).toContain('布局/诊断')
    // 不再有扁平的「布局」一级残留
    expect(groups).not.toContain('布局')
  })
})

describe('auto-layout 配置改动实时生效', () => {
  it('聚焦指定节点：传对目标与缩放参数，并跟着面板配置变', async () => {
    const { ctx, nodeStore, command, view } = makeCtx()
    const id = addNode(nodeStore, 40, 60)
    const fitTo = vi.spyOn(view, 'fitTo')
    await ctx.start()

    command.execute('auto-layout:focus-node', id)
    expect(fitTo).toHaveBeenLastCalledWith([id], {
      heightRatio: 0.5,
      minZoom: 0.1,
      maxZoom: 2,
      includeBars: 'both',
      padding: 48,
      includeNodeTopBar: true,
    })

    const settings = ctx.get<{ set(k: string, v: string | number | boolean): boolean }>('settings')
    settings.set('focusHeightRatio', 0.8)
    settings.set('autoLayoutMaxZoom', 2)
    command.execute('auto-layout:focus-node', id)
    expect(fitTo).toHaveBeenLastCalledWith([id], {
      heightRatio: 0.8,
      minZoom: 0.1,
      maxZoom: 2,
      includeBars: 'both',
      padding: 48,
      includeNodeTopBar: true,
    })
  })

  it('聚焦能避开界面条与留边：三项设置改完下一次就生效', async () => {
    const { ctx, nodeStore, command, view } = makeCtx()
    const id = addNode(nodeStore, 40, 60)
    const fitTo = vi.spyOn(view, 'fitTo')
    await ctx.start()

    const settings = ctx.get<{ set(k: string, v: string | number | boolean): boolean }>('settings')
    settings.set('focusIncludeBars', 'both')
    settings.set('focusPadding', 24)
    settings.set('focusIncludeNodeTopBar', false)

    command.execute('auto-layout:focus-node', id)
    expect(fitTo).toHaveBeenLastCalledWith([id], {
      heightRatio: 0.5,
      minZoom: 0.1,
      maxZoom: 2,
      includeBars: 'both',
      padding: 24,
      includeNodeTopBar: false,
    })
  })

  it('非法的界面条取值回落到默认 both，不会把奇怪的值塞进取景', async () => {
    const { ctx, nodeStore, command, view } = makeCtx()
    const id = addNode(nodeStore, 40, 60)
    const fitTo = vi.spyOn(view, 'fitTo')
    await ctx.start()

    const settings = ctx.get<{ set(k: string, v: string | number | boolean): boolean }>('settings')
    settings.set('focusIncludeBars', 'bogus')
    settings.set('focusPadding', -20)
    command.execute('auto-layout:focus-node', id)
    const opts = fitTo.mock.calls.at(-1)?.[1] as Record<string, unknown>
    expect(opts.includeBars).toBe('both')
    expect(opts.padding).toBe(0)
  })

  it('面板改 direction=TB 后执行布局，节点垂直排布（而非仍按 LR）', async () => {
    const { ctx, nodeStore, edgeStore, command } = makeCtx()
    const a = addNode(nodeStore, 0, 0)
    const b = addNode(nodeStore, 400, 400)
    edgeStore.addEdge({ source: a, target: b })
    await ctx.start()

    const settings = ctx.get<{
      get(k: string): string | number | boolean
      set(k: string, v: string | number | boolean): boolean
    }>('settings')

    command.execute('auto-layout:run')
    const lrA = nodeStore.getNode(a)!
    const lrB = nodeStore.getNode(b)!
    // LR：b 在 a 右侧（x 更大）
    expect(lrB.position.x).toBeGreaterThan(lrA.position.x)

    // 改配置 → 再布局
    settings.set('direction', 'TB')
    expect(settings.get('direction')).toBe('TB')
    command.execute('auto-layout:run')

    const tbA = nodeStore.getNode(a)!
    const tbB = nodeStore.getNode(b)!
    // TB：b 应在 a 下方（y 更大），x 接近
    expect(tbB.position.y).toBeGreaterThan(tbA.position.y)
    expect(Math.abs(tbB.position.x - tbA.position.x)).toBeLessThanOrEqual(1)
  })

  it('分组收拢的留白跟随 groupPadding* 设置（与 plugin-group 共用同一份设置）', async () => {
    const { ctx, nodeStore, command } = makeCtx()
    nodeStore.registerType({ type: 'group', label: '分组', defaultSize: { w: 200, h: 100 } })
    await ctx.start()
    const settings = ctx.get<{
      define(group: string, defs: Record<string, unknown>, scope?: string): void
      set(k: string, v: string | number | boolean): boolean
    }>('settings')
    settings.define('布局/分组留白', {
      groupPaddingLeft: { type: 'number', default: 30, min: 0, max: 300 },
      groupPaddingRight: { type: 'number', default: 30, min: 0, max: 300 },
      groupPaddingTop: { type: 'number', default: 40, min: 0, max: 300 },
      groupPaddingBottom: { type: 'number', default: 30, min: 0, max: 300 },
    }, 'test-group-padding')

    nodeStore.addNodes([{ type: 'group', position: { x: 0, y: 0 }, size: { w: 300, h: 200 } }])
    const gid = nodeStore.getNodes().at(-1)!.id
    nodeStore.addNodes([
      { type: 'text', position: { x: 50, y: 60 }, size: { w: 100, h: 80 }, parentId: gid } as never,
      { type: 'text', position: { x: 250, y: 60 }, size: { w: 100, h: 80 }, parentId: gid } as never,
    ])
    command.execute('auto-layout:run')
    const before = { ...nodeStore.getNode(gid)!.size! }

    settings.set('groupPaddingLeft', 100)
    settings.set('groupPaddingRight', 100)
    settings.set('groupPaddingTop', 100)
    settings.set('groupPaddingBottom', 100)
    command.execute('auto-layout:run')
    const after = { ...nodeStore.getNode(gid)!.size! }
    expect(after.w).toBeGreaterThan(before.w)
    expect(after.h).toBeGreaterThan(before.h)
  })

  it('面板改组内间距后，布局结果跟着疏开', async () => {
    const { ctx, nodeStore, edgeStore, command } = makeCtx()
    const a = addNode(nodeStore, 0, 0)
    const b = addNode(nodeStore, 0, 0)
    edgeStore.addEdge({ source: a, target: b })
    await ctx.start()

    const settings = ctx.get<{
      set(k: string, v: string | number | boolean): boolean
    }>('settings')

    command.execute('auto-layout:run')
    const before = nodeStore.getNode(b)!.position.x - nodeStore.getNode(a)!.position.x

    // LR 方向下 a→b 属不同 rank，沿 X 的距离由「水平间距」intraSpacingX 决定。
    // 拉大它 → 再布局，两节点沿 x 应分得更开（证明改配置真的进了本次布局）。
    settings.set('intraSpacingX', 300)
    command.execute('auto-layout:run')
    const after = nodeStore.getNode(b)!.position.x - nodeStore.getNode(a)!.position.x
    expect(after).toBeGreaterThan(before)
  })
})
