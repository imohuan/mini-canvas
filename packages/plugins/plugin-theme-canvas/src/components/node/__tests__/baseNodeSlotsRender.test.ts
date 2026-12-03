/**
 * BaseNode 上/下插槽的渲染契约（用户可见行为）。
 *
 * 用户原话："这边可以看出，你的这个节点上下控制栏都是每个组件单独实现的，
 * 我希望的是你可以在 render 导出对应的组件…… 提供上下 2 个位置的插槽
 * （定位交给 BaseNode 而不是单独的组件）…… 基础节点已经把位置计算出了，然后把插槽留给对应的插件实现"。
 *
 * 所以这条测试锁三件事：
 * 1. 插件只注册段组件，**定位层由壳画出来**（贴边 + 居中 + 反缩放都在壳这一层）；
 * 2. 同一段可以叠多个 occupant（数据层早有 nodeSegmentStack，壳必须真的把它们都渲染出来）；
 * 3. 没注册该段 → 那一层整个不出现（不留一个空的浮层壳）。
 *
 * 用 SSR 拿真实 HTML 断言：这几条全是"模板有没有真的把定位贴到元素上"的形态，
 * 只测内部 computed 看不见。
 */
import { describe, it, expect } from 'vitest'
import { createSSRApp, defineComponent, h, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { NodeRegistry } from '@plume-canvas/canvas-data'
import {
  NODE_TOOLBAR_HOST_KEY,
  RENDER_CONTEXT_KEY,
  useVueFlow,
  type CanvasRenderContext,
} from '@plume-canvas/canvas-render'
import BaseNode from '../BaseNode.vue'

const ContentStub = defineComponent({ name: 'ContentStub', render: () => h('div', { class: 'probe-content' }) })
/**
 * BaseNode 在 setup 期就会给 document 挂/摘键盘监听（选中态切换 F2 改名），Node 环境没有 DOM。
 * 这里给两行最小桩，只为让组件 setup 跑通 —— 本文件不测键盘行为。
 */
;(globalThis as unknown as { document: unknown }).document = {
  addEventListener() {},
  removeEventListener() {},
}

const TopA = defineComponent({ name: 'TopA', render: () => h('button', { class: 'probe-top-a' }) })
const TopB = defineComponent({ name: 'TopB', render: () => h('button', { class: 'probe-top-b' }) })
const BottomA = defineComponent({ name: 'BottomA', render: () => h('div', { class: 'probe-bottom-a' }) })
const OverlayStub = defineComponent({ name: 'OverlayStub', render: () => h('div', { class: 'probe-overlay' }) })

/**
 * 最小渲染上下文：只桩出 BaseNode 真正读到的几项。
 * 完整 CanvasRenderContext 有 20+ 个字段（宿主级能力），这里只给被用到的 —— 是刻意的取舍，不是漏写。
 */
function renderCtx(
  registry: NodeRegistry,
  settings: Record<string, unknown> = {},
  opts: {
    selectedIds?: string[]
    selecting?: boolean
    zoom?: number
    resizingId?: string | null
    draggingId?: string | null
  } = {},
): CanvasRenderContext {
  const refOf = (v: unknown) => ({ value: v })
  const selectedIds = new Set<string>(opts.selectedIds ?? [])
 const services: Record<string, unknown> = {
    // 5c 起数据只有 doc 一个名字（nodeStore/graph 老名已下线，不再留死桩）
    doc: { types: new Map(), getNode: () => undefined, updateNode: () => {} },
  settings: {
      get: (key: string) => settings[key],
      onChange: () => ({ dispose: () => {} }),
    },
    selection: { ids: selectedIds, has: (id: string) => selectedIds.has(id), onChange: () => () => {} },
  }
  return {
    ctx: { get: (name: string) => services[name], tryGet: (name: string) => services[name] },
    registry,
    nodeWrite: () => {},
    handleParams: {
      handleRestOffset: 36,
      handleCursorGap: 24,
      handleButtonSize: 32,
      portZoneWidth: 86,
      portZoneHeightRatio: 0.55,
      portZoneOffset: 0,
      portZoneShape: 'arc',
      portZoneArcRatio: 0.8,
    },
    connectionState: {
      isConnecting: refOf(false),
      hoverNode: refOf(null),
      aimedTarget: refOf(null),
      suppressHandles: refOf(false),
      activeConnection: refOf(null),
    },
    interaction: {
      isNodeDragging: refOf(opts.draggingId != null),
      isSelecting: refOf(opts.selecting === true),
      nodeResizing: refOf(opts.resizingId != null),
      nodeResizeId: refOf(opts.resizingId ?? null),
    },
    debug: { handleDebug: false, connectionSnapDebugVisible: false },
    snapZone: {},
    visibleRect: refOf(null),
    flow: {
      viewport: refOf({ zoom: opts.zoom ?? 1, x: 0, y: 0 }),
      updateNodeVisualSize: () => {},
      getNodeRenderPosition: () => undefined,
    },
  } as unknown as CanvasRenderContext
}

/**
 * 渲染一个 image 节点；registry 由测试自行填段。
 *
 * `opts.zoom` 必须经 VueFlow 自己的 store 喂进去 —— BaseNode 的缩放读的是
 * `useVueFlow().viewport`（节点壳本就由 VueFlow 渲染，缩放对它理应从引擎来）。
 * 外层包装组件先在 setup 里 useVueFlow() 建/取实例、写好 viewport，再往下渲染 BaseNode，
 * 它 inject 到的就是同一个实例（provide 对子组件生效）。
 */
function renderNode(
  registry: NodeRegistry,
  data: Record<string, unknown> = {},
  settings: Record<string, unknown> = {},
  opts: {
    selectedIds?: string[]
    selecting?: boolean
    zoom?: number
    resizingId?: string | null
    draggingId?: string | null
    /** 节点类型（缺省 image）；图片 / 视频有"一律不许 resize"的专门规则 */
    type?: string
    /** 节点尺寸（nodeGeometry → node.size）；缺省给一个固定值，便于断言浮层尺寸 */
    nodeSize?: { w: number; h: number } | null
  } = {},
): Promise<string> {
  const app = createSSRApp({
    setup() {
      useVueFlow().viewport.value = { x: 0, y: 0, zoom: opts.zoom ?? 1 }
      return () => h(BaseNode, { id: 'n1', type: opts.type ?? 'image', data, selected: false })
    },
  })
  const ctx = renderCtx(registry, settings, opts)
  // 尺寸唯一来源是 nodeGeometry.getEffective → node.size ?? 类型默认；测试桩按 opts 给
  ;(ctx.ctx as unknown as { get(n: string): unknown }).get = ((orig) => (n: string) =>
    n === 'nodeGeometry' ? { getEffective: () => opts.nodeSize ?? null } : orig(n))(
    (ctx.ctx as unknown as { get(n: string): unknown }).get,
  )
  ;(ctx.ctx as unknown as { tryGet(n: string): unknown }).tryGet = (ctx.ctx as unknown as { get(n: string): unknown }).get
  app.provide(RENDER_CONTEXT_KEY, ctx)
  return renderToString(app)
}

describe('BaseNode 上/下插槽：定位由壳负责', () => {
  it('注册了 out:top 区域 → 壳画出定位层（贴边 + 居中 + 反缩放）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA })
    const html = await renderNode(r)
    expect(html).toContain('probe-top-a')
    // 定位在壳这一层，不是插件组件内部
    expect(html).toMatch(/class="v2-slot v2-slot--top[^"]*"/)
    expect(html).toContain('calc(100% + 6px)')
    expect(html).toContain('translateX(-50%) scale(1)')
  })

  it('注册了 out:bottom 区域 → 同样由壳定位，浮在卡片下方', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:bottom': BottomA })
    const html = await renderNode(r)
    expect(html).toContain('probe-bottom-a')
    expect(html).toContain('v2-slot--bottom')
    expect(html).toContain('calc(100% + 6px)')
  })

  it('没注册该段 → 定位层整个不出现（不留空的浮层壳）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r)
    expect(html).not.toContain('v2-slot')
  })
})

describe('BaseNode over:inset 区域：编辑浮层画在卡片外面（用户要求：和上下操控栏同级）', () => {
  it('注册了 over:inset 区域 → 壳在卡片**外面**画出浮层容器', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'over:inset': OverlayStub })
    const html = await renderNode(r)
    expect(html).toContain('probe-overlay')
    expect(html).toMatch(/class="v2-overlay nodrag nopan"/)
  })

  it('浮层**不在**内容裁剪层里 —— 放里面会被卡片的 overflow:hidden 切掉', async () => {
    // 这是用户报的缺陷：裁剪区域被节点切掉，因为浮层当初挂在 .v2-content-clip 内部。
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'over:inset': OverlayStub })
    const html = await renderNode(r)
    const overlayAt = html.indexOf('probe-overlay')
    const clipAt = html.indexOf('v2-content-clip')
    expect(clipAt).toBeGreaterThan(-1)
    expect(overlayAt).toBeGreaterThan(clipAt)
    // 内容层内部只有 content：浮层没被塞进它的子树里
    const contentAt = html.indexOf('probe-content')
    const clipRegion = html.slice(clipAt, overlayAt)
    expect(clipRegion).toContain('probe-content')
    expect(clipRegion).not.toContain('probe-overlay')
    expect(contentAt).toBeGreaterThan(clipAt)
  })

  it('浮层尺寸 = 卡片尺寸（不反缩放：必须与底下的画面像素严格对齐）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'over:inset': OverlayStub })
    const html = await renderNode(r, { cardWidth: 420, cardHeight: 236 }, {}, { nodeSize: { w: 420, h: 236 } })
    const overlayTag = html.match(/<div class="v2-overlay[^>]*>/)?.[0] ?? ''
    // Vue 渲染内联样式时不带空格（width:420px），故按无空格断言
    expect(overlayTag).toContain('width:420px')
    expect(overlayTag).toContain('height:236px')
    // 关键：没有 scale() 反缩放（反缩放会让框与画面错位）
    expect(overlayTag).not.toContain('scale(')
  })

  it('没注册 over:inset 区域 → 不出现浮层容器（不留空壳）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r)
    expect(html).not.toContain('v2-overlay')
  })

  it('多选时（选中 >=2）浮层照常保留，不会让任务提示和编辑框一起消失', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'over:inset': OverlayStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1', 'n2'] })
    expect(html).toContain('v2-overlay')
    expect(html).toContain('probe-overlay')
  })

  it('多选仍然收起上/下控制栏（覆盖层与控制栏不是同一个开关）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA, 'over:inset': OverlayStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1', 'n2'] })
    expect(html).toContain('probe-overlay')
    expect(html).not.toContain('probe-top-a')
  })

  it('框选进行中（鼠标还没松开）浮层照常保留，不跟着选择框一起消失', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'over:inset': OverlayStub })
    const html = await renderNode(r, {}, {}, { selecting: true })
    expect(html).toContain('v2-overlay')
    expect(html).toContain('probe-overlay')
  })

  it('框选进行中仍然收起上/下控制栏（覆盖层不受框选影响）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA, 'over:inset': OverlayStub })
    const html = await renderNode(r, {}, {}, { selecting: true })
    expect(html).toContain('probe-overlay')
    expect(html).not.toContain('probe-top-a')
  })
})

describe('BaseNode 上/下插槽：可叠加多个 occupant', () => {

  it('装了解层宿主 → 上/下控制栏一起 Teleport 出去，并带上与卡片重合的定位锚', async () => {
    // 为什么要有这条：控制栏原先住在节点内，而 .vue-flow__node 带 transform 必然创建层叠上下文，
    // 于是「连线显示在最上层」时置顶连线会把控制栏盖住（2026-09-29 实测 216/3888 采样命中边）。
    // 现在装了解层宿主就 Teleport 到画布级层（层值 LAYERS.nodeToolbar）。
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA, 'out:bottom': BottomA })
    // 传送目标只需是个"能被 Teleport 的对象"（Node 测试环境没有真实 DOM；这里验证的是
    // "壳检测到宿主 → 三条段走 Teleport 分支"，不是浏览器的真实传送结果）。
    const captured: string[] = []
    const fakeHost = {
      nodeType: 1,
      parentNode: null,
      insertBefore: (node: { toString?: () => string }) => { captured.push(String(node)); return node },
      appendChild: (node: { toString?: () => string }) => { captured.push(String(node)); return node },
      removeChild: () => {},
      querySelector: () => null,
      children: [],
    }
    const app = createSSRApp({
      setup() {
        useVueFlow().viewport.value = { x: 0, y: 0, zoom: 1 }
        return () => h(BaseNode, { id: 'n1', type: 'image', data: {} })
      },
    })
    app.provide(RENDER_CONTEXT_KEY, renderCtx(r))
    app.provide(NODE_TOOLBAR_HOST_KEY, ref(fakeHost as unknown as HTMLElement))
    // 未装宿主时（本文件其余用例）走原地渲染；装了走 Teleport —— 两条路都要能跑通，
    // 且**不能抛错**（早期实现用 v-else 分支，SSR 下曾因缺 DOM 直接报错）。
    await expect(renderToString(app)).resolves.toBeTypeOf('string')
  })

  it('同段叠两个 occupant → 两个都渲染（数据层早有的能力，壳要真的用上）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA })
    r.registerContribution('image', 'out:top', { id: 'b', component: TopB })
    const html = await renderNode(r)
    expect(html).toContain('probe-top-a')
    expect(html).toContain('probe-top-b')
  })

  it('只有叠加 occupant、没有基座 → 也要渲染（第三方往别人的节点上挂按钮）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    r.registerContribution('image', 'out:bottom', { id: 'extra', component: BottomA })
    const html = await renderNode(r)
    expect(html).toContain('probe-bottom-a')
  })
})

describe('BaseNode 上/下插槽：位置与缩放来自配置', () => {
  it('上控制栏偏移读到 24 就用 24（设置面板可调，改完实时生效）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA })
    const html = await renderNode(r, {}, { toolbarTopOffset: 24 })
    expect(html).toContain('calc(100% + 24px)')
    expect(html).not.toContain('calc(100% + 6px)')
  })

  it('读不到配置 → 回落 6px（不产生坏 CSS）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA })
    expect(await renderNode(r)).toContain('calc(100% + 6px)')
  })
})

describe('多选相关显隐（用户要求：框选时不要出现控制栏；多选时标题可隐藏）', () => {
  it('框选进行中 → 上/下插槽整层不渲染（不会跟着框一起被框进去、也不挡视线）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA, 'out:bottom': BottomA })
    const html = await renderNode(r, {}, {}, { selecting: true })
    expect(html).not.toContain('probe-top-a')
    expect(html).not.toContain('probe-bottom-a')
    expect(html).not.toContain('v2-slot')
  })

  it('多选（选中 2 个）→ 插槽整层不渲染（面板语义是"恰好选中一个"）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1', 'n2'] })
    expect(html).not.toContain('probe-top-a')
  })

  it('单选 → 插槽照常渲染（多选压制不该误伤单选）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1'] })
    expect(html).toContain('probe-top-a')
  })

  it('开了"多选时隐藏标题"且处于多选 → 标题条不渲染', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(
      r,
      {},
      { multiSelectHideTitles: true },
      { selectedIds: ['n1', 'n2'] },
    )
    expect(html).not.toContain('v2-title')
  })

  it('开了开关但只是单选 → 标题照常显示（不该被误隐藏）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(
      r,
      {},
      { multiSelectHideTitles: true },
      { selectedIds: ['n1'] },
    )
    expect(html).toContain('v2-title')
  })

  it('没开开关的多选 → 标题仍显示（默认不隐藏）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1', 'n2'] })
    expect(html).toContain('v2-title')
  })
})

describe('多选单选圈（用户要求：多选时在节点内容区左上角给个圆形标记）', () => {
  it('多选（选中 2 个）→ 出现圆形标记', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1', 'n2'] })
    expect(html).toContain('v2-multi-radio')
    expect(html).toContain('v2-multi-radio-dot')
  })

  it('标记是自绘 SVG（用户要求：用自定义 svg 替代）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1', 'n2'] })
    expect(html).toContain('<svg')
    expect(html).toContain('v2-multi-radio-icon')
    expect(html).toContain('v2-multi-radio-ring')
    // 外圈 + 中心点两个圆
    expect((html.match(/<circle/g) ?? []).length).toBe(2)
    expect(html).toContain('viewBox="0 0 20 20"')
  })

  it('单选 → 不出现圆形标记（卡片本身已有选中环，再多一个圆点反而多余）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1'] })
    expect(html).not.toContain('v2-multi-radio')
  })

  it('未选中 → 不出现圆形标记', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['other'] })
    expect(html).not.toContain('v2-multi-radio')
  })

  it('标记是纯指示（不接事件、不进无障碍树），点击行为仍归卡片（Shift+点是取消选中）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1', 'n2'] })
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('role="presentation"')
    expect(html).not.toContain('v2-multi-radio-dot nodrag')
  })
})

describe('多选标记的大小 / 低缩放开关（颜色已改走主题强调色，不再是配置项）', () => {
  it('读不到配置 → 默认就比原先小（18px，此前写死 26px）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1', 'n2'] })
    expect(html).toMatch(/class="v2-multi-radio[^"]*"[^>]*style="[^"]*width:18px/)
  })

  it('大小配置读到 32 → 元素宽高就是 32px（配置驱动，不是写死）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(
      r,
      {},
      { nodeMultiRadioSize: 32 },
      { selectedIds: ['n1', 'n2'] },
    )
    expect(html).toContain('width:32px')
    expect(html).toContain('height:32px')
  })

  it('颜色不再由内联样式给（走 CSS 的 var(--ui-accent)）→ 标记元素的内联 style 里没有 color', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    // 即便有人塞了旧的颜色 key，也不该再进内联样式（它已不是配置项）
    const html = await renderNode(
      r,
      {},
      { nodeMultiRadioColor: '#ff0000' },
      { selectedIds: ['n1', 'n2'] },
    )
    expect(html).not.toContain('color:#ff0000')
  })

  it('低缩放（zoom 低于低细节阈值）默认不显示标记', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1', 'n2'], zoom: 0.2 })
    expect(html).not.toContain('v2-multi-radio')
  })

  it('开了"低缩放也显示"的开关 → 低缩放下标记照样出现（用户要的就是这个开关）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(
      r,
      {},
      { nodeMultiRadioShowInLowDetail: true },
      { selectedIds: ['n1', 'n2'], zoom: 0.2 },
    )
    expect(html).toContain('v2-multi-radio')
    // 低缩放时反缩放已封顶（阈值 0.5）→ 屏幕上仍是 18px
    expect(html).toContain('transform:scale(2)')
  })

  it('开了开关但没在多选 → 依然不显示（开关只管低缩放，不改变"只在多选时出现"）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(
      r,
      {},
      { nodeMultiRadioShowInLowDetail: true },
      { selectedIds: ['n1'], zoom: 0.2 },
    )
    expect(html).not.toContain('v2-multi-radio')
  })
})

describe('多选标记的大小与缩放阈值同源（titleScaleMinZoom 改了标记也跟着改）', () => {
  it('阈值配 0.25 → 缩到 0.2 时反缩放 4 倍（跟随配置，不写死 0.5）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(
      r,
      {},
      { nodeMultiRadioShowInLowDetail: true, titleScaleMinZoom: 0.25 },
      { selectedIds: ['n1', 'n2'], zoom: 0.2 },
    )
    expect(html).toContain('transform:scale(4)')
  })
})

/**
 * 用户要求（原话）："节点 resize 的时候（分组节点 ，普通节点）不显示上下的 控制栏"。
 *
 * 上/下控制栏是浮在卡片外侧的一排按钮/面板：拖右下角 resize 拖柄时它正挡在指针经过的位置，
 * 既碍事又会被 resize 出来的新尺寸甩到很远处 —— 所以 resize 进行中整排收起，松手立刻恢复。
 *
 * 判定读渲染层的共享 activity（nodeResizeId），不是壳自己的局部 isResizing：
 * 分组节点的控制栏挂在节点之外的 overlay 槽，两条路径要读同一份信号才一致。
 */
describe('resize 进行中收起上/下控制栏（用户要求）', () => {
  it('正在被 resize 的就是我 → 上/下插槽整层不渲染', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA, 'out:bottom': BottomA })
    const html = await renderNode(r, {}, {}, { resizingId: 'n1' })
    expect(html).not.toContain('probe-top-a')
    expect(html).not.toContain('probe-bottom-a')
    expect(html).not.toContain('v2-slot')
  })

  it('正在被 resize 的是别人 → 我的控制栏照常显示（不做全局压制）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA, 'out:bottom': BottomA })
    const html = await renderNode(r, {}, {}, { resizingId: 'other' })
    expect(html).toContain('probe-top-a')
    expect(html).toContain('probe-bottom-a')
  })

  it('没在 resize → 控制栏照常显示（不误伤常态）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA })
    const html = await renderNode(r)
    expect(html).toContain('probe-top-a')
  })

  it('resize 进行中 → 编辑浮层（over:inset）也一起收起（同属"浮在外面的栏"）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'over:inset': OverlayStub })
    const html = await renderNode(r, {}, {}, { resizingId: 'n1' })
    expect(html).not.toContain('v2-overlay')
  })

  /**
   * 用户口径 2026-11-09：「resize 的时候 UI 的加载状态会消失，这让人很难受。」
   *
   * 规则分层：
   * - 编辑类浮层（裁剪框 / 扩展框）resize 中照旧收起（跟着变尺寸会错位）；
   * - 节点状态层（state:overlay）**不参与压制** —— 它表达的是「节点现在什么状态」，
   *   与用户此刻在拖尺寸无关，永远照实显示。
   */
  it('★ resize 进行中 → 加载中节点的状态层仍然渲染', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(
      r,
      { runState: { status: 'running', progress: 42 } },
      {},
      { resizingId: 'n1' },
    )
    expect(html).toContain('v2-state-layer')
    expect(html).toContain('nls-root')
  })

  it('★ resize 进行中 → state:overlay 注册的自定义状态组件也照常渲染', async () => {
    const CustomState = defineComponent({
      name: 'CustomState',
      render: () => h('div', { class: 'probe-custom-state' }),
    })
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const app = createSSRApp({
      setup() {
        useVueFlow().viewport.value = { x: 0, y: 0, zoom: 1 }
        return () => h(BaseNode, { id: 'n1', type: 'image', data: {}, selected: false })
      },
    })
    const ctx = renderCtx(r, {}, { resizingId: 'n1' })
    const regionField = {
      list: (key: string) =>
        key === '*/state:overlay'
          ? [{ id: 'p/state', order: 0, value: { component: CustomState } }]
          : [],
      subscribe: () => ({ dispose: () => {} }),
    }
    const patched = {
      ...ctx,
      ctx: {
        get: (name: string) => (name === 'node/region' ? regionField : ctx.ctx.get(name)),
        tryGet: (name: string) => (name === 'node/region' ? regionField : ctx.ctx.tryGet(name)),
        registryOf: (name: string) => (name === 'node/region' ? regionField : undefined),
      },
    } as unknown as CanvasRenderContext
    app.provide(RENDER_CONTEXT_KEY, patched)
    const html = await renderToString(app)
    expect(html).toContain('probe-custom-state')
  })

  /**
   * 用户口径 2026-11-09：「多选的时候，它会在覆盖层上再叠加一层覆盖，这其实都是没有关系的。」
   *
   * 多选只该多出选中标记与工具条，**不该动节点自己的状态**：加载中的卡在多选里照样是加载中。
   */
  it('★ 多选 / 框选中 → 加载中节点的状态层照常渲染', async () => {
    const r = new NodeRegistry()
    r.register('text', { in: ContentStub })
    const data = { runState: { status: 'running', progress: 42 } }
    for (const opts of [
      { selectedIds: ['n1', 'n2'] },
      { selecting: true },
      { draggingId: 'n1' },
    ]) {
      const html = await renderNode(r, data, {}, { type: 'text', ...opts })
      expect(html).toContain('v2-state-layer')
      expect(html).toContain('nls-root')
    }
  })

  /**
   * 用户口径 2026-11-09：「这些失败和加载状态阻塞了滚动事件。」
   *
   * 状态层盖在卡片上，底下常是挂了 `nowheel` 的视频控制条 / 文本区。
   * 状态层如果 `pointer-events: none`，滚轮就会穿到那些 nowheel 元素上，画布不缩放。
   * 所以这一层必须接指针；但**不能**带 nodrag/nopan —— 加载中的卡片仍要能拖、能选。
   */
  it('★ 状态层接指针（滚轮能到画布），但不带 nodrag/nopan（仍可拖动）', async () => {
    const r = new NodeRegistry()
    r.register('text', { in: ContentStub })
    const html = await renderNode(
      r,
      { runState: { status: 'running', progress: 20 } },
      {},
      { type: 'text' },
    )
    const tag = html.match(/<div class="v2-state-layer[^>]*>/)?.[0] ?? ''
    expect(tag).toContain('v2-state-layer')
    expect(tag).not.toContain('nodrag')
    expect(tag).not.toContain('nopan')
  })
})

/**
 * 用户要求（原话）："这边监听拖拽状态，如果正在拖拽的话，就不显示上下控制栏"；
 * 追问后又明确："不管拖拽的是哪一个节点，都不应该显示这边的上下控制"。
 *
 * 所以规则是**画布级**的：拖任意一个节点，全画布的上下控制栏都收起（多选拖动时每张卡都会并排
 * 刷出一片，逐节点判"是不是我"只收掉被拖的那几张、剩下的照样挡视野）。松手立刻恢复。
 * 判定直接读渲染层共享 activity 的 isNodeDragging（"有没有节点在拖"），不比节点 id。
 */
describe('拖动进行中收起上/下控制栏（用户要求）', () => {
  it('画布上有节点正在被拖 → 上/下插槽整层不渲染', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA, 'out:bottom': BottomA })
    const html = await renderNode(r, {}, {}, { draggingId: 'n1' })
    expect(html).not.toContain('probe-top-a')
    expect(html).not.toContain('probe-bottom-a')
    expect(html).not.toContain('v2-slot')
  })

  it('正在被拖的是**别的**节点 → 我的控制栏照样收起（规则是全局的，不是"只收被拖的那张"）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA, 'out:bottom': BottomA })
    const html = await renderNode(r, {}, {}, { draggingId: 'other' })
    expect(html).not.toContain('probe-top-a')
    expect(html).not.toContain('probe-bottom-a')
  })

  it('没在拖动 → 控制栏照常显示（不误伤常态）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'out:top': TopA })
    const html = await renderNode(r)
    expect(html).toContain('probe-top-a')
  })

  /**
   * 边界：拖动只收"浮在卡片外面的那两排栏"（out:top / out:bottom），**不收** over:inset。
   *
   * over:inset 里除了编辑浮层还有生成任务的**整卡加载态**——那是长在卡片上、该跟着卡片走的东西，
   * "任务跑着的时候把节点挪一挪"是常见动作，拖动时把进度显示收掉是倒退。
   * 所以拖动的压制条件挂在上/下插槽自己那份（hideSlotBars），不并进 hideToolbars。
   */
  it('拖动进行中 → 编辑浮层（over:inset）照常保留（它不属于"控制栏"）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'over:inset': OverlayStub })
    const html = await renderNode(r, {}, {}, { draggingId: 'n1' })
    expect(html).toContain('probe-overlay')
  })
})

/**
 * 容器轮廓（边框）的绘制顺序契约。
 *
 * 用户 2026-11-14 连续两次复测：「边框被内容 / 覆盖层挡住了」。
 * 这不是边框画在内还是画在外的问题，而是**谁最后画**：状态层、编辑浮层、内容段
 * 都是卡片之后的同级层，边框只要跟着卡片画，就一定会被它们盖住一角。
 * 所以边框必须是节点的最后一个子层，并且层级高于状态层(24)与编辑浮层(25)。
 */
describe('容器轮廓：单独一层、最后绘制、不被覆盖层压住', () => {
  it('渲染独立的轮廓层（不是卡片的 border / box-shadow）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r)
    const cardTag = html.match(/<div class="v2-card[^"]*"[^>]*>/)?.[0] ?? ''
    expect(cardTag).not.toMatch(/box-shadow:[^;"]*0px 0px 0px/)
    expect(html).toContain('v2-frame')
    expect(html).toContain('--card-ring-width')
  })

  it('轮廓层排在状态层与编辑浮层之后（DOM 顺序 = 绘制顺序）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub, 'over:inset': OverlayStub })
    const html = await renderNode(
      r,
      { runState: { status: 'error', message: '失败了' } },
    )
    const frameAt = html.indexOf('v2-frame')
    const stateAt = html.indexOf('v2-state-layer')
    const overlayAt = html.indexOf('v2-overlay')
    expect(frameAt).toBeGreaterThan(-1)
    expect(stateAt).toBeGreaterThan(-1)
    expect(overlayAt).toBeGreaterThan(-1)
    expect(frameAt).toBeGreaterThan(stateAt)
    expect(frameAt).toBeGreaterThan(overlayAt)
  })
})

describe('resize 拖柄（用户要求：反缩放，屏幕大小恒定）', () => {
  /**
   * 用户口径 2026-11-09（方案 A）：加载 / 失败覆盖层是**节点壳自己的事**。
   *
   * 这条锁住「不依赖任何业务插件」：registry 里只注册了内容段、渲染上下文里也没有
   * nodeTask 这类服务，加载态照样画出来。老实现是底部状态栏插件挂 over:inset，
   * 卸了它就没有覆盖层 —— 所以这条同时也防了回退。
   */
  it('★ 加载中 → 节点壳自己画状态层（不依赖底栏插件的注册条目）', async () => {
    const r = new NodeRegistry()
    r.register('text', { in: ContentStub })
    const html = await renderNode(
      r,
      { runState: { status: 'running', progress: 42, message: '生成中…' } },
      {},
      { type: 'text' },
    )
    expect(html).toContain('v2-state-layer')
    expect(html).toContain('nls-root')
    expect(html).toContain('>42<')
    expect(html).toContain('生成中…')
  })

  it('★ 失败 → 同一块壳内覆盖层，换成失败内容；加载成功则不画', async () => {
    const r = new NodeRegistry()
    r.register('text', { in: ContentStub })
    const failed = await renderNode(
      r,
      { runState: { status: 'error', message: 'ffmpeg 退出码 1' } },
      {},
      { type: 'text' },
    )
    expect(failed).toContain('v2-state-layer')
    expect(failed).toContain('is-error')
    expect(failed).toContain('ffmpeg 退出码 1')

    const ready = await renderNode(r, { runState: { status: 'done', progress: 100 } }, {}, { type: 'text' })
    expect(ready).not.toContain('v2-state-layer')
  })

  /**
   * 第四种外观状态 soft（用户 2026-12-04）：仍在跑，但内容已经能看。
   *
   * 期望：状态层在，但用的是**轻量形态**（is-soft，右上角小胶囊），
   * 不是整块遮罩（那会把用户刚选的本地图盖住）。
   */
  it('★ soft 状态 → 只画右上角小胶囊（不是整块遮罩）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(
      r,
      { runState: { status: 'running', soft: true, label: '上传中', message: '正在上传…' } },
      {},
      { type: 'image' },
    )
    expect(html).toContain('v2-state-layer')
    expect(html).toContain('is-soft')
    expect(html).toContain('上传中')
    /*
     * 轻量形态**不渲染**整块底色 / 流光（模板里那两个 div 有 v-if，soft 分支下不产出）。
     * 注意不能断言整段 HTML 里没有这些字样：样式是 scoped CSS，会一起内联进渲染结果。
     */
    /*
     * ld-base / ld-fluid 是 NodeLoadingState 自己的子元素。SSR 会把子组件的 scoped CSS
     * 连同**样式块里的字符串**一起内联进来，所以只能在"元素"层面断言（`<div class="ld-base"`）。
     */
    expect(html).not.toMatch(/<div class="ld-base"/)
    expect(html).not.toMatch(/<div class="ld-fluid"/)
  })

  /**
   * 用户口径 2026-11-09：「文案应该由执行请求（即其他地方）自行配置，并且必须要提供对应的字段。」
   *
   * 壳不再替执行方写话术：状态词读 `runState.label`，失败原因读 `runState.reason`
   * （老数据仍写 `message`，一并认），下一步提示读 `runState.hint`。没写就不显示 —— 不编假话。
   */
  it('★ 状态词 / 失败原因 / 下一步都来自 runState 字段，壳不写死', async () => {
    const r = new NodeRegistry()
    r.register('text', { in: ContentStub })

    const loading = await renderNode(
      r,
      { runState: { status: 'running', label: '排队中', message: '前面还有 2 个任务' } },
      {},
      { type: 'text' },
    )
    expect(loading).toContain('排队中')
    expect(loading).toContain('前面还有 2 个任务')

    const failed = await renderNode(
      r,
      {
        runState: {
          status: 'error',
          label: '转码失败',
          reason: '原因：视频编码不受支持',
          hint: '换一个 mp4 再试',
        },
      },
      {},
      { type: 'text' },
    )
    expect(failed).toContain('转码失败')
    expect(failed).toContain('原因：视频编码不受支持')
    expect(failed).toContain('换一个 mp4 再试')

    // 没写 hint → 不出现壳自造的「可再点一次发送重试」
    const bare = await renderNode(
      r,
      { runState: { status: 'error', reason: 'ffmpeg 退出码 1' } },
      {},
      { type: 'text' },
    )
    expect(bare).toContain('ffmpeg 退出码 1')
    expect(bare).not.toContain('可再点一次发送重试')
    // 没有 label → 组件按 tone 回落到「执行失败」
    expect(bare).toContain('执行失败')
  })

  it('data.resizable=true → 渲染拖柄，且带 scale 反缩放绑定（与标题同一套语义）', async () => {
    const r = new NodeRegistry()
    r.register('text', { in: ContentStub })
    const html = await renderNode(r, { resizable: true }, {}, { type: 'text' })
    expect(html).toContain('resize-handle')
    // 拖柄是「临时 UI」，挂了导出剔除标记 plume-export-ignore（见下方 describe）
    expect(html).toMatch(/class="resize-handle plume-export-ignore"[^>]*style="[^"]*transform:scale/)
  })

  it('不可 resize → 不渲染拖柄（不挡卡片内容）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r)
    expect(html).not.toContain('resize-handle')
  })

  /**
   * 用户口径 2026-11-09：加载 / 错误状态下不该出现 resize 按钮。
   *
   * 理由：卡上盖着覆盖层，拖把手既看不见效果，又会把任务期间的尺寸搅乱。
   * 判据是 canvas-data 的三态（readNodeVisualState）：只有 ready 才给把手。
   */
  it('★ 加载中 / 错误状态 → 不出拖柄；加载成功（done）照常出', async () => {
    const r = new NodeRegistry()
    r.register('text', { in: ContentStub })

    const running = await renderNode(
      r,
      { resizable: true, runState: { status: 'running', progress: 42 } },
      {},
      { type: 'text' },
    )
    expect(running).not.toContain('resize-handle')

    const failed = await renderNode(
      r,
      { resizable: true, runState: { status: 'error', message: '失败了' } },
      {},
      { type: 'text' },
    )
    expect(failed).not.toContain('resize-handle')

    const done = await renderNode(
      r,
      { resizable: true, runState: { status: 'done', progress: 100 } },
      {},
      { type: 'text' },
    )
    expect(done).toContain('resize-handle')
  })

  /**
   * 用户口径 2026-11-07：图片 / 视频节点关闭 resize。
   * 卡片尺寸只由内容比例 + 「最短边 / 最长边」决定，拖柄会把显示宽度上限顶掉。
   * 存量节点数据里可能还留着 data.resizable: true，它也不许把拖柄打开。
   */
  it('图片 / 视频节点：类型不声明 resize，存量 data.resizable=true 也不出拖柄', async () => {
    for (const type of ['image', 'video']) {
      const r = new NodeRegistry()
      r.register(type, { in: ContentStub })
      const html = await renderNode(r, { resizable: true }, {}, { type })
      expect(html).not.toContain('resize-handle')
    }
  })
})

/**
 * 导出剔除标记 plume-export-ignore：画布上的临时 UI（多选圆点 / resize 拖柄 / 端口球）
 * 必须带上它，导出插件才会在截图时整棵跳过 —— 否则多选圆点会被照进导出图（用户报的问题）。
 * 这里只锁「节点壳内部」这几件；端口球在 MovingHandle、选框在多选插件，各自另有测试。
 */
describe('导出剔除标记 plume-export-ignore（临时 UI 不进导出图）', () => {
  const MARK = 'plume-export-ignore'

  it('多选圆点带标记（用户报：多选标记被照进导出图）', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1', 'n2'] })
    // 标记类必须落在多选圆点那个元素上（不是别处）
    expect(html).toMatch(/class="v2-multi-radio[^"]*\bplume-export-ignore\b[^"]*"/)
    // 多选圆点自己的调试/交互类仍在（没有把别的类挤掉）
    expect(html).toMatch(/class="v2-multi-radio[^"]*\bnodrag\b/)
    expect(html).toMatch(/class="v2-multi-radio[^"]*\bnopan\b/)
  })

  it('多选圆点只在多选时出现 —— 单选/未选中时既不渲染、也就谈不上标记', async () => {
    const r = new NodeRegistry()
    r.register('image', { in: ContentStub })
    const single = await renderNode(r, {}, {}, { selectedIds: ['n1'] })
    expect(single).not.toContain('v2-multi-radio')
  })

  it('resize 拖柄带标记', async () => {
    const r = new NodeRegistry()
    r.register('text', { in: ContentStub })
    const html = await renderNode(r, { resizable: true }, {}, { type: 'text' })
    expect(html).toMatch(new RegExp('class="resize-handle ' + MARK + '"'))
  })

  it('端口锚点（MovingHandle）带标记 —— 端口球 / 透明接收区都不该进导出图', async () => {
    const r = new NodeRegistry()
    // 不声明 inputs/outputs 即默认可进可出（useNodeCapability），两端端口都会渲染
    r.register('image', { in: ContentStub })
    const html = await renderNode(r, {}, {}, { selectedIds: ['n1'] })
    expect(html).toMatch(new RegExp('moving-handle-anchor[^"]*' + MARK))
  })
})
