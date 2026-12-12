/**
 * Ctrl+G / Ctrl+Shift+G 的 when 让位（2026-12-12 实测发现的问题）。
 *
 * 内核 findCommandByKeys 的口径：when 为假 → **让位**给同键的其它命令；
 * 而**没有** when 的命令会「命中即吃掉」—— 宿主（useCanvasKeyboard）先 preventDefault()
 * 再 runCommand，哪怕 run 里无事可做，键也已经没了。
 *
 * 这两条命令恰恰是「常常无事可做」的那种：
 * - group:create 要选中 ≥2 个存活节点才建组，少于 2 个时 run 直接什么都不做；
 * - group:ungroup 要选中的里有组节点才解组。
 * 历史上这两条都出过「按了没反应」的 bug（见 groupPlugin.ts 里 2026-10-08 的注释），
 * 加上 when 之后，无事可做时是**让位**而不是「吃掉键再空跑」。
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@plume-canvas/canvas-data'
import {
  NodeStore,
  Selection,
  History,
  EdgeStore,
  GraphDocument,
  createDocService,
  type CanvasNode,
} from '@plume-canvas/canvas-data'
import { CommandRegistry } from '@plume-canvas/kernel'
import { groupPlugin, GROUP_NODE_TYPE } from '../groupPlugin'

function makeCtx() {
  const ctx = new Context()
  const nodeStore = new NodeStore()
  nodeStore.registerType({ type: 'text', label: '文本', defaultSize: { w: 200, h: 100 } })
  // 注意：不要自己注册 group 类型 —— groupPlugin.apply 会注册它（重复注册会抛）
  const selection = new Selection()
  ctx.inject('selection', selection)
  const history = new History({
    snapshot: () => JSON.parse(JSON.stringify(nodeStore.getNodes())) as CanvasNode[],
    restore: (nodes) => nodeStore.replaceAll((nodes as CanvasNode[]) ?? []),
  })
  const edgeStore = new EdgeStore()
  ctx.inject(
    'doc',
    createDocService({ nodeStore, edgeStore, graph: new GraphDocument(nodeStore, edgeStore, selection, history), history }),
  )
  const command = new CommandRegistry()
  ctx.inject('command', command)
  ctx.inject('view', {
    getNodeRect(id: string) {
      const n = nodeStore.getNode(id)
      return n ? { id, x: n.position.x, y: n.position.y, w: n.size?.w ?? 200, h: n.size?.h ?? 100 } : null
    },
    getAllRects() {
      return nodeStore.getNodes().map((n) => ({ id: n.id, x: n.position.x, y: n.position.y, w: n.size?.w ?? 200, h: n.size?.h ?? 100 }))
    },
    absolutePosition(id: string) {
      const n = nodeStore.getNode(id)
      return n ? { x: n.position.x, y: n.position.y } : { x: 0, y: 0 }
    },
  } as never)
  ctx.plugin(groupPlugin)
  return { ctx, nodeStore, selection, command }
}

function addNode(ns: NodeStore, type: string, x: number, y: number): string {
  ns.addNodes([{ type, position: { x, y }, size: { w: 100, h: 80 } }])
  return ns.getNodes().at(-1)!.id
}

type CmdList = { list(): Array<{ id: string; when?: (c: unknown) => boolean }> }

describe('group:create（Ctrl+G）when 让位', () => {
  it('选中不足 2 个存活节点 → when 为假，让位', async () => {
    const { ctx, nodeStore, selection, command } = makeCtx()
    const a = addNode(nodeStore, 'text', 100, 100)
    const b = addNode(nodeStore, 'text', 300, 200)
    await ctx.start()

    const create = ctx.get<CmdList>('command').list().find((c) => c.id === 'group:create')!
    expect(create.when, 'group:create 必须声明 when').toBeTypeOf('function')

    // 没选中
    expect(create.when!(ctx)).toBe(false)
    expect(command.execute('group:create')).toBeUndefined()

    // 只选 1 个：建不了组 → 让位
    selection.set([a])
    expect(create.when!(ctx)).toBe(false)

    // 选 2 个：可用
    selection.set([a, b])
    expect(create.when!(ctx)).toBe(true)
    ctx.stop()
  })

  it('选中的是已删除的幽灵 id → 让位（不白吃 Ctrl+G）', async () => {
    const { ctx, nodeStore, selection } = makeCtx()
    const a = addNode(nodeStore, 'text', 100, 100)
    const b = addNode(nodeStore, 'text', 300, 200)
    await ctx.start()
    const create = ctx.get<CmdList>('command').list().find((c) => c.id === 'group:create')!

    selection.set([a, b])
    expect(create.when!(ctx)).toBe(true)
    // 两个都没了（幽灵 id）：存活数归零 → 让位
    nodeStore.removeNodes([a, b])
    expect(create.when!(ctx)).toBe(false)
    ctx.stop()
  })
})

describe('group:ungroup（Ctrl+Shift+G）when 让位', () => {
  it('选中的里没有组节点 → when 为假，让位', async () => {
    const { ctx, nodeStore, selection, command } = makeCtx()
    const a = addNode(nodeStore, 'text', 100, 100)
    await ctx.start()
    // group 类型由 groupPlugin.apply 在 start 时注册，所以组节点要在 start 之后建
    const g = addNode(nodeStore, GROUP_NODE_TYPE, 0, 0)

    const ungroup = ctx.get<CmdList>('command').list().find((c) => c.id === 'group:ungroup')!
    expect(ungroup.when, 'group:ungroup 必须声明 when').toBeTypeOf('function')

    // 没选中
    expect(ungroup.when!(ctx)).toBe(false)
    expect(command.execute('group:ungroup')).toBeUndefined()

    // 选中的是普通节点：没组可解 → 让位
    selection.set([a])
    expect(ungroup.when!(ctx)).toBe(false)

    // 选中有组节点：可用
    selection.set([g])
    expect(ungroup.when!(ctx)).toBe(true)
    ctx.stop()
  })
})
