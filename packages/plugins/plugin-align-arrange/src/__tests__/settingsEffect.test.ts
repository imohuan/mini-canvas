import { describe, expect, it } from 'vitest'
import { Context } from '@plume-canvas/canvas-data'
import { NodeStore, EdgeStore, Selection, History, GraphDocument, createDocService, type CanvasNode } from '@plume-canvas/canvas-data'
import { CommandRegistry } from '@plume-canvas/kernel'
import { alignArrangePlugin } from '../alignArrangePlugin'

/** 最小 nodeLayout stub（本插件只用 nodeSize） */
function makeLayout(nodeStore: NodeStore) {
  return {
    nodeSize(id: string) {
      const n = nodeStore.getNode(id)
      return { w: n?.size?.w ?? 200, h: n?.size?.h ?? 100 }
    },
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
  ctx.inject('nodeLayout', makeLayout(nodeStore) as never)
  ctx.plugin(alignArrangePlugin)
  return { ctx, nodeStore, selection, command }
}

function addNode(ns: NodeStore, x: number, y: number, w = 200, h = 100): string {
  ns.addNodes([{ type: 'text', position: { x, y }, size: { w, h } }])
  return ns.getNodes().at(-1)!.id
}

type SettingsLike = {
  get(k: string): string | number | boolean
  set(k: string, v: string | number | boolean): boolean
  groupOf(g: string): Array<{ key: string }>
}

describe('align-arrange 配置分组（二级分类）', () => {
  it('间距项与自动布局同住「布局/自动布局方向」，诊断项在「布局/诊断」', async () => {
    const { ctx } = makeCtx()
    await ctx.start()
    const groups = ctx.get<{ groups(): string[] }>('settings').groups()
    expect(groups).toContain('布局/自动布局方向')
    expect(groups).toContain('布局/诊断')
    // 不再单独占一个「方向键排列」二级页签
    expect(groups).not.toContain('布局/方向键排列')
  })

  it('间距拆成 X / Y 两个独立配置项', async () => {
    const { ctx } = makeCtx()
    await ctx.start()
    const keys = ctx
      .get<SettingsLike>('settings')
      .groupOf('布局/自动布局方向')
      .map((e) => e.key)
    expect(keys).toContain('alignArrangeGapX')
    expect(keys).toContain('alignArrangeGapY')
  })
})

describe('align-arrange 配置改动实时生效', () => {
  it('面板改水平间距后，Ctrl+左右键的推挤间隙跟着变', async () => {
    const { ctx, nodeStore, selection, command } = makeCtx()
    // 两个在 x 上重叠、纵向上也重叠的节点：向右紧凑排列时后者会被推到前者右侧 gap 处
    const a = addNode(nodeStore, 0, 0, 100, 100)
    const b = addNode(nodeStore, 0, 0, 100, 100)
    selection.set([a, b])
    await ctx.start()
    const settings = ctx.get<SettingsLike>('settings')

    command.execute('align-arrange:compact-arrowright')
    const gapDefault = nodeStore.getNode(a)!.position.x - nodeStore.getNode(b)!.position.x - 100

    // 拉大水平间距 → 再排列，两节点应隔得更开
    settings.set('alignArrangeGapX', 80)
    command.execute('align-arrange:compact-arrowright')
    const gapWide = nodeStore.getNode(a)!.position.x - nodeStore.getNode(b)!.position.x - 100
    expect(gapWide).toBeGreaterThan(gapDefault)
    expect(gapWide).toBe(80)
  })

  it('改垂直间距后，Ctrl+上下键的推挤间隙跟着变（并计入标题占位）', async () => {
    const { ctx, nodeStore, selection, command } = makeCtx()
    const a = addNode(nodeStore, 0, 0, 100, 100)
    const b = addNode(nodeStore, 0, 0, 100, 100)
    selection.set([a, b])
    await ctx.start()
    const settings = ctx.get<SettingsLike>('settings')
    /**
     * 竖直推挤会把标题条高度（默认 24）一起算进占位（用户 2026-11-13：
     * 给了间距节点还是挨在一起，因为标题浮在卡片外面没被算进去）。
     * 这里把它显式关掉，单测只验证「间距设置本身生效」；标题占位另有专门用例。
     */
    settings.set('alignArrangeIncludeTitle', false)

    command.execute('align-arrange:compact-arrowdown')
    // 用两节点竖直间距的绝对值：ArrowDown 是"最下方的保持、其余往上收"，差值符号不稳定
    const gapDefault =
      Math.abs(nodeStore.getNode(b)!.position.y - nodeStore.getNode(a)!.position.y) - 100

    settings.set('alignArrangeGapY', 70)
    command.execute('align-arrange:compact-arrowdown')
    const gapWide = Math.abs(nodeStore.getNode(b)!.position.y - nodeStore.getNode(a)!.position.y) - 100
    expect(gapWide).toBeGreaterThan(gapDefault)
    expect(gapWide).toBe(70)
  })

  it('竖直推挤默认计入标题占位：开关打开比关闭多留出标题高度', async () => {
    const { ctx, nodeStore, selection, command } = makeCtx()
    const a = addNode(nodeStore, 0, 0, 100, 100)
    const b = addNode(nodeStore, 0, 0, 100, 100)
    selection.set([a, b])
    await ctx.start()
    const settings = ctx.get<SettingsLike>('settings')

    settings.set('alignArrangeIncludeTitle', false)
    settings.set('alignArrangeGapY', 40)
    command.execute('align-arrange:compact-arrowdown')
    const withoutTitle = Math.abs(nodeStore.getNode(b)!.position.y - nodeStore.getNode(a)!.position.y) - 100

    settings.set('alignArrangeIncludeTitle', true)
    command.execute('align-arrange:compact-arrowdown')
    const withTitle = Math.abs(nodeStore.getNode(b)!.position.y - nodeStore.getNode(a)!.position.y) - 100

    // 默认 28px（13px 字号 + 行高 + titleOffset 12）：打开后两卡之间正好多出这一截
    expect(withTitle - withoutTitle).toBe(28)
  })

  /**
   * 连按不能漂移（独立复查抓到的严重问题）。
   *
   * 形状：占位 = 卡片上方多出 titleH，所以输入侧要 y-titleH、写回侧 y+titleH 成对抵消。
   * 只做一半时，首节点每按一次就整体上移 titleH —— 用户按几下节点就飘出屏幕。
   */
  it('连按两次竖直紧凑排列：位置稳定，不累计漂移', async () => {
    const { ctx, nodeStore, selection, command } = makeCtx()
    const a = addNode(nodeStore, 0, 0, 100, 100)
    const b = addNode(nodeStore, 0, 0, 100, 100)
    selection.set([a, b])
    await ctx.start()

    command.execute('align-arrange:compact-arrowdown')
    const once = { a: { ...nodeStore.getNode(a)!.position }, b: { ...nodeStore.getNode(b)!.position } }
    command.execute('align-arrange:compact-arrowdown')
    const twice = { a: { ...nodeStore.getNode(a)!.position }, b: { ...nodeStore.getNode(b)!.position } }

    expect(twice).toEqual(once)
  })

  it('X 与 Y 互不串：只改垂直间距，左右排列的间隙不变', async () => {
    const { ctx, nodeStore, selection, command } = makeCtx()
    const a = addNode(nodeStore, 0, 0, 100, 100)
    const b = addNode(nodeStore, 0, 0, 100, 100)
    selection.set([a, b])
    await ctx.start()
    const settings = ctx.get<SettingsLike>('settings')

    command.execute('align-arrange:compact-arrowright')
    const before = nodeStore.getNode(a)!.position.x - nodeStore.getNode(b)!.position.x - 100

    settings.set('alignArrangeGapY', 90)
    command.execute('align-arrange:compact-arrowright')
    const after = nodeStore.getNode(a)!.position.x - nodeStore.getNode(b)!.position.x - 100
    expect(after).toBe(before)
  })

  /**
   * 选中不足 2 个时 Ctrl+方向键必须**让位**（2026-12-12 用户报「Ctrl+方向键没反应」的配套修复）。
   *
   * 为什么要有 when：宿主按 keys 找命令时（findCommandByKeys），when 不满足的命令会被跳过，
   * 交给同键的其它命令。没有 when 时本命令会「命中即吃掉」这个键 —— 少选时按 Ctrl+方向键
   * 什么都不发生，别人（同键）的命令也永远轮不到。
   */
  it('选中不足 2 个时 Ctrl+方向键命令让位（when 不满足）', async () => {
    const { ctx, nodeStore, selection, command } = makeCtx()
    const a = addNode(nodeStore, 0, 0, 100, 100)
    addNode(nodeStore, 300, 0, 100, 100)
    await ctx.start()

    const ids = [
      'align-arrange:compact-arrowleft',
      'align-arrange:compact-arrowright',
      'align-arrange:compact-arrowup',
      'align-arrange:compact-arrowdown',
    ]

    // 没选 / 只选 1 个：when 为假，execute 直接不执行（返回 undefined），节点不动
    for (const id of ids) {
      const def = command.get(id)
      expect(def?.when, `${id} 应当声明 when`).toBeTypeOf('function')
      expect(def!.when!(ctx), `${id} 无选中时应让位`).toBe(false)
      expect(command.execute(id)).toBeUndefined()
    }
    expect(nodeStore.getNode(a)!.position).toEqual({ x: 0, y: 0 })

    // 选满 2 个：when 为真，命令照常执行
    selection.set([...nodeStore.getNodes().map((n) => n.id)])
    for (const id of ids) {
      const def = command.get(id)
      expect(def!.when!(ctx), `${id} 选中 2 个时应可用`).toBe(true)
    }
  })
})
