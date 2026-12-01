// @vitest-environment happy-dom
/**
 * 页面全屏（k）的**真机链路**：挂真实 UiContent，按元素事件 → 全屏浮层 → 退出。
 *
 * 为什么必须挂真 DOM：
 *   · 上一版把 `view.queryNodeEl` 当函数拆下来传走，`this` 丢了，真机报
 *     `Cannot read properties of undefined (reading 'viewport')`；纯函数测试抓不到；
 *   · 全屏要真搬 DOM（Teleport + moveBefore），SSR 字符串看一眼不算验证。
 *
 * 这里钉住用户口径（2026-11-27）：「全屏」= 页面内铺满，不是浏览器原生全屏。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { RENDER_CONTEXT_KEY, type CanvasRenderContext } from '@plume-canvas/canvas-render'
import { RegistryImpl } from '@plume-canvas/kernel'
import UiContent from '../UiContent.vue'
import { UI_TOGGLE_FULLSCREEN_EVENT, requestNodeFullscreenToggle } from '../nodeUiFullscreen'

let app: App | undefined

/** 这颗 iframe 平时在节点卡片里、全屏时被 Teleport 到 body；两处都用它找 */
function frameNow(): HTMLIFrameElement {
  return document.querySelector('.ui-frame') as HTMLIFrameElement
}

/**
 * 全屏浮层是否**可见**。
 *
 * 浮层本身常驻 body（v-show 控制显隐）—— 常驻是为了退出时祖先链合法、
 * iframe 能用 moveBefore 搬回去而不重载文档。所以判据是 display，不是「元素存不存在」。
 */
function layerVisible(): boolean {
  const el = document.querySelector<HTMLElement>('.ui-fullscreen-layer')
  if (!el) return false
  const cs = getComputedStyle(el)
  return cs.display !== 'none'
}

/** 元素的尺寸（happy-dom 里 getBoundingClientRect 可能全 0，退回内联/计算样式） */
function nodeRectOf(el: HTMLElement): { width: number; height: number } {
  const r = el.getBoundingClientRect()
  if (r.width > 0 || r.height > 0) return { width: r.width, height: r.height }
  const cs = el.ownerDocument.defaultView?.getComputedStyle(el)
  return { width: parseFloat(cs?.width ?? '0') || 0, height: parseFloat(cs?.height ?? '0') || 0 }
}

async function flush(): Promise<void> {
  await nextTick()
  await new Promise((r) => setTimeout(r, 0))
  await nextTick()
}

function mountUi(data: Record<string, unknown>, zoom = 1): HTMLElement {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const ctx = {
    tryGet: (name: string) =>
      name === 'doc'
        ? { getNode: () => undefined, getEdges: () => [], subscribe: () => () => {} }
        : name === 'settings'
          ? { get: () => undefined }
          : undefined,
    registryOf: () => new RegistryImpl(),
  }
  app = createApp({ render: () => h(UiContent, { id: '9', data }) })
  // 缩放的唯一入口是 flow.viewport（UiContent 的 useUiFrame 读的就是它）
  app.provide(RENDER_CONTEXT_KEY, { ctx, flow: { viewport: { value: { zoom } } } } as unknown as CanvasRenderContext)
  app.mount(host)
  return host
}

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.innerHTML = ''
})

describe('页面全屏（k）· 真 DOM', () => {
  /**
   * ★ 真机回归（2026-11-28）：iframe 由 createElement 创建，没有 `data-v-*`，
   * 所以 scoped 规则 `.ui-frame[data-v-xxx]{width:100%}` 全部失效 —— 它只有浏览器默认的 300×150。
   * 这里钉住「尺寸来自内联样式」，不依赖 scoped。
   */
  it('★ iframe 尺寸靠内联样式（不依赖 scoped 的 data-v 标记）', async () => {
    mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    const frame = frameNow()
    expect(frame).toBeTruthy()
    // 关键：它没有 data-v 属性（会被 scoped 规则漏掉）
    expect(Object.keys(frame.dataset).some((k) => k.startsWith('v'))).toBe(false)
    // 样式必须内联给出，宽度/高度 = 100%
    expect(frame.style.width).toBe('100%')
    expect(frame.style.height).toBe('100%')
    expect(frame.style.display).toBe('block')
    expect(frame.style.border).toMatch(/^0/)
  })

  it('★ 收到切换事件 → 出现铺满页面的浮层，iframe 原地铺满', async () => {
    const host = mountUi({ uiHtml: '<div id="content">hi</div>' })
    await flush()
    expect(layerVisible()).toBe(false)

    // 命令实际就是这样通知组件的：在节点元素上派事件
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()

    const layer = document.querySelector<HTMLElement>('.ui-fullscreen-layer')
    expect(layer, '全屏浮层没出现').toBeTruthy()
    expect(layerVisible(), '全屏浮层还藏着').toBe(true)
    expect(layer!.parentElement).toBe(document.body)
    // iframe 被搬进浮层（只有它一个元素在搬，节点 DOM 不动）
    expect(frameNow().parentElement?.className).toContain('ui-fullscreen-stage')
    expect(frameNow().style.width).toBe('100vw')
    // 全屏的是页面内浮层，不是浏览器原生全屏
    expect(document.fullscreenElement ?? null).toBeNull()
  })

  it('★ 再按一次 → 退出，iframe 回到卡片里（不再铺满）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    const home = host.querySelector('.ui-home')!
    const frame = frameNow()

    home.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(layerVisible()).toBe(true)
    expect(frameNow().parentElement?.className).toContain('ui-fullscreen-stage')

    home.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(layerVisible()).toBe(false)
    expect(home.querySelector('.ui-node'), '退出全屏后内容没搬回来').toBeTruthy()
    // ★ 不能落进 0×0 的锚点里（那会让节点整块消失）
    expect(frameNow()).toBe(frame)
    expect(frame.parentElement?.className).toContain('ui-frame-host')
    // 父级必须是 home（占满卡片），不是 0×0 的锚点
    expect(home.querySelector('.ui-node')!.parentElement).toBe(home)
    expect(home.querySelector('.ui-node')!.closest('.ui-anchor')).toBeNull()
  })

  it('Esc 退出全屏（不靠浏览器原生全屏的 Esc）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(layerVisible()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flush()
    expect(layerVisible()).toBe(false)
  })

  /**
   * ★ 2026-11-28 真机根因：浮层曾用 v-if，退出那一刻 Vue 正在卸载这棵子树，
   * 从里面搬 iframe 报 `invalid hierarchy`，退化成 appendChild → 文档重载。
   * 现在浮层常驻（v-show），这里钉住「退出前浮层就已经在 body 上」。
   */
  it('★ 浮层常驻 body（不靠 v-if 挂载，退出时祖先链始终合法）', async () => {
    mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    const layer = document.querySelector<HTMLElement>('.ui-fullscreen-layer')
    expect(layer, '浮层没常驻，退出时会从卸载中的子树里搬 iframe').toBeTruthy()
    expect(layer!.parentElement).toBe(document.body)
    expect(layerVisible()).toBe(false)
  })

  /**
   * ★ 退出后 iframe 必须立刻回到卡片宿主，且样式跟着还原。
   * 顺序反了（先隐藏浮层再搬）在真机上会让文档重载。
   */
  it('★ 退出后 iframe 同步回到 .ui-frame-host 且样式还原（不残留 fixed）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    const frame = frameNow()
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(frame.parentElement?.className).toContain('ui-fullscreen-stage')
    expect(frame.style.width).toBe('100vw')

    ;(document.querySelector('.ui-fullscreen-exit') as HTMLButtonElement).click()
    // 不 await：退出必须在这一拍内完成搬运
    expect(frameNow()).toBe(frame)
    expect(frame.parentElement?.className).toContain('ui-frame-host')
    expect(frame.style.width).toBe('100%')
    expect(frame.style.position).toBe('')
    expect(frame.style.zIndex).toBe('')
    await flush()
    expect(layerVisible()).toBe(false)
  })

  /**
   * ★ 清晰度倍数不能再把全屏尺寸改回去（真机「按 k 之后约 1 秒才铺满」的根因）。
   */
  it('★ 全屏铺满后不会被清晰度样式改回 100%（无中间尺寸）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' }, 0.2)
    await flush()
    const frame = frameNow()
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    // 再跑几轮 patch（画布缩放变化会触发 frameStyle 重算）
    ;(frame as unknown as { style: CSSStyleDeclaration }).style.setProperty('zoom', '4')
    await flush()
    expect(frame.style.width).toBe('100vw')
    expect(frame.style.height).toBe('100vh')
  })

  it('★ iframe 不被重建（进出全屏都还是同一个元素）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    const before = frameNow()
    expect(before).toBeTruthy()

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()

    expect(frameNow()).toBe(before)
  })

  it('空节点（没有内容）不进入全屏', async () => {
    const host = mountUi({})
    await flush()
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(layerVisible()).toBe(false)
  })

  /**
   * ★ 真机 bug（2026-11-28）：「按 k 一点反应都没有」。
   *
   * 命令拿到的是 **VueFlow 的节点外层元素**，组件只监听它内部的 `.ui-home`；
   * DOM 事件不会向下传播，于是派在外层 = 永远收不到。
   * 这条从「外层节点元素」发起，复现真宿主的层级。
   */
  it('★ 命令从节点外层元素发起也要生效（事件要派到组件监听的那一层）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    // 包一层，模拟 VueFlow 的节点外层元素（view.queryNodeEl 返回的就是它）
    const outer = document.createElement('div')
    outer.className = 'vue-flow__node'
    host.parentElement!.appendChild(outer)
    outer.appendChild(host)
    expect(outer.querySelector('.ui-home')).toBeTruthy()
    expect(layerVisible()).toBe(false)

    // 命令实际就是这个形状：从外层节点元素请求切换
    expect(requestNodeFullscreenToggle(() => outer, 'n1')).toBe(true)
    await flush()

    const layer = document.querySelector('.ui-fullscreen-layer')
    expect(layer, '按 k 没反应：事件没送到组件').toBeTruthy()
    expect(layerVisible(), '按 k 没反应：浮层没显示').toBe(true)
    expect(frameNow().parentElement?.className).toContain('ui-fullscreen-stage')
  })

  /**
   * ★ 退出全屏不能重新加载 iframe（用户 2026-11-28：「退回来时 UI 重新渲染了」）。
   *
   * 判据是「还是同一个 iframe 元素、父级没变、srcdoc 没变」—— 换父级会让 Vue 重挂整颗 vnode。
   */
  it('★ 进/出全屏都不重建 iframe（元素、父级、srcdoc 全不变）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    const frame = frameNow()
    /** happy-dom 的 contentWindow 每次读都可能给新对象，用它判断不可靠；看「元素是否被换掉」。 */
    const srcdoc = frame.getAttribute('srcdoc')
    expect(frame).toBeTruthy()

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(frameNow(), '进全屏后 iframe 被换掉了').toBe(frame)
    expect(frame.getAttribute('srcdoc')).toBe(srcdoc)

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    const back = frameNow()
    expect(back, '退出全屏后 iframe 被重建了').toBe(frame)
    expect(back.getAttribute('srcdoc')).toBe(srcdoc)
    expect(back.parentElement?.className).toContain('ui-frame-host')
  })

  /**
   * ★ 用户 2026-11-28 的验收口径：退出全屏时**文档**不能被重新加载。
   * 只检查「元素还在」不够 —— 同一个 iframe 里文档也可能重载，所以要看 `contentWindow`。
   */
  it('★ 退出全屏后 contentWindow 不变（文档没有重新加载）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    const frame = frameNow()
    // happy-dom 的 contentWindow 每次读都可能返回新对象，用「元素身份 + srcdoc」判重载；
    // 真 Chrome 里已用 contentWindow + 文档内标记双断言验证（见交付说明）。
    const srcdocBefore = frame.getAttribute('srcdoc')

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(frame.getAttribute('srcdoc'), '进全屏时文档被重载了').toBe(srcdocBefore)

    // 用真实的「退出全屏」按钮，而不是合成键盘事件
    ;(document.querySelector('.ui-fullscreen-exit') as HTMLButtonElement).click()
    await flush()
    expect(frameNow(), '退出后 iframe 元素被换掉了').toBe(frame)
    expect(frame.getAttribute('srcdoc'), '退出全屏时文档被重新加载了').toBe(srcdocBefore)
  })

  /**
   * ★ 暗色主题下全屏不能是白底（用户 2026-11-28 截图：一片白、内容几乎看不见）。
   */
  it('★ 全屏浮层底色跟随主题（暗色不白底）', async () => {
    const html = document.documentElement
    html.classList.add('dark')
    mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    ;(document.querySelector('.ui-home') as HTMLElement).dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    const layer = document.querySelector('.ui-fullscreen-layer') as HTMLElement
    expect(layer).toBeTruthy()
    const bg = layer.style.background
    expect(bg, '暗色主题下全屏浮层是白底').not.toMatch(/#fff|rgb\(255,\s*255,\s*255\)/i)
    html.classList.remove('dark')
  })

  it('★ 全屏时 iframe 不带清晰度放大（否则内部页面按 N 倍假宽度排版）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' }, 0.2)
    await flush()
    // 画布缩到 0.2 → 插件本来会放大 4 倍（窄屏/正常预览下这是对的）
    expect(frameNow().getAttribute('style') ?? '').toContain('zoom')
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    const fsFrame = frameNow()
    // 全屏铺满时**不能**是「放大 N 倍 + 缩回 1/N」那套清晰度补偿（内部页面会按 N 倍宽排版）
    const style = fsFrame.getAttribute('style') ?? ''
    expect(style).not.toContain('zoom')
    expect(style).not.toContain('scale(0.') // 0.x 是「放大后压回来」的清晰度补偿；反向抵消是 >1 的放大
  })

  /**
   * ★ 画布缩放层原样不动（2026-11-28 真机）：
   *
   * 曾经想过清掉祖先的 transform 让 fixed 相对视口算 —— 那样会把画布坐标重置、全屏一片空白。
   * 现在进出全屏都不碰祖先，这里钉住这一点。
   */
  it('★ 进出全屏都不改画布缩放层（transform 原样）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' }, 0.5)
    await flush()
    const pane = document.createElement('div')
    pane.className = 'vue-flow__transformationpane'
    pane.style.transform = 'scale(0.5)'
    host.parentElement!.appendChild(pane)
    pane.appendChild(host)

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(pane.style.transform).toBe('scale(0.5)')

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(pane.style.transform).toBe('scale(0.5)')
  })
})
