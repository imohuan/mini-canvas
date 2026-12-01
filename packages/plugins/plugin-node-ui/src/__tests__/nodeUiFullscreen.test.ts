/**
 * 页面全屏（用户 2026-11-27 纠正口径）。
 *
 * 用户原话：「这里的全屏指的是**页面全屏**，而不是浏览器那个全屏；
 * 那个全屏可以配合页面全屏 + F11 实现」。
 *
 * 所以这里钉住三件事：
 *   1. **不用**浏览器原生全屏（不调 requestFullscreen）；
 *   2. 命令通过**节点元素上的事件**通知组件 —— 不经过模块级状态，热重载后 `k` 仍然有效
 *      （上一次 bug 就是「命令改模块变量 → 组件 watch」，热重载换实例后静默失效）；
 *   3. 搬内容优先用 moveBefore（iframe 不重载），没有这个 API 才退回 appendChild。
 */
import { describe, expect, it, vi } from 'vitest'
import { Context, NodeFactory, NodeRegistry, ThemeRegistry, NodeStore, EdgeStore, Selection, History, GraphDocument, createDocService } from '@plume-canvas/canvas-data'
import { CommandRegistry } from '@plume-canvas/kernel'
import { nodeUiPlugin, UI_NODE_TYPE } from '../nodeUiPlugin'
import { UI_FULLSCREEN_COMMAND } from '../nodeUiShortcuts'
import { UI_TOGGLE_FULLSCREEN_EVENT, applyFrameStyle, moveNodeInto, requestNodeFullscreenToggle } from '../nodeUiFullscreen'

describe('applyFrameStyle：驼峰键必须写成真正的 CSS 属性', () => {
  /**
   * ★ 2026-11-28 真机 bug：画布缩到 32%（清晰度补偿 2 倍）时，iframe 内容整体偏到
   * 卡片的右下角，只露出四分之一。
   *
   * 根因：`applyFrameStyle` 用 `style.setProperty(key, value)` 逐项写样式，而样式表里的键是
   * 驼峰的 `transformOrigin`。`setProperty` 只认带连字符的 `transform-origin`，
   * 驼峰键会被**静默丢弃**，浏览器于是退回默认的 `transform-origin: 50% 50%`；
   * 200% 的盒子再 `scale(0.5)`，绘制起点就落在宿主中心，视觉上正是“偏到右下角”。
   */
  /** 假 style 对象：只记录 setProperty 收到的键，等价于「浏览器真的认这个属性名」 */
  function fakeFrame(seen: Array<[string, string]>): HTMLIFrameElement {
    return {
      style: {
        cssText: '',
        setProperty: (k: string, v: string) => seen.push([k, v]),
      },
    } as unknown as HTMLIFrameElement
  }

  it('★ transformOrigin 要转成 transform-origin（否则 setProperty 静默丢弃）', () => {
    const seen: Array<[string, string]> = []
    applyFrameStyle(fakeFrame(seen), { display: 'block', transformOrigin: 'top left' })
    expect(seen).toEqual([
      ['display', 'block'],
      ['transform-origin', 'top left'],
    ])
  })

  it('连字符键原样传、CSS 变量不动、多段驼峰全转', () => {
    const seen: Array<[string, string]> = []
    applyFrameStyle(fakeFrame(seen), { 'max-width': 'none', zIndex: '9', '--x': '1' })
    expect(seen).toEqual([
      ['max-width', 'none'],
      ['z-index', '9'],
      ['--x', '1'],
    ])
  })
})

describe('页面全屏：命令 → 节点事件 → 组件', () => {
  it('★ 在节点元素上派事件（不看模块级状态，热重载后照样送得到）', () => {
    const host = new EventTarget() as unknown as HTMLElement
    const onToggle = vi.fn()
    host.addEventListener(UI_TOGGLE_FULLSCREEN_EVENT, onToggle)

    expect(requestNodeFullscreenToggle(() => host, 'n1')).toBe(true)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('节点不存在 → 返回 false，不抛错', () => {
    expect(requestNodeFullscreenToggle(() => null, 'n1')).toBe(false)
    expect(requestNodeFullscreenToggle(undefined, 'n1')).toBe(false)
    expect(requestNodeFullscreenToggle(() => null, '')).toBe(false)
  })

  it('★ 不用浏览器原生全屏（用户要的是页面内铺满，F11 才交给浏览器）', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../nodeUiFullscreen.ts', import.meta.url), 'utf8'),
    )
    expect(src).not.toContain('requestFullscreen(')
    expect(src).not.toContain('exitFullscreen')
  })
})

describe('搬运节点内容', () => {
  function parent(hasMoveBefore: boolean) {
    const added: Node[] = []
    const moved: Node[] = []
    const el = {
      appendChild: (n: Node) => {
        added.push(n)
        return n
      },
      ...(hasMoveBefore
        ? {
            moveBefore: (n: Node) => {
              moved.push(n)
            },
          }
        : {}),
    }
    return { el: el as unknown as HTMLElement, added, moved }
  }

  it('★ 有 moveBefore 时用它（iframe 不重载、内容不丢）', () => {
    const { el, added, moved } = parent(true)
    const node: { parentElement: HTMLElement | null } = { parentElement: null }
    // 真 moveBefore 会把 parentElement 换成新父级：假实现照做，才能验到「搬成了就不 appendChild」
    ;(el as unknown as { moveBefore: (n: { parentElement: unknown }, b: unknown) => void }).moveBefore = (n) => {
      moved.push(n as Node)
      n.parentElement = el
    }
    moveNodeInto(node as unknown as HTMLElement, el)
    expect(moved).toHaveLength(1)
    expect(added).toHaveLength(0)
  })

  it('没有 moveBefore 时退回 appendChild（老浏览器也要能全屏）', () => {
    const { el, added } = parent(false)
    const node = { parentElement: null } as unknown as HTMLElement
    moveNodeInto(node, el)
    expect(added).toHaveLength(1)
  })

  it('已经在目标里就什么都不做（避免无意义搬运）', () => {
    const { el, added, moved } = parent(true)
    const node = { parentElement: el } as unknown as HTMLElement
    moveNodeInto(node, el)
    expect(added).toHaveLength(0)
    expect(moved).toHaveLength(0)
  })

  it('★ moveBefore 静默没搬成时也要退回 appendChild（否则全屏像没按）', () => {
    const { el, added, moved } = parent(true)
    // 假 moveBefore：不报错，也没把节点搬过去（parentElement 仍是 null）
    const node = { parentElement: null } as unknown as HTMLElement
    moveNodeInto(node, el)
    expect(moved).toHaveLength(1)
    expect(added).toHaveLength(1)
  })
})

describe('★ k 命令：选中可视化节点时才接管', () => {
  /**
   * 装配一个最小宿主。
   *
   * `strictView` = 真宿主的形状：`queryNodeEl` 是**实例方法**，内部读 `this.viewport`
   * （与 canvas-render 的 ViewService 一致）。命令如果把方法拆下来传走，this 就丢了 → 抛 TypeError。
   */
  function boot(opts: { strictView?: boolean } = {}) {
    const commands = new CommandRegistry()
    const queryNodeEl = vi.fn((_id: string) => null as HTMLElement | null)
    const ctx = new Context()
    const nodeStore = new NodeStore()
    const edgeStore = new EdgeStore()
    const selection = new Selection()
    const history = new History({
      snapshot: () => ({ nodes: JSON.parse(JSON.stringify(nodeStore.getNodes())), edges: JSON.parse(JSON.stringify(edgeStore.getEdges())) }),
      restore: (g: { nodes: unknown[]; edges: unknown[] }) => { nodeStore.replaceAll(g.nodes as never); edgeStore.replaceAll(g.edges as never) },
    })
    ctx.inject('selection', selection)
    ctx.inject('doc', createDocService({ nodeStore, edgeStore, graph: new GraphDocument(nodeStore, edgeStore, selection, history), history }))
    const view = opts.strictView
      ? {
          viewport: { getViewport: () => ({ x: 0, y: 0, zoom: 1 }) },
          fitTo: vi.fn(),
          queryNodeEl(this: { viewport?: unknown }, id: string): HTMLElement | null {
            // 真机就是在这里炸的：this 丢了 → reading 'viewport' of undefined
            void this.viewport
            return queryNodeEl(id)
          },
        }
      : { queryNodeEl, fitTo: vi.fn() }
    ctx.inject('view', view as never)
    ctx.inject('command', commands)
    ctx.inject('nodeFactory', new NodeFactory())
    ctx.inject('nodeRegistry', new NodeRegistry())
    ctx.inject('themeRegistry', new ThemeRegistry())
    ctx.inject('settings', { get: () => undefined } as never)
    return { ctx, commands, queryNodeEl }
  }

  it('★ 不能丢 this：view.queryNodeEl 依赖自身实例（真机 TypeError 的那条路）', async () => {
    const { ctx, commands, queryNodeEl } = boot({ strictView: true })
    ctx.plugin(nodeUiPlugin)
    await ctx.start()
    const created = ctx.get('doc').createNode(UI_NODE_TYPE, { x: 0, y: 0 })
    ctx.get('selection').add(created)

    expect(() => commands.execute(UI_FULLSCREEN_COMMAND)).not.toThrow()
    expect(queryNodeEl).toHaveBeenCalledWith(created)
    ctx.stop()
  })

  /**
   * 防回归：命令实现里不能再出现「把方法拆下来直接传」的写法。
   * 真机报错就是那句 `requestNodeFullscreenToggle(view?.queryNodeEl, id)`。
   */
  it('★ 源码里不许把 view.queryNodeEl 当函数直接传走（丢 this 的写法）', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../nodeUiPlugin.ts', import.meta.url), 'utf8'),
    )
    expect(src).not.toMatch(/requestNodeFullscreenToggle\(\s*view\??\.queryNodeEl\s*,/)
  })

  it('选中一个可视化节点按 k → 去渲染层查这个节点的元素', async () => {
    const { ctx, commands, queryNodeEl } = boot()
    ctx.plugin(nodeUiPlugin)
    await ctx.start()
    const created = ctx.get('doc').createNode(UI_NODE_TYPE, { x: 0, y: 0 })
    ctx.get('selection').add(created)

    commands.execute(UI_FULLSCREEN_COMMAND)
    expect(queryNodeEl).toHaveBeenCalledWith(created)
    ctx.stop()
  })

  it('没选中 / 选中别的类型 → 让位（不抢键）', async () => {
    const { ctx, commands, queryNodeEl } = boot()
    ctx.plugin(nodeUiPlugin)
    await ctx.start()
    const doc = ctx.get('doc')
    doc.registerType({ type: 'image', label: '图片', defaultSize: { w: 100, h: 100 } } as never)
    const imageId = doc.createNode('image', { x: 0, y: 0 })
    ctx.get('selection').add(imageId)

    commands.execute(UI_FULLSCREEN_COMMAND)
    expect(queryNodeEl).not.toHaveBeenCalled()
    ctx.stop()
  })

})
