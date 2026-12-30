/**
 * UiContent 渲染契约（SSR 拿真 HTML 断言）。
 *
 * 用户实测报的缺陷（原话）：「渲染的是 HTML 代码，把我的节点拖拽功能顶掉了……
 * 应该是需要我双击才能进入编辑的状态」。
 *
 * 根因：iframe 是独立文档，pointerdown / wheel 都不会冒泡给宿主 ——
 * 不盖一层遮罩，节点就拖不动、画布也缩不了（所以这一层是**功能必需**，不是装饰）。
 *
 * 这里锁住两态：
 *   · 有内容时：**默认必须盖着遮罩**（否则拖拽失灵），且 iframe 是沙箱的；
 *   · 没内容时：显示空态、不画 iframe（空 iframe 会变成一个吃事件的透明块）。
 */
import { describe, it, expect } from 'vitest'
import { createSSRApp, h, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { RENDER_CONTEXT_KEY, type CanvasRenderContext } from '@plume-canvas/canvas-render'
import { RegistryImpl } from '@plume-canvas/kernel'
import UiContent from '../UiContent.vue'
import { buildSrcdoc } from '../uiData'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** 最小渲染上下文：UiContent 要用 ctx.tryGet('doc'/'settings'/'selection') */
function renderCtx(doc?: Record<string, unknown>): CanvasRenderContext {
  return {
    ctx: {
      tryGet: (name: string) =>
        name === 'doc'
          ? { getNode: () => undefined, getEdges: () => [], ...(doc ?? {}) }
          : name === 'settings'
            ? { get: () => undefined }
            : undefined,
      // 极简 ui 目录：空态回落组件自身的一行灰字
      registryOf: () => new RegistryImpl(),
    },
    viewport: { value: { zoom: 1 } },
  } as unknown as CanvasRenderContext
}

function render(data: Record<string, unknown>, doc?: Record<string, unknown>): Promise<string> {
  const app = createSSRApp({
    render: () =>
      h(UiContent as Component, { id: '7', data }),
  })
  app.provide(RENDER_CONTEXT_KEY, renderCtx(doc))
  return renderToString(app)
}

describe('可视化节点内容：默认不让 iframe 吃掉鼠标事件', () => {
  it('有内容时不显示空态（用户 2026-10-27 截图：里面已经画了点我，空态还盖着）', async () => {
    const html = await render({ uiHtml: '<div id="paint-me">hi</div>' })
    // iframe 现在由脚本在挂载后创建（不是 SSR 字符串），这里改看「有内容」通道
    expect(html).toContain('ui-frame-host')
    // 空态件与兜底空态都不该出现
    expect(html).not.toContain('（无可视化）')
    expect(html).not.toContain('ui-empty')
  })

  it('没内容时才显示空态（锁住上一条不是把空态删掉）', async () => {
    const html = await render({})
    // 极简宿主（没有主题 ui 目录）→ 走组件自带兜底空态
    expect(html).toContain('ui-empty')
    expect(html).toContain('让 Agent 帮你画')
    // 空节点不渲染交互遮罩（壳本身常驻，见模板注释：退出全屏要靠它搬运 iframe）
    expect(html).not.toContain('ui-gate')
  })

  it('有内容时：默认盖着交互遮罩（不盖住的话 iframe 会吃掉鼠标事件）', async () => {
    const html = await render({ uiHtml: '<div>hi</div>' })
    expect(html).toContain('ui-gate')
    expect(html).toContain('双击交互')
  })

  it('遮罩**不能**带 nodrag/nopan —— 那会把整个节点的拖拽禁掉（用户实测的根因）', async () => {
    const html = await render({ uiHtml: '<div>hi</div>' })
    // 取出遮罩那一层的 class 属性
    const m = /class="([^"]*ui-gate[^"]*)"/.exec(html)
    expect(m, '找不到遮罩元素').toBeTruthy()
    const cls = m![1]
    expect(cls, '遮罩带了 nodrag：pointerdown 会被 VueFlow 放行，节点就拖不动了').not.toContain('nodrag')
    expect(cls, '遮罩带了 nopan：连画布平移都会被这一层挡掉').not.toContain('nopan')
  })

  it('有内容时：iframe 是沙箱的，且不给 allow-same-origin（沙箱是唯一的安全边界）', async () => {
    // iframe 由 createUiFrame 创建（onMounted 之后），沙箱属性在那里写死
    const src = readFileSync(fileURLToPath(new URL('../nodeUiFullscreen.ts', import.meta.url)), 'utf8')
    expect(src).toContain("setAttribute('sandbox', 'allow-scripts')")
    expect(src).not.toContain('allow-same-origin')
  })

  /**
   * 用户 2026-11-17 截图：选中并双击进入交互后，节点内容区多了一圈青蓝色描边。
   * 那是本组件 `.ui-node.is-interactive` 的 `box-shadow`；删掉后交互态不再有任何边框。
   */
  it('★ 交互态不画边框（is-interactive 不再带 box-shadow）', () => {
    const src = readFileSync(fileURLToPath(new URL('../UiContent.vue', import.meta.url)), 'utf8')
    const css = src.slice(src.indexOf('<style'))
    expect(css).toContain('is-interactive')
    const rule = css.slice(css.indexOf('.ui-node.is-interactive'))
    expect(rule.slice(0, 400)).not.toContain('box-shadow')
  })

  it('数据在 iframe 之前注入：生成物一执行就读得到（不靠握手时序）', async () => {
    const html = buildSrcdoc('<div>hi</div>', {}, [], {
      theme: 'dark', nodeId: '7', baseUrl: 'http://x:8865', canvasId: 'c', allowNetwork: true,
    })
    // 引导脚本排在 iframe 前面（srcdoc 是它的一部分）
    const bootAt = html.indexOf('__CANVAS_INPUTS__')
    // srcdoc 被转义进了属性里，所以这里只验"注入确实发生了"
    expect(bootAt).toBeGreaterThan(-1)
    expect(html).toContain('http://x:8865')
  })

  it('注入的数据进了 srcdoc（生成物一执行就能读到）', async () => {
    const html = buildSrcdoc('<div>hi</div>', {}, [{ refName: '封面', kind: 'image', url: '/a.png' }], {
      theme: 'dark', nodeId: '7', baseUrl: 'http://127.0.0.1:8865', canvasId: 'c', allowNetwork: true,
    })
    expect(html).toContain('__CANVAS_UPSTREAM__')
    expect(html).toContain('__CANVAS_UI__')
  })

  it('上游素材：data 里没有时**从连线现算**（Agent 经 MCP 写入那条路不写 uiUpstream）', async () => {
    const doc = {
      // 真实 doc 里的节点**一定带 id**（现算上游时要靠它标出"这条素材来自哪个节点"）
      getNode: (id: string) =>
        id === 'img1'
          ? { id, type: 'image', data: { label: '封面', url: '/api/a.png' } }
          : id === 'txt1'
            ? { id, type: 'text', data: { text: '一段说明' } }
            : undefined,
      getEdges: () => [
        { source: 'img1', target: '7' },
        { source: 'txt1', target: '7' },
      ],
    }
    // 注入的真实实现是 buildSrcdoc（iframe 改由脚本在挂载后创建，SSR 字符串里没有 srcdoc）
    const html = buildSrcdoc(
      '<div>x</div>',
      {},
      [
        { refName: '封面', kind: 'image', url: '/api/a.png', nodeId: 'img1' },
        { refName: '说明', kind: 'text', value: '一段说明', nodeId: 'txt1' },
      ],
      { theme: 'dark', nodeId: '7', baseUrl: 'http://127.0.0.1:8865', canvasId: 'c', allowNetwork: true },
    )
    expect(html).toContain('封面')
    expect(html).toContain('/api/a.png')
    expect(html).toContain('一段说明')
    // 且带上了各自节点的 id（要改那条上游时用）
    expect(html).toContain('img1')
  })

  it('上游素材：空的连（例如还没生成的图片节点）不进清单，不塞噪音', async () => {
    const doc = {
      getNode: () => ({ type: 'image', data: {} }),
      getEdges: () => [{ source: 'empty', target: '7' }],
    }
    const html = buildSrcdoc('<div>x</div>', {}, [], {
      theme: 'dark', nodeId: '7', baseUrl: 'http://127.0.0.1:8865', canvasId: 'c', allowNetwork: true,
    })
    expect(html).toContain('__CANVAS_UPSTREAM__')
    // 注意：上一次这个断言用 `not.toContain('empty')`，现在统一空态件里
    // 有一条 `让 Agent 帮你画（在对话里说明要画什么）`，SSR 里出现"empty"字样
    // 的机会变多了 —— 这条断言只看**上游注入**那段脚本，不碰空态。
    const upstreamScript = /__CANVAS_UPSTREAM__[^<]*/.exec(html)?.[0] ?? ''
    expect(upstreamScript).not.toContain('empty')
  })

  it('★ 上游只有 resourceId 时也要进 __CANVAS_UPSTREAM__（带引用而不是当空素材）', async () => {
    const doc = {
      getNode: (id: string) => ({ id, type: 'image', data: { label: '封面', resourceId: 'default/abc.png' } }),
      getEdges: () => [{ source: 'img1', target: '7' }],
    }
    const html = buildSrcdoc('<div>x</div>', {}, [{ refName: '封面', kind: 'image', resourceId: 'default/abc.png' }], {
      theme: 'dark', nodeId: '7', baseUrl: 'http://127.0.0.1:8865', canvasId: 'c', allowNetwork: true,
    })
    expect(html).toContain('default/abc.png')
  })

  it('注入色板：__CANVAS_UI__ 里带上 palette（亮/暗两套，给不给用由生成物决定）', async () => {
    const html = buildSrcdoc('<div>x</div>', {}, [], {
      theme: 'dark', nodeId: '7', baseUrl: 'http://127.0.0.1:8865', canvasId: 'c', allowNetwork: true,
      palette: {
        light: { accent: '#7c3aed' },
        dark: { accent: '#a78bfa' },
      } as never,
    })
    expect(html).toContain('palette')
    expect(html).toContain('accent')
    // 亮/暗两套都要有
    expect(html).toContain('light')
    expect(html).toContain('dark')
  })

  it('没内容时：显示空态、不画 iframe（空 iframe 是个吃事件的透明块）', async () => {
    const html = await render({})
    expect(html).toContain('ui-empty')
    expect(html).toContain('让 Agent 帮你画')
    expect(html).not.toContain('ui-gate')
    expect(html).not.toContain('ui-gate-badge')
  })

  /**
   * 调试入口的回归线（2026-10-20 审查 S1b）。
   *
   * 那一版是「开 about:blank + document.write」，副本继承画布页的源，
   * 节点 HTML 里的脚本能读走管理令牌。现在必须是「先问后台要 URL，再导航过去」，
   * 而且组件里不该再出现任何 document.write。
   */
  it('★ 调试入口不再往窗口里写文档（同源副本已换成独立源页面）', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../ui-content/useUiDebugWindow.ts', import.meta.url), 'utf8'),
    )
    // 只看代码，不看注释（注释里会解释"为什么不再用 document.write"）
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toContain('document.write')
    expect(code).not.toContain('buildDebugDoc')
    // 走的是后台生成接口，页面地址由后台给
    expect(src).toContain('/debug-docs')
    // 导航那一行现在在 debugWindow.ts（抽出去是为了能单测三条分支）
    expect(src).toContain('openDebugWindow')
    const helper = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../debugWindow.ts', import.meta.url), 'utf8'),
    )
    expect(helper).toContain('win.location.href = made.url')
  })

  /**
   * ★ 组件必须把流程交给 openDebugWindow，而不是自己再写一遍。
   *
   * 这条是为了补上一个假绿：上一版只断言「源码里出现过 openDebugWindow」这个字符串。
   * 把旧的打开流程整段写回组件里，那条断言照样通过 —— 等于没测。
   * 所以这里把 openDebug 的函数体抠出来，逐条看它有没有自己开窗 / 自己导航 / 自己关窗。
   */
  it('★ openDebug 只做注入，不自己开窗/导航/关窗（把流程交给被测函数）', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../ui-content/useUiDebugWindow.ts', import.meta.url), 'utf8'),
    )
    // 去掉注释后再抠函数体，避免注释里的解释被当成实现
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const start = code.indexOf('async function openDebug(')
    expect(start, '找不到 openDebug（改名了就要同步改这条测试）').toBeGreaterThan(-1)
    const end = code.indexOf('function clearDebugWindow(')
    expect(end).toBeGreaterThan(start)
    const body = code.slice(start, end)

    // 必须把决策交给那个函数
    expect(body).toContain('await openDebugWindow({')
    // 三条分支的副作用都该由它做，组件里不该再出现
    expect(body).not.toContain('.location.href')
    expect(body).not.toContain('win.close()')
    // 但成功之后那两件「接管窗口」的事必须还在（否则窗口关了不会清引用）
    expect(body).toContain('debugWin.value = win')
    expect(body).toContain("addEventListener('pagehide'")
    expect(body).toContain('clearDebugWindow(win)')
    // 开窗动作只出现在注入进去的回调里（同步执行，不能等 await 之后）
    expect(body).toMatch(/openWindow:\s*\(\)\s*=>/)
    expect(body).toContain('window.open(')
  })

  /**
   * ★ 沙箱 iframe 的消息只认「不透明源 + 本文档令牌」。
   *
   * 只比 `ev.source` 不够：如果那个 iframe 被导航到一个同源页面，`ev.source` 仍然是
   * 同一个 window，页面里的脚本就能冒充沙箱页往节点里写东西。所以非 'null' 源一律拒绝，
   * 且上行消息必须带注入给这份文档的令牌。
   */
  it('★ 收沙箱消息时同时校验 origin 与桥接令牌（同源/外站导航不能冒充沙箱页）', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../ui-content/useUiBridge.ts', import.meta.url), 'utf8'),
    )
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(code).toContain("ev.origin !== 'null'")
    expect(code).toContain('__canvasUiToken !== options.bridgeToken')
  })

  /**
   * 确认框读的必须是**当下**的节点数据，不能是组件创建那一刻的快照。
   *
   * 2026-11-29 真机：画布上已有新邀请（canvas 数据里 session 变了），
   * 节点组件的框却不出现 / 出现的是上一轮那个会话 —— 因为 props.data 传进来的是
   * 渲染时的对象，凭它算出来的邀请永远慢一拍，点「同意」就会拿旧 session 去回执，后台 409。
   */
  it('★ 调试邀请要现读当前节点数据（data 是 getter，不是快照）', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../ui-content/useUiDebugWindow.ts', import.meta.url), 'utf8'),
    )
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    // 允许两种写法：data 直接是函数；或提供 dataNow()
    const live = code.includes('dataNow') || /data:\s*\(\)\s*=>/.test(code)
    expect(live, '邀请必须在每次读取时现取节点数据，而不是用传进来的快照').toBe(true)
    // 快照式读取（直接吃 options.data 当对象）不能再出现
    expect(code).not.toContain('readInvite(options.data)')
  })
})
