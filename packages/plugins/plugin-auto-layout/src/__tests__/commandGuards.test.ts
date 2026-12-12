/**
 * F / Ctrl+L 的 when 让位（2026-12-12 实测发现的问题）。
 *
 * 内核 findCommandByKeys 的口径：when 为假 → **让位**给同键的其它命令；
 * 而**没有** when 的命令会「命中即吃掉」—— 宿主（useCanvasKeyboard）先 preventDefault()
 * 再 runCommand，哪怕 run 里发现无事可做直接 return false，键也已经没了。
 *
 * 本文件锁住：
 * - F（聚焦选中）：没选中任何节点时必须让位（原来会白白吃掉 f）；
 * - Ctrl/Cmd+L（自动布局）：画布空的时候必须让位。
 *
 * G（focus-content）早就有 when，这里只做回归，防止被改坏。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  Context,
  NodeStore,
  EdgeStore,
  Selection,
  History,
  GraphDocument,
  createDocService,
} from '@plume-canvas/canvas-data'
import { CommandRegistry } from '@plume-canvas/kernel'
import { autoLayoutPlugin } from '../autoLayoutPlugin'

/** 最小宿主：只有 doc / selection / view / 命令场（与 focusContent.test.ts 同一套） */
function boot() {
  const ctx = new Context()
  const nodeStore = new NodeStore()
  nodeStore.registerType({ type: 'text', label: '文本', defaultSize: { w: 200, h: 100 } })
  const edgeStore = new EdgeStore()
  const selection = new Selection()
  ctx.inject('selection', selection)
  const history = new History({
    snapshot: () => JSON.parse(JSON.stringify(nodeStore.getNodes())),
    restore: (nodes: unknown) => nodeStore.replaceAll(nodes as never),
  })
  ctx.inject(
    'doc',
    createDocService({
      nodeStore,
      edgeStore,
      graph: new GraphDocument(nodeStore, edgeStore, selection, history),
      history,
    }),
  )
  const command = new CommandRegistry()
  ctx.inject('command', command)
  const fitTo = vi.fn(() => true)
  ctx.inject('view', {
    getNodeRect: (id: string) => {
      const n = nodeStore.getNode(id)
      return n ? { id, x: n.position.x, y: n.position.y, w: n.size?.w ?? 200, h: n.size?.h ?? 100 } : null
    },
    getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
    fitView: () => undefined,
    fitTo,
  } as never)
  ctx.plugin(autoLayoutPlugin)
  return { ctx, nodeStore, command, fitTo, selection }
}

type CmdList = { list(): Array<{ id: string; when?: (c: unknown) => boolean }> }

describe('F 聚焦选中：没选中时让位', () => {
  it('没选中 → when 为假，命令不执行（不白吃 f 键）', async () => {
    const { ctx, nodeStore, command, selection } = boot()
    nodeStore.addNodes([{ type: 'text', position: { x: 0, y: 0 } }])
    await ctx.start()

    const f = ctx.get<CmdList>('command').list().find((c) => c.id === 'auto-layout:focus-selected')!
    expect(f.when, 'focus-selected 必须声明 when').toBeTypeOf('function')
    expect(f.when!(ctx)).toBe(false)
    expect(command.execute('auto-layout:focus-selected')).toBeUndefined()

    // 选中一个 → 可用
    selection.add(nodeStore.getNodes()[0].id)
    expect(f.when!(ctx)).toBe(true)
    ctx.stop()
  })
})

describe('Ctrl/Cmd+L 自动布局：空画布让位', () => {
  it('一个节点都没有 → when 为假，命令不执行', async () => {
    const { ctx, nodeStore, command } = boot()
    await ctx.start()

    const run = ctx.get<CmdList>('command').list().find((c) => c.id === 'auto-layout:run')!
    expect(run.when, 'auto-layout:run 必须声明 when').toBeTypeOf('function')
    expect(run.when!(ctx)).toBe(false)
    expect(command.execute('auto-layout:run')).toBeUndefined()

    // 有节点 → 可用
    nodeStore.addNodes([{ type: 'text', position: { x: 0, y: 0 } }])
    expect(run.when!(ctx)).toBe(true)
    ctx.stop()
  })
})

describe('G 聚焦内容：when 回归（早就有，别被改坏）', () => {
  it('恰好选中一个才接管', async () => {
    const { ctx, nodeStore, selection } = boot()
    nodeStore.addNodes([
      { type: 'text', position: { x: 0, y: 0 } },
      { type: 'text', position: { x: 400, y: 0 } },
    ])
    await ctx.start()
    const [a, b] = nodeStore.getNodes().map((n) => n.id)
    const g = ctx.get<CmdList>('command').list().find((c) => c.id === 'auto-layout:focus-content')!
    expect(g.when!(ctx)).toBe(false)
    selection.add(a)
    expect(g.when!(ctx)).toBe(true)
    selection.add(b)
    expect(g.when!(ctx)).toBe(false)
    ctx.stop()
  })
})
