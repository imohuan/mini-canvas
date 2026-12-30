// @vitest-environment happy-dom
/**
 * 页面全屏（k）的**真机链路**：挂真实 UiContent，按元素事件 → 原地铺满 → 退出。
 *
 * 为什么必须挂真 DOM：
 *   · 上一版把 `view.queryNodeEl` 当函数拆下来传走，`this` 丢了，真机报
 *     `Cannot read properties of undefined (reading 'viewport')`；纯函数测试抓不到；
 *   · 全屏要真写样式、真改祖先（fixed + 逆矩阵 + 抬层），SSR 字符串看一眼不算验证。
 *
 * ★ 2026-12-04 起全屏改为**原地放大**：iframe 永远待在 `.ui-frame-host` 里，不搬 DOM。
 * 原因：搬 iframe 换父级会让文档重新加载（`moveBefore` 不可用时只能 appendChild，必然重载），
 * 用户看到的就是「全屏里是另一份文档、输入不互通」。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, nextTick, reactive, type App } from 'vue'
import { RENDER_CONTEXT_KEY, type CanvasRenderContext } from '@plume-canvas/canvas-render'
import { RegistryImpl } from '@plume-canvas/kernel'
import UiContent from '../UiContent.vue'
import {
  UI_FS_STYLE_ID,
  UI_TOGGLE_FULLSCREEN_EVENT,
  requestNodeFullscreenToggle,
} from '../nodeUiFullscreen'

let app: App | undefined

/** 这颗 iframe 永远在卡片里（全屏也不搬），所以直接找它 */
function frameNow(): HTMLIFrameElement {
  return document.querySelector('iframe.ui-frame') as HTMLIFrameElement
}

/** 是否处于全屏：判据是 iframe 自己转成了 fixed（不再看有没有浮层） */
function inFullscreen(): boolean {
  const f = frameNow()
  return !!f && f.style.position === 'fixed'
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

/** 把组件塞进一层模拟画布缩放的祖先里（真宿主就是这样） */
function wrapInPane(host: HTMLElement, zoom: number): HTMLElement {
  const pane = document.createElement('div')
  pane.className = 'vue-flow__transformationpane'
  pane.style.transform = 'scale(' + zoom + ')'
  host.parentElement!.appendChild(pane)
  pane.appendChild(host)
  return pane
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
    expect(Object.keys(frame.dataset).some((k) => k.startsWith('v'))).toBe(false)
    expect(frame.style.width).toBe('100%')
    expect(frame.style.height).toBe('100%')
    expect(frame.style.display).toBe('block')
    expect(frame.style.border).toMatch(/^0/)
  })

  it('★ 收到切换事件 → iframe 原地转成 fixed 铺满，父级不变', async () => {
    const host = mountUi({ uiHtml: '<div id="content">hi</div>' })
    await flush()
    const frame = frameNow()
    const parentBefore = frame.parentElement
    expect(inFullscreen()).toBe(false)

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()

    expect(inFullscreen(), '按 k 没铺满').toBe(true)
    // ★ 核心：没有搬 DOM，父级还是卡片里的那个宿主
    expect(frameNow()).toBe(frame)
    expect(frame.parentElement).toBe(parentBefore)
    expect(frame.parentElement?.className).toContain('ui-frame-host')
    // 全屏是页面内铺满，不是浏览器原生全屏
    expect(document.fullscreenElement ?? null).toBeNull()
  })

  /**
   * ★ 用户的核心诉求（2026-12-04）：全屏和卡片必须是**同一份文档**。
   * 这里同时钉「元素身份不变 + 父级不变 + srcdoc 不变」，任何一项变了都说明文档被重载。
   */
  it('★ 全屏前后仍是同一颗 iframe、同一份 srcdoc（输入不会丢）', async () => {
    const host = mountUi({ uiHtml: '<input id="i">' })
    await flush()
    const frame = frameNow()
    const srcdoc = frame.getAttribute('srcdoc')
    const parentBefore = frame.parentElement

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(frameNow(), '进全屏后 iframe 被换掉了').toBe(frame)
    expect(frame.getAttribute('srcdoc'), '进全屏时文档被重载了').toBe(srcdoc)
    expect(frame.parentElement).toBe(parentBefore)

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(frameNow(), '退出全屏后 iframe 被换掉了').toBe(frame)
    expect(frame.getAttribute('srcdoc'), '退出全屏时文档被重新加载了').toBe(srcdoc)
    expect(frame.parentElement).toBe(parentBefore)
  })

  it('★ 全屏时页面上只有一颗 iframe（不会出现"第二份文档"）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    expect(document.querySelectorAll('iframe.ui-frame')).toHaveLength(1)
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(document.querySelectorAll('iframe.ui-frame')).toHaveLength(1)
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(document.querySelectorAll('iframe.ui-frame')).toHaveLength(1)
  })

  /**
   * ★ 2026-12-04 真机排查：改 HTML 重建 iframe 时，旧元素曾经留在宿主里，
   * 变成「节点里叠着两颗文档」—— 用户输入落在底下那颗、全屏看到的是另一颗。
   * 这里直接改 data.uiHtml 复现重建路径，钉住「宿主里永远只有一颗」。
   */
  it('★ 改 HTML 重建后宿主里不留旧的 iframe', async () => {
    // 必须用响应式的 data：组件靠 props.data.uiHtml 变化触发重建
    const data = reactive({ uiHtml: '<div>first</div>' })
    const host = mountUi(data as unknown as Record<string, unknown>)
    await flush()
    const first = frameNow()
    // 模拟 Agent 重新写入 HTML：换一份文档 → 组件会重建 iframe
    data.uiHtml = '<div>second</div>'
    await flush()
    const all = document.querySelectorAll('iframe.ui-frame')
    expect(all).toHaveLength(1)
    expect(frameNow()).not.toBe(first)
    expect(host.querySelectorAll('iframe')).toHaveLength(1)
  })

  it('★ 再按一次 → 退出，iframe 回到卡片尺寸（内联样式清干净）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    const home = host.querySelector('.ui-home')!
    const frame = frameNow()

    home.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(inFullscreen()).toBe(true)

    home.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(inFullscreen()).toBe(false)
    expect(frameNow()).toBe(frame)
    expect(frame.style.position).toBe('')
    expect(frame.style.zIndex).toBe('')
    expect(frame.style.top).toBe('')
    expect(frame.style.left).toBe('')
    expect(frame.style.transform).toBe('')
    expect(frame.parentElement?.className).toContain('ui-frame-host')
  })

  it('Esc 退出全屏（不靠浏览器原生全屏的 Esc）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(inFullscreen()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flush()
    expect(inFullscreen()).toBe(false)
  })

  /**
   * ★ 2026-12-04 真机：焦点落在生成页面的输入控件里时，Esc 曾经被「输入框不吃快捷键」
   * 的判断吞掉，全屏退不出去。Esc 是明确的退出意图，必须一律放行；
   * k 仍然只在输入框外才透传（不抢用户打字）。
   */
  it('★ 焦点在输入框里时 Esc 仍然退出全屏', async () => {
    const host = mountUi({ uiHtml: '<input id="i">' })
    await flush()
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(inFullscreen()).toBe(true)
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flush()
    expect(inFullscreen()).toBe(false)
  })

  it('★ 退出按钮（右上角）也能退出，且是同一颗 iframe', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    const frame = frameNow()
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    const exit = document.querySelector<HTMLButtonElement>('.ui-fullscreen-exit')
    expect(exit, '全屏时没有退出按钮').toBeTruthy()
    exit!.click()
    // 不 await：退出必须在这一拍内完成，中间不画错位帧
    expect(frameNow()).toBe(frame)
    expect(inFullscreen()).toBe(false)
  })

  /**
   * ★ 2026-12-04 真机发现：全屏里再按一次 K 曾经退不出去。
   * 原因是「页面按键透传」那条路径只写了「不在全屏时才进」，漏了 toggle。
   * 这里直接打这条路径：焦点在生成页面里（宿主收不到键）时按 K 应能来回切。
   */
  it('★ 焦点在生成页面里时，K 能进也能退（toggle 而不是只进）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    const frame = frameNow()
    // 桥接令牌注入在 srcdoc 里：模拟沙箱页面发来的 host-key 必须带上它
    const token = /__canvasUiToken\s*=\s*"([^"]+)"/.exec(frame.getAttribute('srcdoc') ?? '')?.[1]
    expect(token, 'srcdoc 里没有桥接令牌').toBeTruthy()
    // 模拟沙箱页面发来的 host-key 消息
    const send = (key: string) => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { __canvasUi: 1, __canvasUiToken: token, type: 'host-key', key },
          source: frame.contentWindow,
          origin: 'null',
        }),
      )
    }
    send('k')
    await flush()
    expect(inFullscreen(), '在生成页面里按 K 没进全屏').toBe(true)
    send('k')
    await flush()
    expect(inFullscreen(), '在全屏里按 K 退不出去').toBe(false)
  })

  /**
   * ★ 2026-12-04：祖先的裁剪要临时放开，退出时原样还原（否则全屏被卡片裁掉）。
   */
  it('★ 全屏时注入一条 :has() 规则放开祖先裁剪，退出后整条删掉', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    const card = document.createElement('div')
    card.style.overflow = 'hidden'
    host.parentElement!.appendChild(card)
    card.appendChild(host)
    const stamp = card.getAttribute('style')

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    const style = document.getElementById(UI_FS_STYLE_ID)
    expect(style, '全屏时没有注入祖先规则').toBeTruthy()
    expect(style!.textContent).toContain(':has(iframe.ui-frame.is-page-fullscreen)')
    // ★ 祖先的内联样式没被改：裁剪由 CSS 规则统一覆盖（用户要的第 2 种做法）
    expect(card.getAttribute('style')).toBe(stamp)

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(document.getElementById(UI_FS_STYLE_ID)).toBeNull()
    expect(card.getAttribute('style')).toBe(stamp)
  })

  /**
   * ★ 画布缩放层原样不动（2026-11-28 真机口径）：
   * 动 transform 会把画布坐标重置、全屏一片空白。现在只读它来算逆矩阵。
   */
  it('★ 进出全屏都不改画布缩放层的 transform', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' }, 0.5)
    await flush()
    const pane = wrapInPane(host, 0.5)

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(pane.style.transform).toBe('scale(0.5)')

    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(pane.style.transform).toBe('scale(0.5)')
  })

  it('空节点（没有内容）不进入全屏', async () => {
    const host = mountUi({})
    await flush()
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    expect(inFullscreen()).toBe(false)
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
    const outer = document.createElement('div')
    outer.className = 'vue-flow__node'
    host.parentElement!.appendChild(outer)
    outer.appendChild(host)
    expect(outer.querySelector('.ui-home')).toBeTruthy()
    expect(inFullscreen()).toBe(false)

    expect(requestNodeFullscreenToggle(() => outer, 'n1')).toBe(true)
    await flush()
    expect(inFullscreen(), '按 k 没反应：事件没送到组件').toBe(true)
  })

  it('★ 全屏时 iframe 不带清晰度放大（否则内部页面按 N 倍假宽度排版）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' }, 0.2)
    await flush()
    // 画布缩到 0.2 → 插件本来会放大 4 倍（窄屏/正常预览下这是对的）
    expect(frameNow().getAttribute('style') ?? '').toContain('zoom')
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    const style = frameNow().getAttribute('style') ?? ''
    // 全屏铺满时**不能**是「放大 N 倍 + 缩回 1/N」那套清晰度补偿
    expect(style).not.toContain('zoom')
    expect(style).not.toContain('scale(0.')
  })

  /**
   * ★ 2026-12-04：ensureFrame / 清晰度 watch 都是后续帧才跑，曾经把刚铺满的 iframe
   * 又改回卡片尺寸 —— 表现为「按 k 闪一下又回卡片」。这里连跑几轮 patch 钉住不回落。
   */
  it('★ 全屏后的样式不会被后续 patch 改回卡片（不会闪一下又缩回）', async () => {
    const host = mountUi({ uiHtml: '<div>hi</div>' })
    await flush()
    host.querySelector('.ui-home')!.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT))
    await flush()
    await flush()
    await flush()
    const frame = frameNow()
    expect(frame.style.position).toBe('fixed')
    expect(frame.style.zIndex).not.toBe('')
    expect(frame.style.width).toBe(window.innerWidth + 'px')
  })
})
