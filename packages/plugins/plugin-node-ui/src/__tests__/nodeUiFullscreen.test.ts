// @vitest-environment happy-dom
/**
 * 页面全屏（用户 2026-11-27 纠正口径，2026-12-04 改为原地放大）。
 *
 * 用户原话：「这里的全屏指的是**页面全屏**，而不是浏览器那个全屏；
 * 那个全屏可以配合页面全屏 + F11 实现」。
 *
 * 所以这里钉住三件事：
 *   1. **不用**浏览器原生全屏（不调 requestFullscreen）；
 *   2. 命令通过**节点元素上的事件**通知组件 —— 不经过模块级状态，热重载后 `k` 仍然有效
 *      （上一次 bug 就是「命令改模块变量 → 组件 watch」，热重载换实例后静默失效）；
 *   3. 全屏**只改样式、不搬 DOM**（搬 iframe 换父级会重载文档 → 输入全丢）。
 */
import { describe, expect, it, vi } from 'vitest'
import { Context, NodeFactory, NodeRegistry, ThemeRegistry, NodeStore, EdgeStore, Selection, History, GraphDocument, createDocService } from '@plume-canvas/canvas-data'
import { CommandRegistry } from '@plume-canvas/kernel'
import { nodeUiPlugin, UI_NODE_TYPE } from '../nodeUiPlugin'
import { UI_FULLSCREEN_COMMAND } from '../nodeUiShortcuts'
import {
  FULLSCREEN_Z_INDEX,
  UI_TOGGLE_FULLSCREEN_EVENT,
  applyFrameStyle,
  computeFullscreenLayout,
  ensureFullscreenStyle,
  fullscreenAncestorCss,
  inverseOfChain,
  normalizeTransformOrigin,
  parseMatrix,
  invertMatrix,
  removeFullscreenStyle,
  requestNodeFullscreenToggle,
} from '../nodeUiFullscreen'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/** 读源码用绝对路径：happy-dom 环境下 import.meta.url 不是 file:，不能拿它拼 URL */
function readSource(relative: string): string {
  return readFileSync(resolve(process.cwd(), 'src', relative), 'utf8')
}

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
    const src = readSource('nodeUiFullscreen.ts')
    expect(src).not.toContain('requestFullscreen(')
    expect(src).not.toContain('exitFullscreen')
  })
})

describe('★ 全屏不再搬 DOM（搬父级会让 iframe 重载文档）', () => {
  it('源码里不许出现 moveNodeInto / appendChild 搬运', async () => {
    const src = readSource('nodeUiFullscreen.ts')
    expect(src).not.toContain('moveNodeInto')
    expect(src).not.toMatch(/removeChild((iframe|node))/)
  })
})

describe('矩阵工具', () => {
  it('parseMatrix：解析 matrix(...)；scale(...) 与非法值返回 null', () => {
    expect(parseMatrix('matrix(0.5, 0, 0, 0.5, 100, 50)')).toEqual([0.5, 0, 0, 0.5, 100, 50])
    expect(parseMatrix('scale(0.5)')).toBeNull()
    expect(parseMatrix('matrix(1, 2, 3)')).toBeNull()
    expect(parseMatrix('none')).toBeNull()
  })

  it('invertMatrix：与单位矩阵相乘得到单位矩阵；退化矩阵返回 null', () => {
    const m: [number, number, number, number, number, number] = [0.5, 0, 0, 0.5, 140, 70]
    const inv = invertMatrix(m)!
    expect(inv).not.toBeNull()
    // m × inv ≈ I
    const [a, b, c, d, e, f] = m
    const [ia, ib, ic, id, ie, iff] = inv
    expect(a * ia + c * ib).toBeCloseTo(1, 6)
    expect(a * ic + c * id).toBeCloseTo(0, 6)
    expect(b * ia + d * ib).toBeCloseTo(0, 6)
    expect(b * ic + d * id).toBeCloseTo(1, 6)
    expect(a * ie + c * iff + e).toBeCloseTo(0, 6)
    expect(b * ie + d * iff + f).toBeCloseTo(0, 6)
    expect(invertMatrix([0, 0, 0, 0, 0, 0])).toBeNull()
  })
})

describe('computeFullscreenLayout：铺满视口且不搬 DOM', () => {
  function makeFrame(parent: HTMLElement | null): HTMLIFrameElement {
    return { parentElement: parent, style: {}, classList: { add() {}, remove() {} }, getAttribute: () => null } as unknown as HTMLIFrameElement
  }

  /*
   * happy-dom 的 getComputedStyle 读不到 transform（永远返回 'none'），
   * 所以「连乘 + 求逆」的数值本身用 inverseOfChain 单测钉，DOM 这层只钉结构与副作用。
   */
  it('★ 连乘 + 求逆：单层 scale(0.5) → scale(2)', () => {
    expect(inverseOfChain([[0.5, 0, 0, 0.5, 0, 0]])!.map(Math.abs)).toEqual([2, 0, 0, 2, 0, 0])
  })

  it('★ 连乘 + 求逆：画布层 translate(100,50)scale(.5) × 节点层 translate(20,10)', () => {
    /*
     * combined = M_pane × M_node = scale(.5) translate(110, 55)；
     * 逆 = scale(2) translate(-220, -110)，即把祖先原点精确映回视口 (0,0)。
     */
    const inv = inverseOfChain([
      [0.5, 0, 0, 0.5, 100, 50],
      [1, 0, 0, 1, 20, 10],
    ])!
    expect(inv[0]).toBeCloseTo(2, 6)
    expect(inv[3]).toBeCloseTo(2, 6)
    // 逆矩阵把点 (0,0) 映到 (-220, -120) 的相反数位置：验证「祖先原点落在视口原点」
    expect(inv[4]).toBeCloseTo(-220, 6)
    expect(inv[5]).toBeCloseTo(-110, 6)
  })

  it('★ 连乘 + 求逆：恒等链 → 单位矩阵；退化链 → null', () => {
    expect(inverseOfChain([])!.map(Math.abs)).toEqual([1, 0, 0, 1, 0, 0])
    expect(inverseOfChain([[0, 0, 0, 0, 0, 0]])).toBeNull()
  })

  /**
   * ★ 2026-12-04 真机：卡片是 `transform-origin: center`，缩放围绕中心做。
   * 只乘原始矩阵会漏掉原点偏移，全屏后内容缩小并向上跳。这里钉住归一化公式。
   */
  it('★ transform-origin 归一：center 原点要把偏移补进平移分量', () => {
    // 200×100 的盒子，中心原点 = (100, 50)，缩放 0.5
    const m: [number, number, number, number, number, number] = [0.5, 0, 0, 0.5, 0, 0]
    const n = normalizeTransformOrigin(m, '100px 50px', 200, 100)
    // 新增平移 = origin - M·origin = (100,50) - (50,25) = (50,25)
    expect(n[0]).toBeCloseTo(0.5, 6)
    expect(n[3]).toBeCloseTo(0.5, 6)
    expect(n[4]).toBeCloseTo(50, 6)
    expect(n[5]).toBeCloseTo(25, 6)
  })

  it('transform-origin 已经是左上角 → 原样返回（画布缩放层 / 节点位移层都是这种）', () => {
    const m: [number, number, number, number, number, number] = [0.5, 0, 0, 0.5, 100, 50]
    expect(normalizeTransformOrigin(m, '0px 0px', 200, 100)).toEqual(m)
  })

  it('百分比与关键字原点都能解析（50% 50% / center center）', () => {
    const m: [number, number, number, number, number, number] = [2, 0, 0, 2, 0, 0]
    const a = normalizeTransformOrigin(m, '50% 50%', 400, 200)
    expect(a[4]).toBeCloseTo(-200, 6)
    expect(a[5]).toBeCloseTo(-100, 6)
    expect(normalizeTransformOrigin(m, 'center center', 400, 200)).toEqual(a)
  })

  it('★ 视口尺寸按像素给、fixed 定位、transform-origin 在左上', () => {
    const body = document.body
    const pane = document.createElement('div')
    body.appendChild(pane)

    const frame = makeFrame(pane)
    const hooks = computeFullscreenLayout(frame)
    expect(hooks.style.position).toBe('fixed')
    expect(hooks.style.top).toBe('0')
    expect(hooks.style.left).toBe('0')
    expect(hooks.style.width).toBe(window.innerWidth + 'px')
    expect(hooks.style.height).toBe(window.innerHeight + 'px')
    expect(hooks.style['max-width']).toBe('none')
    expect(hooks.style['transform-origin']).toBe('0 0')
    hooks.restore()
    pane.remove()
  })

  /**
   * ★ 2026-12-04 用户指出的第 2 种做法：**只注入一条规则**，用 `:has()` 统一覆盖祖先链，
   * 不逐个祖先写内联样式 —— 所以退出时也不存在"回滚祖先 style"这回事。
   */
  it('★ 祖先的裁剪/层叠靠一条 :has() 规则统一覆盖（不是逐个写内联样式）', () => {
    const css = fullscreenAncestorCss()
    expect(css).toContain(':has(iframe.ui-frame.is-page-fullscreen)')
    expect(css).toContain('overflow: visible !important')
    expect(css).toContain('z-index: ' + FULLSCREEN_Z_INDEX + ' !important')
    // 不能连 html / body 一起改：会动整页滚动
    expect(css).toContain(':not(html)')
    expect(css).toContain(':not(body)')
  })

  /**
   * ★ 2026-12-04 真机：放开祖先 overflow 后，画布上远处的节点会撑大整页，
   * 全屏时右侧/底部冒出全局滚动条（用户截图）。规则必须同时锁住 html / body 的滚动。
   */
  it('★ 全屏时锁住整页滚动（否则远处节点撑出全局滚动条）', () => {
    const css = fullscreenAncestorCss()
    expect(css).toContain('html:has(iframe.ui-frame.is-page-fullscreen)')
    expect(css).toContain('body:has(iframe.ui-frame.is-page-fullscreen)')
    // 锁滚动的那段必须是 hidden，不能沿用上面的 visible
    const lockBlock = css.slice(css.indexOf('html:has('))
    expect(lockBlock).toContain('overflow: hidden !important')
  })

  it('★ 规则只注入一份，退出时整条删除', () => {
    removeFullscreenStyle(document)
    ensureFullscreenStyle(document)
    ensureFullscreenStyle(document)
    expect(document.querySelectorAll('style#' + 'plume-ui-page-fullscreen-style')).toHaveLength(1)
    removeFullscreenStyle(document)
    expect(document.getElementById('plume-ui-page-fullscreen-style')).toBeNull()
  })

  it('★ 祖先的内联样式一个字节都不改', () => {
    const body = document.body
    const card = document.createElement('div')
    card.style.cssText = 'position:relative;z-index:1;overflow:hidden'
    const stamp = card.getAttribute('style')
    body.appendChild(card)
    const hooks = computeFullscreenLayout(makeFrame(card))
    expect(card.getAttribute('style')).toBe(stamp)
    hooks.restore()
    expect(card.getAttribute('style')).toBe(stamp)
    card.remove()
  })

  it('拿不到逆矩阵时退化成 100vw×100vh（仍然 fixed、仍然不搬 DOM）', () => {
    const body = document.body
    const pane = document.createElement('div')
    // 退化矩阵（行列式为 0）：这条链求不出逆矩阵 → 退化成视口单位
    pane.style.transform = 'matrix(0,0,0,0,0,0)'
    body.appendChild(pane)
    const hooks = computeFullscreenLayout(makeFrame(pane))
    expect(hooks.style.width).toBe('100vw')
    expect(hooks.style.height).toBe('100vh')
    expect(hooks.style.transform).toBeUndefined()
    hooks.restore()
    pane.remove()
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
    const src = readSource('nodeUiPlugin.ts')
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
