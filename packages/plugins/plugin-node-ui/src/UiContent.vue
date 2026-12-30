<script setup lang="ts">
/**
 * UiContent —— 可视化节点的内容区：把 Agent 写的 HTML 用 iframe 画出来。
 *
 * ## 为什么必须有「遮罩 + 双击进入」（2026-10-12 用户实测）
 *
 * iframe 是**独立文档**，它会把鼠标事件全吃掉（pointerdown / wheel 都不会冒泡给宿主）。
 * 于是：
 *   · 想拖节点 —— 按住卡片往里拖，pointerdown 落在 iframe 里，VueFlow 收不到 → 拖不动；
 *   · 想缩画布 —— 滚轮落在 iframe 里，滚的是生成的内容，画布纹丝不动 → 像"节点自己在滚"。
 * 两件事一个根因。
 *
 * 做法（用户提的方案）：默认盖一层**透明遮罩**，事件落在遮罩上、照常冒泡到 VueFlow，
 * 于是拖拽 / 缩放 / 点选全都正常；**双击**摘掉遮罩进入交互态，里面那个界面才吃得到点击；
 * 一旦不再聚焦（点画布别处 / 选中别的节点 / 按 Esc），遮罩自动恢复。
 *
 * ## 安全边界（这个组件唯一需要小心的地方）
 *
 * iframe 的 `sandbox="allow-scripts"` **故意不给 allow-same-origin**：
 * 少了这一条，生成物就拿到宿主页面的源，等于把 localStorage（里面是整张画布）、cookie、
 * 以及宿主的 DOM 全交出去。给了沙箱之后它是不透明源，只能画自己那一格。
 *
 * ## 数据怎么进去
 *
 * srcdoc 是一份**完整的文档文本**（见 uiData.ts 的 buildSrcdoc）：数据在文档里的小脚本里
 * 就位，生成物一执行就能读到。不用 postMessage —— 那要两边握手、还得处理「界面还没监听就发了」
 * 的时序，而这里只需要单向注一次。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useCanvasRender, useUiComponent } from '@plume-canvas/canvas-render'
import { resourceUrlOfRef, mediaKindOfName } from '@plume-canvas/canvas-data'
import {
  buildPalette,
  buildSrcdoc,
  normalizeUpstream,
  type PaletteToken,
  type UpstreamItem,
} from './uiData'
import { THEME_COLOR_TOKENS } from '@plume-canvas/canvas-render'
import { normalizeManualValues } from './uiValues'
import { currentCanvasId, readUiConfig, resolveBaseUrl } from './uiConfig'
import { fetchBackendOrigin } from './uiOrigin'
import { createUiFrameStyle, useUiFrame } from './ui-content/useUiFrame'
import { useUiProxy } from './ui-content/useUiProxy'
import { useUiOutput } from './ui-content/useUiOutput'
import { createBridgeToken, useUiBridge } from './ui-content/useUiBridge'
import { useUiDebugWindow } from './ui-content/useUiDebugWindow'
import UiDebugPrompt from './ui-content/UiDebugPrompt.vue'
import UiInteractionGate from './ui-content/UiInteractionGate.vue'
import {
  FULLSCREEN_Z_INDEX,
  UI_TOGGLE_FULLSCREEN_EVENT,
  applyFrameStyle,
  computeFullscreenLayout,
  createUiFrame,
  ensureFullscreenStyle,
  type FullscreenLayoutHooks,
} from './nodeUiFullscreen'

const props = defineProps<{ id: string; data: Record<string, unknown> }>()

const { ctx, flow } = useCanvasRender()
/** 统一空状态（默认主题提供；极简宿主回落本组件原来的「标题 + 提示」两行） */
const NodeEmptyState = useUiComponent('nodeEmptyState')

/**
 * 本插件的配置（后台地址 / 允不允许联网）。
 *
 * 后台地址要现算成**绝对**地址：生成页面在 srcdoc 里，相对路径解析不出来。
 */
const pluginConfig = readUiConfig(ctx.tryGet('settings') as { get(k: string): unknown } | undefined)

/**
 * 是否处于页面全屏。
 * ★ 必须在使用它的 hook 之前声明：`useUiFrame(...)` 在 setup 里立刻求值，
 * 声明在后面会报 `Cannot access 'x' before initialization`（真机踩到过）。
 */
const inPageFullscreen = ref(false)

/** iframe 元素：组件自己创建、自己搬（不走模板），唯一一份 ref */
const iframeEl = ref<HTMLIFrameElement | null>(null)
const { rasterScale } = useUiFrame({ ctx, flow, fullscreen: inPageFullscreen, frame: iframeEl })

/**
 * 生成页面该连的地址：**优先用节点上存的后台自报地址**。
 *
 * 为什么不是直接用配置/同源：dev 下前端在 5288、后台在 8865，同源地址不是后台；
 * 而经 vite 代理的跨源写请求会被预检拦死（实测）。生成时问过后台、把它报的地址存进了节点，
 * 这里读它即可 —— 生产（同源托管）与 dev 两条路都成立。
 */
const baseUrl = computed(() => {
  const stored = props.data?.uiBackendOrigin
  if (typeof stored === 'string' && stored) return stored.replace(/\/+$/, '')
  return discoveredOrigin.value || resolveBaseUrl(pluginConfig, typeof location !== 'undefined' ? location.href : undefined)
})

/**
 * 自己问一次后台的地址。
 *
 * 为什么需要：界面可能是 **Agent 经 MCP** 直接写进来的（那条路不经过前端，没人往节点上写
 * uiBackendOrigin）。而 dev 下前端源不是后台源，回落同源会让页面里的写接口失败。
 *
 * ★ 这是**同步**回填的（2026-11-27 复查发现）：这个请求在挂载时发，通常一两百毫秒就回来，
 * 而它给 baseUrl 换了个值 —— baseUrl 是 srcdoc 的依赖，于是节点刚显示出来、
 * 用户可能已经开始操作时，整个文档被重建一次（看着像"节点自己刷新了一下"）。
 *
 * 真实场景里这条基本不触发（host 与页面同源时，resolveBaseUrl 算出来的地址与后台自报的
 * 一模一样，比较结果相等就不赋值）。但只要两者不同（dev 下 5288 → 8865、反代、
 * 换机器），就必然多重建一次。所以加一层"只有真的不一样才写"。
 *
 * 为什么不去掉这次发现：它是 Agent 经 MCP 写界面的那条路上，唯一能拿到后台真实地址的来源；
 * 去掉会让 dev 下的写接口失效（见 uiOrigin.ts 文件头）。
 */
const discoveredOrigin = ref('')
void (async () => {
  const seen = props.data?.uiBackendOrigin
  if (typeof seen === 'string' && seen) return
  const cfg0 = resolveBaseUrl(pluginConfig, typeof location !== 'undefined' ? location.href : undefined)
  const got = await fetchBackendOrigin(cfg0)
  if (!got) return
  const next = got.replace(/\/+$/, '')
  // 与当前生效值相等就别写 —— 写一次就等于把 srcdoc 的依赖推着变一次
  if (next === baseUrl.value) return
  discoveredOrigin.value = next
})()

const canvasId = currentCanvasId(typeof location !== 'undefined' ? location.href : undefined)

const { handleProxyRequest, handleDebugProxyRequest } = useUiProxy({
  baseUrl: () => baseUrl.value,
  canvasId,
  nodeId: props.id,
})

/** 生成的 HTML（空 = 还没画，显示空态而不是一个白框） */
const html = computed(() => (typeof props.data?.uiHtml === 'string' ? (props.data.uiHtml as string) : ''))
const hasHtml = computed(() => html.value.trim().length > 0)

/** 声明的输入参数 + 手工值 */
// 参数就是键值那一份（没有单独的声明清单了，见 UI_DATA_KEYS.inputs 的说明）
const manual = computed(() => normalizeManualValues(props.data?.uiInputs))

/**
 * 上游素材：**从连线上现算**。
 *
 * ## 只认连线，不认节点里那份快照（2026-11-26 用户实测改的）
 *
 * 原来：`data.uiUpstream` 有值就直接用它。那份是**生成当时的快照**，连线删了它还在 ——
 * 用户把线全删了，节点右上角仍然写「上游 图片 1」，看着像写死的假数据。
 * 现在：**连线是唯一事实源**。快照只在调试副本里当历史参考，不参与这里的判断。
 *
 * 另一半是响应式：`doc.getEdges()` 是普通 store（没有 ref），computed 读它**不会**
 * 跟着连线变。所以下面用 `docRev` 订阅 doc 变化，连线一动就让这个 computed 重算。
 */
/** 唯一的媒体地址字段（用户 2026-12-02 统一）；类型靠节点类型 / 后缀认 */
const MEDIA_URL_FIELD = 'url'

/**
 * 节点类型 → 媒体 kind（只有 resourceId 时靠它认类型）。
 *
 * 新节点（视频截图 / 云端生成 / 图片插件新写入）只有 resourceId，没有 `data.url`；
 * 不按类型认就会把它们当空素材，页面里的 __CANVAS_UPSTREAM__ 少一张图。
 */
const TYPE_KINDS: Record<string, string> = { image: 'image', video: 'video', audio: 'audio' }

/**
 * doc 的变化计数器（连线/节点一变就 +1）。
 *
 * 为什么需要它：`doc.getEdges()` 返回的是普通数组（底层 EdgeStore 没有响应式），
 * computed 读它**不会**被通知。删掉一条连线后，界面会一直显示删之前那份上游 ——
 * 用户看到的就是「没连线却写着上游 图片 1」（2026-11-26 真机）。
 * 真宿主上 doc 有 subscribe，这里订上；没有 subscribe 的极简宿主就只算一次（行为同旧版）。
 */
const docRev = ref(0)
let stopDocWatch: (() => void) | undefined
{
  const doc = ctx.tryGet<{ subscribe?(fn: (c: { kind: string }) => void): () => void }>('doc')
  if (doc && typeof doc.subscribe === 'function') {
    stopDocWatch = doc.subscribe((c) => {
      if (c.kind === 'edge' || c.kind === 'node') docRev.value += 1
    })
  }
}
onBeforeUnmount(() => stopDocWatch?.())

const upstream = computed<UpstreamItem[]>(() => {
  // 订阅计数器：doc 里节点/边一变就 +1，让这个 computed 真的重算
  // （不读它的话，Vue 认为依赖没变，永远返回第一次那份）
  void docRev.value
  // 真实 doc 的节点一定带 id（要拿它标出这条素材来自哪个节点），
  // 所以这里把 id 也声明上；类型写窄了会在用 n.id 时被 tsc 拦住。
  const doc = ctx.tryGet<{
    getNode(id: string): { id?: string; type?: string; data?: Record<string, unknown> } | undefined
    getEdges(): Array<{ source: string; target: string }>
  }>('doc')
  if (!doc) return []
  const raw: Array<Record<string, unknown>> = []
  const seen = new Set<string>()
  for (const e of doc.getEdges()) {
    if (e.target !== props.id || seen.has(e.source)) continue
    const n = doc.getNode(e.source)
    if (!n) continue
    seen.add(e.source)
    const d = (n.data ?? {}) as Record<string, unknown>
    const url = typeof d[MEDIA_URL_FIELD] === 'string' && d[MEDIA_URL_FIELD] ? (d[MEDIA_URL_FIELD] as string) : undefined
    const refKind = url ? (mediaKindOfName(url) ?? undefined) : (n.type && TYPE_KINDS[n.type]) || undefined
    const resourceId = typeof d.resourceId === 'string' && d.resourceId ? d.resourceId : undefined
    const text = typeof d.text === 'string' ? d.text : undefined
    // 既没地址、也没引用、也没文字 = 空素材（例如还没生成的图片节点），别塞给生成物当噪音
    if (!url && !resourceId && !text) continue
    /*
     * ★ 只有 resourceId 时**当场换成可显示地址**（2026-11-25 用户实测）。
     *
     * 新节点的产物字段只存引用 `<画布id>/<hash>`（地址是它的投影，保存时会被删掉）。
     * 以前这里只把 resourceId 原样递上线，页面里 `u.url` 是空的 —— 界面自己判
     * 「没有上游图片」，用户明明连着图却看到「无上游图片」。
     * 现在两个都给：url 用来**直接显示 / 当素材传**，resourceId 留着给需要引用的地方。
     */
    const resolvedUrl = url ?? (resourceId ? resourceUrlOfRef(resourceId) : undefined)
    raw.push({
      id: n.id,
      kind: refKind ?? (n.type ?? 'other'),
      ...(typeof d.label === 'string' ? { name: d.label } : {}),
      ...(resolvedUrl ? { url: resolvedUrl } : {}),
      ...(resourceId ? { resourceId } : {}),
      ...(text ? { value: text } : {}),
    })
  }
  return normalizeUpstream(raw)
})


/** 画布主题色板（亮/暗两套）——只提供，用不用由生成的界面自己决定 */
const palette = computed(() =>
  buildPalette(THEME_COLOR_TOKENS as readonly PaletteToken[], ctx.tryGet('settings') as { get(k: string): unknown } | undefined),
)

/** 注入给生成页面的数据 */
const inputValues = computed(() => normalizeManualValues(manual.value))

/** 深浅色：跟着画布主题走（生成物可以用它做深浅分支） */
const theme = ref<'light' | 'dark'>('light')
function syncTheme(): void {
  if (typeof document === 'undefined') return
  theme.value = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
}
syncTheme()
let observer: MutationObserver | null = null
if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
  observer = new MutationObserver(syncTheme)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
}
onBeforeUnmount(() => observer?.disconnect())

/**
 * srcdoc 的**重建触发条件**（只留"必须重建"的那几样）。
 *
 * ## 为什么要盯着这个（2026-10-13 用户实测暴露）
 *
 * 原来 srcdoc 把「上游素材 / 输入参数」也算进依赖，于是
 * 「连一根线 → srcdoc 字符串变了 → Vue 换掉 iframe 的 srcdoc 属性 → **整个文档重建**」。
 * 代价很实在：用户正在界面上输的东西**全丢**、页面脚本从头再跑（动画/轮询重来）。
 * 而上游变化**非常常见**（连线、上游重新生成都会触发）。
 *
 * 所以现在分两类：
 *   · **必须重建**：只有界面代码（uiHtml）与后台地址 / 画布 id 这类"文档级"的东西；
 *   · **不再重建**：上游素材、输入参数、**深浅色** → 挂载时给一份**初值**，
 *     之后变了发**消息**（见 pushDataToFrame）。
 *
 * 为什么初值还照旧注入：老界面是靠"文档里有 __CANVAS_UPSTREAM__"拿数据的，
 * 去掉它会让老界面**彻底读不到**。给初值 + 发消息，新老都活。
 *
 * ## 主题为什么必须走消息（2026-11-27 用户实测）
 *
 * 用户原话：「切换主题色的时候，你的可视化节点被重构了（内部强制刷新重载了）」。
 * 根因就是 theme / palette 曾经是这个 computed 的依赖 —— 换主题 = srcdoc 换字符串
 * = 浏览器重建整份文档，用户正在填的东西全丢，看着像节点自己重启。
 * 主题只是**注入参数**，跟上游、输入参数同一类，没有理由重建文档。
 * 现在它由 useUiBridge 在文档"出生"时取一份快照注入，之后主题变化走 data 消息。
 */
/**
 * iframe 的 key：换了 HTML 要**重挂**（改 srcdoc 属性在部分浏览器里不会重跑脚本，
 * 表现就是「重新生成后界面纹丝不动」）。
 */
const gen = ref(0)
watch(html, () => { gen.value += 1 })
/**
 * 调试态切换（首次同意 / 换会话）也要**重挂**（用户口径 2026-10-16 真机复现）：
 * frameDoc 在 activeDebug 翻转时追加了 SDK 脚本，但只改 srcdoc 属性浏览器**不会重跑脚本**
 * —— 表现就是「点了同意调试，SDK 还是连不上」（真机自动化测试抓到：srcdoc 里 SDK 在、
 * session 是新的，可 iframe 里的脚本从未执行，后台 debugSse 一直没人拨）。
 * frameDoc 只在「界面重建级」的变化（html / 调试态）时才变 —— 上游、参数、主题都走
 * postMessage 不经过它，这里重挂不会误伤用户正在输入的内容。
 */
/** 本节点文档的桥接令牌：注入 srcdoc，宿主只认带回它的上行消息 */
const bridgeToken = createBridgeToken()
const { frameSeed, themeSeed, paletteSeed, pushDataToFrame, onFrameLoad: resetFrameReady, onBridgeMessage } = useUiBridge({
  iframeEl,
  html,
  gen,
  upstream,
  inputValues,
  theme,
  palette,
  bridgeToken,
  nodeData: () => props.data,
  nodeId: props.id,
  doc: () =>
    ctx.tryGet<{
      updateNode(id: string, patch: { data: Record<string, unknown> }): void
      updateNodeRuntime(id: string, patch: { data: Record<string, unknown> }): void
    }>('doc'),
  handleProxyRequest: (win, reqId, m) => void handleProxyRequest(win, reqId, m),
  // 鼠标点进生成页面后，按键落在 iframe 里（宿主收不到）：页面只报「非输入态」的 k / g
  // 与任何情况下的 Esc，这里按当前状态决定切全屏 / 退全屏 / 转交画布，
  // 其余情况不处理（不抢生成页面自己的按键）。
  onHostKey: (key) => {
    if (key === 'Escape') {
      if (inPageFullscreen.value) togglePageFullscreen()
      else if (interactive.value) exitInteractive()
      return
    }
    // ★ 全屏里也要能按 k 退出（toggle，不是只在非全屏时才进）
    if (key === 'k') {
      // 生成页面自己占用了 k 的组合键（如 ctrl+k）不算：页面桥接传的是裸键
      if (!hasHtml.value) return
      togglePageFullscreen()
      return
    }
    /*
     * G 是画布级的聚焦快捷键，注册在 auto-layout 里。焦点在生成页面里时宿主收不到键，
     * 这里把 g 转成同一次按键派到 window 上，交给画布现有的键盘分发（不重复实现取景）。
     */
    if (key === 'g') {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }))
    }
  },
})

/**
 * 交给 iframe 的那份文档。
 *
 * 依赖只有：界面代码、后台地址、画布 id、以及**主题 / 色板的出生快照**
 * （themeSeed / paletteSeed 由 useUiBridge 管：重挂时同步成当时的主题）。
 * 上游、参数、主题的后续变化都不在这里 —— 它们走 postMessage，页面不重启。
 */
const srcdoc = computed(() => {
  if (!hasHtml.value) return ''
  const seed = frameSeed.value
  return buildSrcdoc(html.value, seed.inputs, seed.upstream, {
    theme: themeSeed.value,
    nodeId: props.id,
    baseUrl: baseUrl.value,
    canvasId,
    // 允许联网 = 生成的界面可以调画布接口（这个节点的价值所在）。
    // 关掉它就是「纯展示」，连不上任何地方 —— 见 uiData.buildCsp 的说明。
    allowNetwork: pluginConfig.netEnabled,
    palette: paletteSeed.value,
    bridgeToken,
  })
})

/*
 * iframe 的创建 / 更新 / 销毁（**不走模板**）见文件末尾：
 * 它依赖 frameDoc / frameHostEl / onFrameLoad，必须等这些都声明完再注册。
 */

// ======================================================================
// 调试连接（用户 2026-10-15 定的流程：邀请 → 用户确认唯一标签页 → 注入 SDK）
// ======================================================================
//
// 状态机（全部在前端，后台只存邀请标记与记住被选中的 session）：
//   无标记 + 无凭据          → 平时，什么都不做
//   data 有邀请标记          → 每个标签页都弹确认框
//     用户点「同意」         → 本标签页写 sessionStorage 凭据 + 回执后台 + 清标记
//                              （其他标签页看到标记消失，自动收起自己的框）
//   有凭据 + 本节点          → 调试态：srcdoc 追加 SDK 脚本连后台 + 拦截刷新
//   刷新后凭据还在           → 调试态自动恢复（SDK 的指数退避重连接住断线）
//   清标记（disconnected）    → 清凭据，回到平时
//
// 为什么状态机放组件里：邀请标记在**节点 data** 上（props.data 就是它，经 SSE 同步
// 天然多标签页广播）；凭据在 **sessionStorage** 上（每标签页一份）。组件同时看得到
// 这两样，别的地方都看不到全貌。

/** 本标签页正在调试的会话号（空 = 没在调试）——与凭据同步存在 */
const debugSession = ref('')

const {
  showDebugPrompt,
  frameDoc,
  openDebug,
  onDebugMessage,
  onDebugSdkEvent,
  acceptDebugInvite,
  dismissDebugInvite,
  dispose: disposeDebugWindow,
} = useUiDebugWindow({
  ctx,
  nodeId: props.id,
  // 现取：邀请是后台写进画布数据的，props.data 是渲染那一刻的快照，
  // 按快照判断会导致「框不弹」或「点了同意回执对不上 → 409」（2026-11-29 真机）
  data: () => props.data,
  canvasId,
  baseUrl: () => baseUrl.value,
  hasHtml: () => hasHtml.value,
  html: () => html.value,
  inputValues: () => inputValues.value,
  upstream,
  srcdoc: () => srcdoc.value,
  debugSession,
  gen,
  updateNodeForDebug: (prev, patch) => {
    ctx
      .tryGet<{ updateNode(id: string, p: { data: Record<string, unknown> }): void }>('doc')
      ?.updateNode(props.id, { data: { uiInputs: { ...prev, ...patch } } })
  },
})

/**
 * 页面就绪 → 送状态（刷新恢复靠这条）。
 *
 * ⚠️ 这里**只发一次**，不再定时重发（2026-10-13 改）：
 * 原来靠 load 事件里连发四次来赌「页面已经监听了」，真机取证的结论是那四次
 * **一条都没进去**（数据在、画面空）。因为消息早于 iframe 文档建好监听就发出去了，
 * 发多少次都只是提高概率，不解决「宿主不知道页面什么时候开始听」。
 * 现在由页面自己发 type:'ready' 报到（见 uiData.buildUiBridge），宿主收到才回 ——
 * 报到发得出来，就证明它已经能收消息，重发链整条删掉。
 */
function onFrameLoad(): void {
  // 加载完成先吊销「已就绪」：只有文档里的桥接脚本（带令牌）重新 ready 才恢复。
  // 旧实现在这里直接 pushDataToFrame，iframe 被导航到外站时会把节点数据送给外站页面。
  resetFrameReady()
}

/**
 * 交互闸门：true = 已进入交互态（遮罩撤掉，里面的界面吃得到点击）。
 *
 * 为什么默认 false：iframe 会吃掉鼠标事件，遮罩不盖住的话节点拖不动、画布也缩不了
 * （见文件头）。只有用户**明确双击**才让它接管。
 */
const interactive = ref(false)

const { isOwnResourceUrl, applyOutput } = useUiOutput({
  nodeId: props.id,
  canvasId,
  baseUrl: () => baseUrl.value,
  updateNodeRuntime: (id, data) => {
    ctx
      .tryGet<{ updateNodeRuntime(id: string, p: { data: Record<string, unknown> }): void }>('doc')
      ?.updateNodeRuntime(id, { data })
  },
})

if (typeof window !== 'undefined') {
  window.addEventListener('message', onDebugMessageFromWindow)
}
/** 调试页消息：来源校验在 hook 内，副作用通过参数接上 */
function onDebugMessageFromWindow(ev: MessageEvent): void {
  onDebugMessage(ev, {
    proxy: (win, reqId, m) => void handleProxyRequest(win, reqId, m),
    applyOutput,
    isOwnResourceUrl,
  })
}
/** iframe 内 SDK 的调试事件：监听保持为具名函数，卸载时必须能摘掉 */
function onDebugSdkEventMessage(ev: MessageEvent): void {
  onDebugSdkEvent(ev, iframeEl.value?.contentWindow ?? null)
}
if (typeof window !== 'undefined') {
  window.addEventListener('message', onDebugSdkEventMessage)
}

/**
 * 调试 SDK 的代发请求（__uiDebugCmd）。
 *
 * SDK 住在沙箱 iframe 里，自己发请求就是 `Origin: null`，还会把管理令牌暴露给生成物。
 * 所以上行回包、下行轮询都交给宿主；回包按 reqId 对上，body 原样交回 SDK。
 *
 * 来源校验是硬要求：只认**本节点这个 iframe**，别的窗口伪造一条就能冒充调试回包。
 */
function onDebugProxyMessage(ev: MessageEvent): void {
  const win = iframeEl.value?.contentWindow
  if (!win || ev.source !== win) return
  const m = ev.data as { __uiDebugCmd?: unknown; kind?: unknown; reqId?: unknown; session?: unknown; body?: unknown } | null
  if (!m || m.__uiDebugCmd !== 1 || typeof m.reqId !== 'string' || !m.reqId) return

  handleDebugProxyRequest(win, m.reqId, m)
}
if (typeof window !== 'undefined') {
  window.addEventListener('message', onDebugProxyMessage)
}

function enterInteractive(): void {
  if (!hasHtml.value) return
  interactive.value = true
}

/** 退出交互态（遮罩回来，节点恢复可拖） */
function exitInteractive(): void {
  interactive.value = false
}

/**
 * 什么时候自动退出交互态。
 *
 * 用户口径：「当我在操作画布、相当于这个页面失去聚焦的时候，就恢复这个遮罩」。
 * 落到实现上有三件事，都得管 —— 只做其中一件都会留下"点不回去"的死角：
 *   ① 点画布别处（pointerdown 落在本组件之外）→ 不再聚焦；
 *   ② 选中态变了（点选别的节点 / 点空白清空选择）→ 这个节点不再是"当前"；
 *   ③ 按 Esc → 明确的退出意图。
 */
const rootEl = ref<HTMLElement | null>(null)

/**
 * 页面全屏（k 键，用户 2026-11-27 明确口径）。
 *
 * 「全屏」= **铺满这个网页窗口**，不是浏览器的原生全屏。
 * Esc 由我们自己退出；想连浏览器外壳（地址栏）一起去掉，再按 F11 就行。
 *
 * ★ 2026-12-04 改为**原地放大**：iframe 永远待在卡片里的 `.ui-frame-host` 内，
 * 进入全屏只改它自己的内联样式（fixed + 祖先变换的逆矩阵），
 * 祖先的裁剪与层叠由一条 `:has()` 规则统一覆盖。
 * 不搬 DOM —— 搬 iframe 换父级会让文档重新加载（兜底 appendChild 必然重载），
 * 用户看到的就是「全屏里是另一份文档、输入不互通」。原地放大从根上杜绝这件事。
 */
/** 节点内 iframe 的常驻容器（iframe 永远待在这里，全屏也不动它） */
const frameHostEl = ref<HTMLElement | null>(null)
/** 全屏时改过的祖先样式；退出时用它还原（非全屏态是空操作） */
let fullscreenLayout: FullscreenLayoutHooks = { style: {}, restore: () => {} }

/**
 * iframe 的默认样式（内联写，**不能靠 scoped**）。
 *
 * iframe 由 `createUiFrame()` 用 createElement 创建，Vue 不会给它加 `data-v-*`，
 * 所以 `.ui-frame[data-v-xxx]{width:100%}` 这类规则**永远不生效** ——
 * 真机上它就是浏览器默认的 300×150（2026-11-28 定位到）。
 */
const BASE_FRAME_STYLE: Record<string, string> = {
  display: 'block',
  width: '100%',
  height: '100%',
  border: '0',
  background: 'transparent',
}

/**
 * 全屏浮层 / iframe 的底色。
 *
 * `--card-content-surface` 在宿主上常常是空串（宿主用别的变量名），
 * 此前直接 `var(--card-content-surface, #fff)` 的结果就是**暗色主题下全屏一片白**
 * （2026-11-28 用户截图）。这里按顺序取：画布卡片实测底色 → 主题兜底（暗色深、亮色白）。
 */
const fullscreenSurface = computed(() => {
  if (typeof document === 'undefined') return 'var(--canvas-node-panel-surface, #1f1f1f)'
  const v = getComputedStyle(document.documentElement).getPropertyValue('--card-content-surface').trim()
  if (v) return v
  const card = rootEl.value?.closest<HTMLElement>('.v2-card')
  const bg = card ? getComputedStyle(card).backgroundColor : ''
  if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg // 主题色白名单: 这是 computed style 的透明值比较，不是要画出来的颜色
  // 兜底走节点面板主题变量（亮/暗各一套），不再按 theme 写死两种颜色
  return 'var(--canvas-node-panel-surface, #ffffff)'
})

/**
 * iframe 的渲染倍数样式。
 *
 * 平时：按画布缩放选清晰度倍数（盒子放大 N 倍、再 scale(1/N) 压回来，缩小后字才不发糊）。
 *
 * ★ 页面全屏时**强制 1 倍**（2026-11-28 用户实测：全屏后 UI 变形）。
 * 那个倍数按画布缩放算，全屏时画布缩放没变，iframe 内部页面会以为自己有 N 倍宽 ——
 * 响应式布局、栅格、固定宽度全按那个假宽度排，和正常预览完全不一样。
 * 铺满时本来就该按真实像素渲染，所以这里回落到 1。
 */
const frameStyle = computed<Record<string, string>>(() => ({
  ...BASE_FRAME_STYLE,
  ...(inPageFullscreen.value ? {} : createUiFrameStyle(rasterScale.value) ?? {}),
}))


function togglePageFullscreen(): void {
  if (!hasHtml.value) return
  setPageFullscreen(!inPageFullscreen.value)
}

/** 全屏时写给 iframe 的样式（进入 / 全屏中换文档时共用，避免两处各写一份） */
function fullscreenFrameStyle(): Record<string, string> {
  // 祖先的裁剪/层叠由一条 `:has()` 规则统一处理（只注入一次），这里只负责 iframe 自己
  ensureFullscreenStyle(document)
  fullscreenLayout = computeFullscreenLayout(iframeEl.value)
  return {
    ...BASE_FRAME_STYLE,
    ...fullscreenLayout.style,
    // 压在顶栏/底栏之上；祖先也一起抬（见 computeFullscreenLayout）
    zIndex: String(FULLSCREEN_Z_INDEX),
    background: fullscreenSurface.value,
  }
}

/**
 * 进/出页面全屏。
 *
 * ★ 只改样式，不搬 DOM（见文件头 nodeUiFullscreen 的说明）：
 * 进入时把 iframe 写成 fixed 铺满视口（带祖先变换的逆矩阵），再注入一条 `:has()` 规则
 * 统一放开沿途祖先的裁剪、把它们抬到顶栏之上；退出时清掉 iframe 的内联样式 + 删掉那条规则。
 * 全程 iframe 文档不重载，输入/播放/滚动位置都原样保留。
 */
function setPageFullscreen(on: boolean): void {
  if (on === inPageFullscreen.value) return
  const f = iframeEl.value
  if (on) {
    if (!f) return
    // 全屏是为了看/操作内容：直接进交互态，否则遮罩会吃掉点击
    interactive.value = true
    inPageFullscreen.value = true
    f.className = 'ui-frame is-page-fullscreen'
    // 按祖先变换算铺满样式（并注入那条祖先规则）
    applyFrameStyle(f, fullscreenFrameStyle())
    return
  }
  inPageFullscreen.value = false
  if (!f) return
  // 先删掉祖先规则，再按卡片尺寸还原 iframe；整个动作同步完成，中间不会画出一帧错位
  f.className = 'ui-frame'
  fullscreenLayout.restore()
  fullscreenLayout = { style: {}, restore: () => {} }
  applyFrameStyle(f, frameStyle.value)
}

/** 命令在节点元素上派的事件（不经过模块级状态，热重载后仍然收得到） */
function onToggleFullscreenEvent(): void {
  togglePageFullscreen()
}

/**
 * 归位容器：命令派发的「切换全屏」事件落在它上面。
 *
 * 全屏改成原地放大之后这里不再搬任何东西，只保留事件锚点 —— 命令沿节点外层向下找到
 * `.ui-home` 再派事件，这一层始终在节点内，热重载换实例后也照样收得到。
 */
const homeEl = ref<HTMLElement | null>(null)


/** 事件真实落点：homeEl 一直留在节点内（点画布外面时用它判断"点在组件内"） */
function eventHost(): HTMLElement | null {
  return homeEl.value ?? rootEl.value
}

/**
 * 节点被卸载 / 热重载重建组件时，若正处在全屏，要先把祖先样式还原。
 * 不还原的话 body 上会留下被抬高的祖先和放开的裁剪，影响下一次挂载。
 */
onBeforeUnmount(() => {
  // iframe 从来没有离开过 .ui-frame-host，这里只需要把祖先样式放回去
  fullscreenLayout.restore()
  fullscreenLayout = { style: {}, restore: () => {} }
  // 状态复位，避免下次挂载沿用「全屏」旧值
  inPageFullscreen.value = false
})

/** 节点元素上收到「切换页面全屏」事件（命令派发；热重载后仍能收到） */
function bindFullscreenEvent(): void {
  rootEl.value?.removeEventListener(UI_TOGGLE_FULLSCREEN_EVENT, onToggleFullscreenEvent)
  homeEl.value?.removeEventListener(UI_TOGGLE_FULLSCREEN_EVENT, onToggleFullscreenEvent)
  // 两处都挂：命令可能派给节点外层元素（rootEl），也可能派给它的父级 homeEl
  rootEl.value?.addEventListener(UI_TOGGLE_FULLSCREEN_EVENT, onToggleFullscreenEvent)
  homeEl.value?.addEventListener(UI_TOGGLE_FULLSCREEN_EVENT, onToggleFullscreenEvent)
}
onMounted(bindFullscreenEvent)

/** Esc 退出页面全屏（与交互态退出是两件事；全屏时先退出全屏） */
function onFullscreenEscape(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || !inPageFullscreen.value) return
  e.stopPropagation()
  e.preventDefault()
  togglePageFullscreen()
}

/** ① 全局 pointerdown：点在组件之外就退出 */
function onGlobalPointerDown(e: PointerEvent): void {
  // 页面全屏时不自动退出交互态：此刻全屏内容就是用户要操作的东西
  if (inPageFullscreen.value) return
  if (!interactive.value) return
  const el = eventHost()
  if (el && e.target instanceof Node && el.contains(e.target)) return
  exitInteractive()
}

/** ③ Esc：明确退出 */
function onKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && interactive.value) exitInteractive()
}

if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', onGlobalPointerDown, true)
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('keydown', onFullscreenEscape, true)
  // 生成页面「往外报」的消息（状态 / 产物）从这里进来
  window.addEventListener('message', onBridgeMessage)
}

/** ② 选中态变化：本节点不再被选中就退出 */
const selection = ctx.tryGet<{ ids?: Iterable<string>; onChange?(cb: () => void): () => void }>('selection')
const isSelected = ref(false)
function syncSelected(): void {
  const ids = selection?.ids ? [...selection.ids] : []
  const now = ids.includes(props.id)
  // 从选中变成没选中 → 退出交互态（用户去点别的地方了）
  // 页面全屏时不动它：全屏本身就是为了操作内容，选中的是别的节点也不该把画面收掉
  if (isSelected.value && !now && !inPageFullscreen.value) exitInteractive()
  isSelected.value = now
  // ★ 全屏借用了选中态这条通道自动退出：全屏时用户点选别的节点 / 点空白，
  // 说明他不想再看这个节点的内容了 —— 让 iframe 留在屏幕上会挡住整张画布。
  // 用「恰好选中这一个」判定：多选或选择变化都退出（与 Esc 同一个出口）。
  if (inPageFullscreen.value && !(ids.length === 1 && now)) setPageFullscreen(false)
}
syncSelected()
let selectionOff: (() => void) | null = null
if (selection?.onChange) selectionOff = selection.onChange(syncSelected)

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('pointerdown', onGlobalPointerDown, true)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('keydown', onFullscreenEscape, true)
    window.removeEventListener('message', onBridgeMessage)
  }
  homeEl.value?.removeEventListener(UI_TOGGLE_FULLSCREEN_EVENT, onToggleFullscreenEvent)
  selectionOff?.()
})

// 节点被卸载：把开着的调试窗口也关掉。
// 不关的话它成了孤儿 —— 界面还在跑、还在往一个已消失的节点报产物，
// 而用户看着那个窗口会以为画布上还有个节点在（2026-10-15）。
onBeforeUnmount(() => {
  window.removeEventListener('message', onDebugMessageFromWindow)
  window.removeEventListener('message', onDebugProxyMessage)
  // SDK 事件监听（connected / eval / result / error / disconnected）也要摘：
  // 它是挂在 window 上的模块级回调，节点卸载后仍会收到所有 iframe 的 message ——
  // 每开过一个可视化节点就多留一个（画布上节点一多，消息分发越来越慢）。
  window.removeEventListener('message', onDebugSdkEventMessage)
  disposeDebugWindow()
})


/** 空态提示：只说一件事 —— 让 Agent 来画 */
const hint = computed(() => {
  if (!ctx.tryGet('doc')) return '画布尚未就绪'
  return '让 Agent 帮你画（在对话里说明要画什么）'
})

/*
 * iframe 管线（创建 / 重建 / 样式）。放在这里注册，是因为它依赖的
 * frameDoc、frameStyle、onFrameLoad 都在前面声明 —— 提前注册会撞上
 * "Cannot access before initialization"（真机踩到过）。
 */
/** 建/挂 iframe（只在需要换一份文档时调用） */
function ensureFrame(): void {
  if (!hasHtml.value) {
    iframeEl.value?.remove()
    iframeEl.value = null
    return
  }
  /*
   * ★ 宿主里只允许有一颗 iframe（2026-12-04 排查发现）。
   * 重建走的是「新建元素 → 换引用」，旧元素必须显式摘掉：否则它还留在 .ui-frame-host 里，
   * 和新文档上下叠着 —— 肉眼看就像「节点里有另一份文档」，输入的东西也永远在另一颗上。
   */
  removeStaleFrames(iframeEl.value)
  if (!iframeEl.value) {
    iframeEl.value = createUiFrame(document)
    // 初次挂载也要监听 load：导航后重置「已就绪」（重复添加同一函数是幂等的）
    iframeEl.value.addEventListener('load', onFrameLoad)
  }
  const frame = iframeEl.value
  if (!frame) return
  if (frame.parentElement !== frameHostEl.value) frameHostEl.value?.appendChild(frame)
  frame.title = '可视化节点 ' + props.id
  // 只在文档文本真的变了才重写 srcdoc：写同一个值也会让浏览器重新加载（真机踩到）
  if (frame.getAttribute('srcdoc') !== frameDoc.value) frame.setAttribute('srcdoc', frameDoc.value)
  // ★ 全屏时不能被这里改回卡片样式：ensureFrame 会在挂载 / 重建 / 热更新后跑，
  // 一旦它写入 frameStyle 就会把刚铺满的 iframe 缩回卡片大小（真机表现：全屏闪一下就没了）。
  // 全屏样式由 fullscreenFrameStyle 独占。
  if (!inPageFullscreen.value) applyFrameStyle(frame, frameStyle.value)
}

onMounted(ensureFrame)

/** 把宿主里除 keep 之外的 iframe 全部摘掉（重建时的旧元素、热重载残留） */
function removeStaleFrames(keep: HTMLIFrameElement | null): void {
  const host = frameHostEl.value
  if (!host) return
  for (const child of Array.from(host.children)) {
    if (child !== keep && child.tagName === 'IFRAME') child.remove()
  }
}

/** 只有「换一份文档」才重建：界面 HTML 改了 / 调试态切换 */
watch(
  [frameDoc, gen],
  () => {
    if (!hasHtml.value) {
      ensureFrame()
      return
    }
    const frame = createUiFrame(document)
    frame.title = '可视化节点 ' + props.id
    frame.addEventListener('load', onFrameLoad)
    frame.setAttribute('srcdoc', frameDoc.value)
    /*
     * ★ 换新元素前先把旧的那颗从 DOM 里摘掉：只换引用会让两颗 iframe 叠在同一个宿主里。
     * 摘掉引用后立刻 remove，别等到 ensureFrame —— 否则这一拍里两颗文档会同时活着。
     */
    const stale = iframeEl.value
    if (stale && stale !== frame) stale.remove()
    iframeEl.value = frame
    // 重建是「换一份文档」：新元素先按当前模式上样式（ensureFrame 只在非全屏时写卡片样式）
    applyFrameStyle(frame, inPageFullscreen.value ? fullscreenFrameStyle() : frameStyle.value)
    ensureFrame()
  },
  { flush: 'post' },
)

/** 清晰度倍数：全屏时清空（真实像素），平时按画布缩放写 */
watch(
  frameStyle,
  (style) => {
    // ★ 全屏时不能写：这条 watch 是 post flush，会在我们铺满之后再把 100vw 改回 100%
    // （真机表现就是「按 k 之后先看到卡片大小、约 1 秒才铺满」）。全屏样式由 fullscreenFrameStyle 独占。
    if (inPageFullscreen.value) return
    applyFrameStyle(iframeEl.value, style)
  },
  { immediate: true, flush: 'post' },
)
</script>

<template>
  <!--
    事件锚点：命令沿节点外层找到 .ui-home 再派「切换全屏」事件。
    iframe 永远待在里面那个 .ui-frame-host 里，全屏只改它自己的样式，不搬 DOM。
  -->
  <div ref="homeEl" class="ui-home">
  <div ref="rootEl" class="ui-node" :class="{ 'is-interactive': interactive, 'is-page-fullscreen': inPageFullscreen }">
    <!--
      iframe 的**固定父级**：进/出页面全屏只给 iframe 自己换样式，永不搬动、永不被 Vue 重挂。
      不搬 DOM 是「全屏和卡片共用同一份文档」的根：任何搬动都可能让文档重新加载。
    -->
    <!--
      iframe 由脚本创建（见 useUiFrame）、由本容器装着它。
      ★ 不能写成模板里的 <iframe>：模板节点由 Vue 管，重建时会换掉整颗元素、文档重载。
    -->
<!--
  ★ 帧宿主**常驻**（不能写成 v-if="hasHtml"）：全屏时 iframe 就靠父级样式铺满，
  父级若被同一帧拿掉，iframe 会跟着重挂、文档重载。空节点时它不影响布局（0 高度）。
-->
<div class="ui-frame-host" ref="frameHostEl" />
    <template v-if="hasHtml">
      <UiInteractionGate
        v-if="!interactive && !inPageFullscreen"
        @enter="enterInteractive"
        @debug="openDebug"
      />

      <!--
        调试确认框：Agent 发起连接后，每个打开这张画布的标签页都会看到它。
        只有一个会被点中 —— 点中的那个写凭据进调试态；其他标签页看到邀请标记
        被清掉（节点数据同步），这个框自动消失。
        样式走 ui-style-guide：浮层材质、radius-panel、主按钮青底白字。
      -->
      <UiDebugPrompt
        v-if="showDebugPrompt"
        @dismiss="dismissDebugInvite"
        @accept="acceptDebugInvite"
      />
    </template>

    <!-- 空态：只给"还没画"的节点（v-if="!hasHtml" 必须写！
         2026-10-27 用户截图：节点里已经画了「点我」，空态还盖在上面 —— 根因就是少了这条与
         iframe 分支互斥的判断。有内容时必须只画 iframe + 遮罩，空态一律不出现。 -->
    <template v-else>
    <NodeEmptyState v-if="NodeEmptyState" text="（无可视化）" :description="hint" />
    <div v-else class="ui-empty">
      <div class="ui-empty-title">可视化</div>
      <div class="ui-empty-hint">{{ hint }}</div>
    </div>
    </template>
  </div>
  </div>
  <!--
    退出全屏（右上角小按钮）。
    ★ 必须挂在 body 上（Teleport）：卡片本身带画布变换，挂在卡片里会被缩放/平移带走，
      出现在屏幕中间而不是右上角（2026-12-04 真机）。
  -->
  <Teleport to="body">
    <button
      v-if="inPageFullscreen"
      type="button"
      class="ui-fullscreen-exit"
      @click.stop="togglePageFullscreen"
    >退出全屏（Esc）</button>
  </Teleport>
</template>

<style scoped>
/* 内容铺满整张卡；卡片边框由外壳（BaseNode 的 .v2-card）画，本组件不画框 */
.ui-node {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  /* 不铺底色：与视频/图片节点同源，空态/未画时让壳的内容底透出来
     （--card-content-surface：亮色白 / 暗色深）。这里曾经写 --canvas-node-surface（卡片表面灰），
     于是可视化节点比其它节点灰一档（用户 2026-10-27 截图对比出来）。 */
}
.ui-frame {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: transparent;
  /*
   * 清晰度倍数（1/2/4/8）由**内联 style** 给：盒子放大 N 倍 + scale(1/N) + zoom N。
   * 见上方 frameStyle 与插件配置「渲染清晰度倍数」。
   *
   * 这里只留 1 倍时的兜底尺寸。注意它**只由配置决定、与画布缩放无关**：
   * 缩放过程中这个 iframe 一个像素都不会变，不会闪。
   */
}

/* 归位容器：铺满卡片的可用区，本身不画任何东西（事件照常冒泡给画布） */
.ui-home {
  width: 100%;
  height: 100%;
}
/* 归位容器里只剩事件锚点，节点永远待在里面；全屏只改 iframe 的样式 */
/* iframe 的固定父级：铺满卡片，本身不画东西（iframe 永远在这里，全屏也不搬走） */
.ui-frame-host {
  width: 100%;
  height: 100%;
}
/* 页面全屏时卡片本身不参与绘制：内容由 iframe 自己 fixed 铺满 */
.ui-node.is-page-fullscreen {
  width: 100%;
  height: 100%;
  border-radius: 0;
}

/*
 * 全屏 iframe 的定位/尺寸**全部由内联样式给**（见 setPageFullscreen）。
 * 这里刻意不写规则：iframe 是 createElement 创建的，没有 data-v 标记，
 * scoped 选择器对它一律失效。
 */

/* 退出按钮：右上角小按钮（Esc 同样能退），样式对齐 ui-style-guide 的浮层件 */
.ui-fullscreen-exit {
  position: fixed;
  top: 12px;
  right: 12px;
  /* 必须压在 iframe 之上（iframe 全屏时 z-index 100001） */
  z-index: 100010;
  padding: 4px 12px;
  border-radius: 999px;
  border: 0;
  background: var(--fill-subtle, rgba(0, 0, 0, 0.04));
  color: var(--text-muted, #6b7280);
  font-size: 12px;
  line-height: 20px;
  cursor: pointer;
  opacity: 0.6;
  transition: opacity 160ms ease;
}
.ui-fullscreen-exit:hover,
.ui-fullscreen-exit:focus-visible {
  opacity: 1;
}
@media (prefers-reduced-motion: reduce) {
  .ui-fullscreen-exit {
    transition: none;
  }
}

/*
 * 交互态**不画边框**（用户 2026-11-17 明确要求删掉那圈青蓝描边）。
 * 这个类名保留：调用方（和样式调试）还在用 `is-interactive` 判断“现在点的是节点里面的界面”，
 * 只是不再有任何视觉表达。
 */

.ui-empty {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 16px;
  text-align: center;
}
.ui-empty-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--canvas-node-text-title, #6b7280);
}
.ui-empty-hint {
  font-size: 12px;
  line-height: 1.5;
  color: var(--canvas-node-text-faint, #9ca3af);
}



</style>

