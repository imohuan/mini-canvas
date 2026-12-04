/**
 * G 聚焦选中节点的内容（用户 2026-12-04）。
 *
 * 钉住三条契约：
 *   1. **所有节点类型**都接管（用户明确：G 是全局快捷键，挑中的是谁就框谁）；
 *      只有「恰好选中一个」才生效，没选 / 多选一律让位（不抢别人的 g）；
 *   2. 取景参数固定：四周 50px、不避界面条、不含节点上下控制栏；
 *      且**不读**「自动布局聚焦」那组设置（那是 F 的口径，改面板不该影响 G）。
 */
import { describe, expect, it, vi } from 'vitest'
import { Context, NodeStore, EdgeStore, Selection, History, GraphDocument, createDocService } from '@plume-canvas/canvas-data'
import { CommandRegistry } from '@plume-canvas/kernel'
import {
  autoLayoutPlugin,
  FOCUS_CONTENT_PADDING,
  focusContentFitOptions,
  resolveFocusContentTarget,
} from '../autoLayoutPlugin'

describe('G 聚焦：目标判定', () => {
  it('恰好选中一个节点 → 归它（不看类型）', () => {
    expect(resolveFocusContentTarget(['a'])).toBe('a')
  })

  it('没选中 / 多选 → 让位', () => {
    expect(resolveFocusContentTarget([])).toBe('')
    expect(resolveFocusContentTarget(['a', 'c'])).toBe('')
  })
})

describe('G 聚焦：取景参数', () => {
  it('★ 四周 50px，不避界面条，不含节点上下控制栏', () => {
    expect(FOCUS_CONTENT_PADDING).toBe(50)
    expect(focusContentFitOptions()).toEqual({ padding: 50, includeBars: 'none', includeNodeTopBar: false })
  })

  /**
   * 与 F 的关键差异：G 的参数**不读**设置面板。
   * F 改「聚焦留白 / 避开界面条 / 聚焦高度占比」会立刻影响 F，但 G 永远是固定那份。
   */
  it('★ 固定参数不依赖设置：调用方改面板不影响 G 的取景', () => {
    const opts = focusContentFitOptions()
    // 每次调用都返回全新对象且值恒定（不缓存面板状态）
    expect(focusContentFitOptions()).toEqual(opts)
    expect(focusContentFitOptions()).not.toBe(opts)
  })
})

describe('G 聚焦：命令注册与让位', () => {
  /** 最小宿主：只有 doc / selection / view / 命令场 */
  function boot() {
    const ctx = new Context()
    const nodeStore = new NodeStore()
    nodeStore.registerType({ type: 'text', label: '文本', defaultSize: { w: 200, h: 100 } })
    nodeStore.registerType({ type: 'ui', label: '可视化', defaultSize: { w: 420, h: 320 } })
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

  it('选中一个节点按 G → 用固定参数聚焦它（不读 F 的设置）', async () => {
    async function run() {
      const { ctx, nodeStore, command, fitTo, selection } = boot()
      nodeStore.addNodes([{ type: 'ui', position: { x: 0, y: 0 }, size: { w: 420, h: 320 } }])
      const id = nodeStore.getNodes().at(-1)!.id
      selection.add(id)
      await ctx.start()
      expect(command.execute('auto-layout:focus-content')).not.toBe(false)
      expect(fitTo).toHaveBeenLastCalledWith([id], {
        padding: 50,
        includeBars: 'none',
        includeNodeTopBar: false,
      })
      // 不读 F 的那组设置：改面板值后参数仍是固定那份
      const settings = ctx.get<{ set(k: string, v: string | number | boolean): boolean }>('settings')
      settings.set('focusPadding', 200)
      settings.set('focusIncludeBars', 'both')
      settings.set('focusHeightRatio', 0.9)
      command.execute('auto-layout:focus-content')
      expect(fitTo).toHaveBeenLastCalledWith([id], {
        padding: 50,
        includeBars: 'none',
        includeNodeTopBar: false,
      })
      ctx.stop()
    }
    await run()
  })

  it('★ 图片 / 文本等其它类型也接管（G 是全局快捷键）', async () => {
    async function run() {
      const { ctx, nodeStore, command, fitTo, selection } = boot()
      nodeStore.addNodes([
        { type: 'text', position: { x: 0, y: 0 } },
        { type: 'text', position: { x: 400, y: 0 } },
      ])
      const [a, b] = nodeStore.getNodes().map((n) => n.id)
      await ctx.start()
      selection.add(a)
      const cmds = ctx.get<{ list(): Array<{ id: string; when?: (c: unknown) => boolean }> }>('command')
      const g = cmds.list().find((c) => c.id === 'auto-layout:focus-content')!
      expect(g.when?.(ctx)).toBe(true)
      command.execute('auto-layout:focus-content')
      expect(fitTo).toHaveBeenLastCalledWith([a], {
        padding: 50,
        includeBars: 'none',
        includeNodeTopBar: false,
      })
      // 多选：让位
      selection.add(b)
      expect(g.when?.(ctx)).toBe(false)
      ctx.stop()
    }
    await run()
  })

  it('多选 / 没选中 → G 不接管（when 让位）', async () => {
    async function run() {
      const { ctx, nodeStore, command, fitTo, selection } = boot()
      nodeStore.addNodes([
        { type: 'text', position: { x: 0, y: 0 } },
        { type: 'ui', position: { x: 300, y: 0 }, size: { w: 420, h: 320 } },
        { type: 'ui', position: { x: 800, y: 0 }, size: { w: 420, h: 320 } },
      ])
      const [, ui1, ui2] = nodeStore.getNodes().map((n) => n.id)
      await ctx.start()

      // 多选：不接管
      selection.add(ui1)
      selection.add(ui2)
      const cmds = ctx.get<{ list(): Array<{ id: string; when?: (c: unknown) => boolean }> }>('command')
      const g = cmds.list().find((c) => c.id === 'auto-layout:focus-content')!
      expect(g.when?.(ctx)).toBe(false)
      // when 为假时命令场直接让位（execute 返回 undefined），不执行 run
      expect(command.execute('auto-layout:focus-content')).toBeUndefined()

      // 没选中：不接管
      selection.clear()
      expect(g.when?.(ctx)).toBe(false)
      expect(fitTo).not.toHaveBeenCalled()
      ctx.stop()
    }
    await run()
  })
})
