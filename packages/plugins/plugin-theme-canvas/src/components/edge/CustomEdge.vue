<script setup lang="ts">
// CustomEdge —— v2 自定义边/连接线（移植自 v1 components/CustomEdge.vue，金标准 core-node-contract §6）。
// 职责：按全局配置渲染边路径(bezier/straight/step/smoothstep)；默认导轨 + 同色光斑沿路径流动；
//       选中/相连/临时/force 边加亮（drop-shadow 强化）；提供加宽透明点击热区 + 双击弹剪切钮删除。
// 光斑何时出现：只有"这条边被激活"时才显示并流动 —— 选中它两端任一节点 / 选中这条边本身 / 拖线中的临时线；
//       其余时候连线是一条静止的导轨线（不再无条件一直跑）。
// 光斑怎么分布：一条边固定 N 个（edgeFlowCount）—— 整条路径先均分成 N 份、每份里放一个色块；
//       色块长度 = 该份长度 × 占比%(edgeFlowRatio)。与线长无关：短线不会只剩一个、长线也不会铺出一堆
//       （采样/几何口径见 edgeFlow.ts，纯逻辑可单测）。
// 视觉语言（参考 docs/reference/bezier-glow-flow-line）。
// 流动动画：不用 SVG <animate> SMIL（根因：vdom patch 把 <animate> 当 path child 反复比较，
//       path 的 d 在多次 patch 后被清空、bbox=0、光斑不可见——浏览器实测）；也不用纯 CSS stroke-dashoffset
//       keyframes（那样光斑是"等不透明度硬块"，两端没有 demo 的渐隐）。两段渐隐靠 JS rAF + 每块一个
//       linearGradient 钉在块两端实现（见文件底部"胶囊渐变"渲染器）。
// 箭头颜色：与 flowColor 同色（统一连线视觉）。颜色用 :style 内联绑定到 element.style，优先级高于 .vue-flow 全局 CSS
//       的 var(--ce-color, #3b82f6) 兜底，避免被覆盖为线色（之前就是这个 bug）。
// 几何：edgeGeometry.ts（与 v1 逐字节一致，可单测覆盖）。
import { computed, ref, watch, onMounted, onUnmounted } from 'vue'
import {
  useCanvasRender,
  useThemeColor,
  useUiComponent,
  RenderEvents,
  type DragEventPayload,
} from '@plume-canvas/canvas-render'
import { isTransient } from '@plume-canvas/canvas-data'
import type { EdgeVisual } from '@plume-canvas/canvas-render'
import {
  getSourcePosition,
  getTargetPosition,
  buildEdgePath,
  sampleEdgePath,
  findClosestPointOnPath,
  resolveEdgeObstacles,
  type EdgeType,
  type EdgeAppearance,
  type EdgeObstacle,
} from './edgeGeometry'
import { computeFlowBlocks, flowAllowedDuringDrag } from './edgeFlow'
import { computeFlowAdvance, FLOW_BASE_SECONDS } from './edgeFlow'

/** Custom edge render component: the minimal prop set it actually consumes (independent from VueFlow EdgeProps full-required shape).
 *  Normal edges are fed by VueFlow (id/source/target/sourceNode/targetNode/... all present);
 *  the drag-time temp line is fed by the ConnectionLine shell with the subset below. Both share this one component & one visual. */
export interface CustomEdgeProps {
  id?: string
  source?: string
  target?: string
  sourceX?: number
  sourceY?: number
  targetX?: number
  targetY?: number
  sourcePosition?: string
  targetPosition?: string
  sourceHandleId?: string | null
  targetHandleId?: string | null
  data?: Record<string, unknown> | null
  selected?: boolean
  temporary?: boolean
  forceFlow?: boolean
  visual?: EdgeVisual
  geometry?: EdgeAppearance
}

const props = withDefaults(defineProps<CustomEdgeProps>(), {
  sourceX: 0,
  sourceY: 0,
  targetX: 0,
  targetY: 0,
})
const { ctx, edgeVisual, edgeSelection } = useCanvasRender()
const { connectionState } = useCanvasRender()
/** 剪切钮走 ui 目录（默认主题包了全局尺寸配置与调试标记），不直接引组件库 */
const Button = useUiComponent('Button')
const visual = computed<EdgeVisual>(() => ({ ...edgeVisual, ...(props.visual || {}) }))
const selectionNodeIds = computed<ReadonlySet<string>>(() => edgeSelection.selectedNodeIds.value)
const selectionEdgeIds = computed<ReadonlySet<string>>(() => edgeSelection.selectedEdgeIds.value)
// 临时拖线（ConnectionLine 委托渲染，props.temporary）**或**中间态边（内核通用契约 data.transient）。
// 两者都按"临时线"处理：永不被"隐藏连线"遮住、不参与高亮/剪切、不渲染点击热区。
const isTemporaryEdge = computed(() => Boolean(props.temporary) || isTransient({ data: props.data ?? undefined }))

const edgeType = computed<EdgeType>(() => (visual.value.edgeType as EdgeType) || 'adaptive')
const lineWidth = computed(() => visual.value.edgeLineWidth ?? 2)
// 线色/流光色：**跟随主题色板的两格制**（亮/暗各一个值）。
// 为什么经 JS 而不是 CSS 变量：下面 `:stroke="edgeColor"` 是 SVG 表现属性，`var(--x)` 在这种属性里
// 不解析（只有 CSS 声明里才解析），所以必须取到具体色值。用 useThemeColor 后，
// 用户在设置里改色 / 切亮暗主题都会立刻反映过来，两套主题各显各的（见 themePalette.ts）。
// 显式传了 visual.edgeColor 的仍优先（保留覆盖能力）。
const railPalette = useThemeColor('edgeRailColor')
const flowPalette = useThemeColor('edgeFlowColor')
// 末尾那个字面量只是"既没配显式色、又拿不到色板"（无 DOM 的单测/极简宿主）时的最后兜底
const edgeColor = computed(() => visual.value.edgeColor || railPalette.value || '#3b82f6') // 主题色白名单: useThemeColor 拿不到时的最后兜底（无 DOM 环境）

/**
 * 这条边是不是「模型不收的素材」（用户 2026-12-03）。
 *
 * 为什么判在边上：用户能直接从源节点的输出口拉一条线到目标节点，
 * 那条路径根本不经过底栏的参考选择态。只在选择态里灰节点，拦不住这种连法。
 * 画在这里，无论怎么连进来，线本身就是红的，谁也绕不过去。
 *
 * 判据：目标节点当前选中的模型声明了 accepts，而源节点产出的类型不在里面。
 * 目标没选模型 / 模型没声明 accepts → 不算错（老 provider 行为不变）。
 */
// 换模型时 +1，让下面的 computed 重算一次（判定本身现读 doc，不会读到旧值）
const docRevision = ref(0)

const unsupportedByTarget = computed(() => {
  /*
   * 数据每次都从 doc 现读（acceptsOfNode / outputKindOfNode），
   * 这个计数器只是为了「换模型之后让 computed 重算一次」。
   */
  void docRevision.value
  const accepts = acceptsOfNode(props.target)
  if (!accepts) return false
  const kind = outputKindOfNode(props.source)
  return !!kind && !accepts.includes(kind)
})

/**
 * 目标节点当前选中的模型收哪些素材（用户 2026-12-03）。
 *
 * 选的模型记在节点 data.barValues.actionId；动作注册在 nodeBar 服务上。
 * 拿不到就返回 undefined，判定回落到「不限制」（老 provider 行为不变）。
 */
function acceptsOfNode(nodeId: string | undefined): string[] | undefined {
  if (!nodeId) return undefined
  const d = ctx.tryGet<{ getNode(id: string): { data?: Record<string, unknown> } | undefined }>('doc')
  const raw = d?.getNode(nodeId)?.data?.barValues as { actionId?: unknown } | undefined
  const actionId = typeof raw?.actionId === 'string' ? raw.actionId : ''
  if (!actionId) return undefined
  const bar = ctx.tryGet<{ get(id: string): { accepts?: string[] } | undefined }>('nodeBar')
  const accepts = bar?.get(actionId)?.accepts
  return Array.isArray(accepts) && accepts.length > 0 ? accepts : undefined
}

/** 源节点产出什么（image / video / audio / text） */
function outputKindOfNode(nodeId: string | undefined): string | undefined {
  if (!nodeId) return undefined
  const d = ctx.tryGet<{
    getNode(id: string): { type?: string } | undefined
    types: { get(t: string): { outputs?: Array<{ contentType?: string }> } | undefined }
  }>('doc')
  const node = d?.getNode(nodeId)
  if (!node) return undefined
  for (const port of d?.types.get(node.type ?? '')?.outputs ?? []) {
    if (typeof port.contentType === 'string' && port.contentType) return port.contentType
  }
  return undefined
}

/**
 * 重算这条边是否「连了个目标吃不下的素材」。
 *
 * 为什么挂在边上而不是只在参考选择态：用户可以直接从源节点输出口拉一条线连过来，
 * 那条路不经过底栏，只在选择态灰节点拦不住。线本身变红才是绕不过去的提醒。
 */

/**
 * 错误态连线用的红色。
 *
 * 走主题的 dangerColor（--ui-danger），和参考卡片、发送按钮是同一个红；
 * 写死一种红会在暗色主题下偏暗，跟其它警告对不上（2026-12-03 审查）。
 * 末尾字面量只是拿不到主题色时的兜底。
 */
const dangerPalette = useThemeColor('dangerColor')
// 兜底也走主题变量：主题没注册时由 host.css 的默认色板提供，避免这里写死一份红。
const EDGE_WARN_COLOR = computed(() => dangerPalette.value || 'var(--ui-danger)')
const dashArray = computed(() =>
  visual.value.edgeDashed ? `${lineWidth.value * 4} ${lineWidth.value * 2}` : undefined,
)
const edgeMarkerEnd = computed(() => visual.value.edgeMarkerEnd ?? false)
const edgeMarkerSize = computed(() => visual.value.edgeMarkerSize ?? 8)
const edgeVisibleBase = computed(() => visual.value.edgeVisible ?? true)
// 连线可见性：临时拖线(ConnectionLine 委托渲染)永远显示，不受"隐藏连线"影响；
// 普通连线 = edgeVisible 且 (edgeVisibleOnSelect 关闭 || 无选中相关节点)。
const edgeVisibleOnSelect = computed(() => visual.value.edgeVisibleOnSelect ?? false)
const edgeShowVisual = computed(() => {
  // 临时拖线：永远显示（隐藏连线不影响拖线预览）
  if (isTemporaryEdge.value) return true
  if (!edgeVisibleBase.value) {
    // 隐藏连线：仅当开启"选中节点显示相连连线"且本边有端点被选中才显示
    if (!edgeVisibleOnSelect.value) return false
    return (
      selectionNodeIds.value.has(props.source ?? '') ||
      selectionNodeIds.value.has(props.target ?? '')
    )
  }
  return true
})
const edgeGlowEnabled = computed(() => visual.value.edgeGlowEnabled ?? true)
const edgeGlowIntensity = computed(() => visual.value.edgeGlowIntensity ?? 1)
const edgeGlowColor = computed(() => visual.value.edgeGlowColor || flowPalette.value || edgeColor.value)
const flowEnabled = computed(() => visual.value.edgeFlowEnabled ?? true)
// 固定数量（一条边就是这么多块）+ 每份占比（色块占它那一份长度的百分比）。见 edgeFlow.ts。
const flowCount = computed(() => visual.value.edgeFlowCount ?? 3)
const flowRatio = computed(() => visual.value.edgeFlowRatio ?? 20)
const flowSpeed = computed(() => visual.value.edgeFlowSpeed ?? 2.5)
const flowFade = computed(() => visual.value.edgeFlowFade ?? 35)
const flowIntensity = computed(() => visual.value.edgeFlowIntensity ?? 0.9)
const geometry = computed<EdgeAppearance>(() => ({
  ...(props.geometry || {}),
  avoidMargin: visual.value.edgeAvoidMargin ?? props.geometry?.avoidMargin,
  avoidRadius: visual.value.edgeAvoidRadius ?? props.geometry?.avoidRadius,
  avoidClearance: visual.value.edgeAvoidClearance ?? props.geometry?.avoidClearance,
}))

const isHighlighted = computed(() =>
  isTemporaryEdge.value ||
  selectionNodeIds.value.has(props.source ?? '') ||
  selectionNodeIds.value.has(props.target ?? '') ||
  selectionEdgeIds.value.has(props.id ?? '') ||
  Boolean((props as { selected?: boolean }).selected),
)

const sourcePos = computed(() => getSourcePosition(props.sourcePosition, props.sourceHandleId))
// 临时拖线：sourcePosition/targetPosition 由 vue-flow 从源端口真实方向透传过来（ConnectionLine 已不再硬编码），
// 直接复用 getTargetPosition 的默认归一逻辑即可，无需再在组件层做位置翻转。
const targetPos = computed(() => getTargetPosition(props.targetPosition, props.targetHandleId))

/**
 * 拖拽中的实时位移。store 只在松手时落盘，拖拽期间 getAllRects 仍是旧位置；
 * 若不补这一层，正交避障会在拖拽时压着旧矩形走，松手才跳一下。
 * 只在 avoid 线型下写入，其它线型零成本。
 */
const liveOffsets = ref(new Map<string, { dx: number; dy: number }>())

function trackObstacleDrag(): void {
  const offDrag = ctx.on(RenderEvents.NodeDrag, (payload: DragEventPayload) => {
    if (edgeType.value !== 'avoid') return
    const rect = ctx.tryGet('view')?.getNodeRect(payload.nodeId)
    if (!rect) return
    const next = new Map(liveOffsets.value)
    next.set(payload.nodeId, {
      dx: payload.position.x - rect.x,
      dy: payload.position.y - rect.y,
    })
    liveOffsets.value = next
  })
  const offEnd = ctx.on(RenderEvents.NodeDragEnd, () => {
    liveOffsets.value = new Map()
  })
  onUnmounted(() => {
    offDrag.dispose()
    offEnd.dispose()
  })
}

onMounted(trackObstacleDrag)

/*
 * 错误连线判定：挂载时算一次，之后底栏一改模型就重算（用户 2026-12-03）。
 * 换模型写的是目标节点的 data，不触发 VueFlow 重建这条边，所以必须自己听。
 */
let supportOff: { dispose(): void } | null = null
onMounted(() => {
  /* 换模型 = 写节点 data = doc 变化；听 doc 才不会漏（底栏的动作清单不会每次改参数都变） */
  const doc = ctx.tryGet<{ subscribe(fn: () => void): () => void }>('doc')
  if (doc) {
    /* 只推计数器：真正的判定在 computed 里现读，所以永远不会读到旧模型 */
    const off = doc.subscribe(() => { docRevision.value += 1 })
    supportOff = { dispose: off }
  }
})
onUnmounted(() => {
  supportOff?.dispose()
  supportOff = null
})

/**
 * 正交避障要看的节点矩形（flow 绝对坐标）。
 *
 * 只在 edgeType === 'avoid' 时读取：每帧/每次拖拽都全量取矩形会很贵，其它线型保持 0 额外开销。
 *
 * 两端节点**必须**参与避障：端口贴在卡片边上，路线若只看"别的节点"，就会从目标卡片背后
 * 穿进去、最后一段被卡片挡住，看起来像右侧端口连了右侧端口。端口方向的出线由 geometry 里的
 * 30px 出线桩负责（桩在矩形外扩层之外），所以把两端矩形一起交给避障不会堵死端口。
 * 分组这类 transparent 容器仍然跳过（它们不是实体卡片）。
 * 临时拖线只有源端真实存在，target 端跟着鼠标，getAllRects 里没有它，自然不参与。
 */
const obstacles = computed<ReadonlyArray<EdgeObstacle> | undefined>(() => {
  if (edgeType.value !== 'avoid') return undefined
  const view = ctx.tryGet('view')
  if (!view) return undefined
  const doc = ctx.tryGet('doc')
  return resolveEdgeObstacles(
    view.getAllRects().map((rect) => ({ id: rect.id, x: rect.x, y: rect.y, w: rect.w, h: rect.h })),
    [props.source, props.target],
    {
      liveOffsets: liveOffsets.value,
      openEndpoints: [sourcePos.value, targetPos.value],
      isTransparent: (id) => {
        const node = doc?.getNode(id)
        return node ? doc?.types.get(node.type)?.transparent === true : false
      },
    },
  )
})

watch(liveOffsets, () => {
  if (!flowActive.value) return
  // 流光缓存的子路径按 edgePath 重建；避障路径依赖全图矩形，需要在几何变化后重算一次。
  _capConfigSig = ''
})

const edgePath = computed(() =>
  buildEdgePath(
    props.sourceX, props.sourceY,
    props.targetX, props.targetY,
    sourcePos.value, targetPos.value,
    edgeType.value,
    geometry.value,
    obstacles.value,
  ),
)

// 松手落盘后 store 位置会变，但 liveOffsets 与 store 可能在同一帧对齐：
// 用边的几何变化兜底，保证流光缓存永远不会卡在上一次路径上。
watch(edgePath, () => {
  if (!flowActive.value) return
  _capConfigSig = ''
})

function samplePath(t: number) {
  return sampleEdgePath(
    t,
    props.sourceX, props.sourceY,
    props.targetX, props.targetY,
    sourcePos.value, targetPos.value,
    edgeType.value,
    geometry.value,
    obstacles.value,
  )
}

const showCutButton = ref(false)
const cutButtonPosition = ref({ x: 0, y: 0 })

function updateCutButtonPosition(ev: MouseEvent) {
  const svg = (ev.currentTarget as SVGElement).closest('svg')
  if (!svg) return
  const pt = svg.createSVGPoint()
  pt.x = ev.clientX; pt.y = ev.clientY
  const ctm = svg.getScreenCTM()
  if (!ctm) return
  const { x, y } = pt.matrixTransform(ctm.inverse())
  cutButtonPosition.value = findClosestPointOnPath(
    x, y,
    props.sourceX, props.sourceY,
    props.targetX, props.targetY,
    sourcePos.value, targetPos.value,
    edgeType.value,
    geometry.value,
    obstacles.value,
  )
}

function showCutButtonAtPointer(ev: MouseEvent) {
  if (isTemporaryEdge.value) return
  ev.stopPropagation()
  updateCutButtonPosition(ev)
  showCutButton.value = true
}
function onMouseMove(ev: MouseEvent) { if (showCutButton.value) updateCutButtonPosition(ev) }
function cutEdge(ev: MouseEvent) {
  ev.stopPropagation(); ev.preventDefault()
  // T05：command / doc 已是集中登记类型的服务（T03），不再手写结构断言
  const canvas = ctx.tryGet('canvas')
  if (canvas?.hasCommand('command:delete-edge')) {
    canvas.runCommand('command:delete-edge', { edgeId: props.id ?? '' })
  } else {
    // 回落路径：没有命令服务时直接走 doc 的写入口 —— 自带历史 + 落盘调度（旧写法是
    // edgeStore.removeEdge + save.set(GRAPH_EDGES_KEY, …)，5c 删老名后统一收口到 doc）。
    ctx.get('doc').removeEdges([props.id ?? ''])
  }
  showCutButton.value = false
}
function closeCutButton() { showCutButton.value = false }
onMounted(() => document.addEventListener('click', closeCutButton))
onUnmounted(() => document.removeEventListener('click', closeCutButton))

// 箭头：长度 = max(edgeMarkerSize, lineWidth*3.5)，线宽联动；颜色 = flowColor（与光斑同款，视觉一致）。
// 用 :style 绑到 element.style.strokeInline，优先级高于 .vue-flow 全局 .animated path 的 CSS 兜底。
const arrowLen = computed(() => Math.max(edgeMarkerSize.value, lineWidth.value * 3.5))
const arrowStroke = computed(() => Math.max(1, lineWidth.value + 0.5))
// Arrow color = line color (edgeColor), not flow color. The arrow is structural like the line itself; the flow color is reserved for the moving light blocks along the path.
const warnEdge = computed(() => unsupportedByTarget.value)
const arrowColor = computed(() => (warnEdge.value ? EDGE_WARN_COLOR.value : edgeColor.value))
const railColor = computed(() => (warnEdge.value ? EDGE_WARN_COLOR.value : edgeColor.value))
const arrowPath = computed(() => {
  if (!edgeMarkerEnd.value) return ""
  const pNear = samplePath(0.92)
  const pEnd = samplePath(1.0)
  const dx = pEnd.x - pNear.x
  const dy = pEnd.y - pNear.y
  const angle = Math.atan2(dy, dx)
  const len = arrowLen.value
  const halfOpen = Math.PI / 6.5
  const tipX = pEnd.x - Math.cos(angle) * len * 0.15
  const tipY = pEnd.y - Math.sin(angle) * len * 0.15
  const w1x = tipX - Math.cos(angle - halfOpen) * len
  const w1y = tipY - Math.sin(angle - halfOpen) * len
  const w2x = tipX - Math.cos(angle + halfOpen) * len
  const w2y = tipY - Math.sin(angle + halfOpen) * len
  return `M ${w1x} ${w1y} L ${tipX} ${tipY} L ${w2x} ${w2y}`
})

// 流动总开关：edgeFlowEnabled（唯一总闸，已合并原 edgeAnimated）&& "这条边被激活"
// （选中两端任一节点 / 选中本边 / 临时拖线）。
// 未激活 → 只画静止导轨线，不显示光斑也不跑逐帧（每帧回调开头直接 return，几乎零开销）。
// 颜色：flowColor = edgeGlowColor（设置里"辉光颜色"，缺省跟随线色），箭头/光斑/亮核同色 = 一种效果。
// 拖线手势进行中：只允许用户正在拖的那条临时线流光，其余边（含"因选中而高亮"的）全部静止 ——
 // 全画布的线一起流既吵又误导（用户截图报的正是多选批量连线时整片线都在流）。
const flowActive = computed(
  () =>
    flowEnabled.value &&
    isHighlighted.value &&
    flowAllowedDuringDrag({
      isDraggingConnection: connectionState.isConnecting.value,
      isTemporary: isTemporaryEdge.value,
    }),
)
const railWidth = computed(() => Math.max(1, lineWidth.value))
/*
 * 错误态的流光也用红色：否则静止时红、一动又变回主题蓝，反而看不清问题在哪。
 */
const flowColor = computed(() => (warnEdge.value ? EDGE_WARN_COLOR.value : edgeGlowColor.value || edgeColor.value))

const gStyle = computed(() => ({
  '--ce-color': warnEdge.value ? EDGE_WARN_COLOR.value : edgeColor.value,
  '--ce-linew': lineWidth.value + 'px',
  '--ce-flow-color': flowColor.value,
  '--ce-arrow-opacity': isHighlighted.value ? 1 : 0.55,
}))

// ============================================================================
// 光斑"胶囊渐变"渲染器（参考 docs/reference/bezier-glow-flow-line）
// ----------------------------------------------------------------------------
// 需求：色块要有 demo 里"头尾两端渐隐"的胶囊感（flowFade 控制渐隐占比）——
//       整段等不透明度、stroke-dashoffset 硬切的"硬块"没有这个感觉。
//
// 为什么不能沿用纯 CSS 的 stroke-dashoffset 动画实现两端渐隐：
//   块在路径上由 dashoffset 平移，而 alpha 渐变要么是"世界坐标固定"(gradientUnits=userSpaceOnUse，
//   块移动后渐变的淡出点不再跟着块走)，要么是对象包围盒(非路径长度向)。要让"随块移动的两端渐隐"
//   必须 JS 驱动：每个可见块一个 path + 一个 linearGradient，逐帧把渐变坐标钉在块的两端世界坐标上。
//
// 每块画 2 条 path（软辉光层 + 亮芯层），各配一条钉在块两端的 linearGradient 做"头尾渐隐"（flowFade 控渐隐占比）。
//   块的当前位置由它那一支"块位滑块" <g transform="translate(块起点)"> 精确平移，故块内形状/渐变只写局部坐标。
// 为什么给每块一支"隐形导轨"(stroke:none + stroke-width:0.001)：SVG 不能直接对一条 path 取"长度区间子路径"，
//   而 getPointAtLength 只认"一段自 M 起的连续路径"。把每块那一份拆成一支隐形路径，就能在浏览器里拿到
//   "块在自己那一份里"的真实弧长坐标系，再由滑块平移到当前相位 —— 不用手写弧长近似，也没有累积误差。
// 块长不做 linecap round 兜底 —— 圆帽会把块两端各外扩半个线宽、让实际块长比配置值大；改用渐变自然收细。
//
// 为什么用"直接 DOM 写入"(非响应式 v-for)：
//   本仓库踩过 vdom patch 反复比较 SVG 子元素把 path 的 d 清空的坑，故这里全部走
//   createElementNS + setAttribute 手工管理，块的数量/属性不进 Vue 响应式，杜绝 patch 干扰。
//
// 逐帧成本：每块 1 次 transform + 2 条 path 的 d + 1 对渐变坐标；块数固定为 edgeFlowCount(默认 3，
//   不随线长变化)。仅在 flowActive(被选中) && 有几何长度时跑，空闲直接 return(几乎零开销)；
//   配置变化走签名比对整体重建，高亮/强度变化才逐帧改 style。
// ============================================================================

/**
 * 渐变 id 的唯一前缀（用户 2026-12-03：正常连线被染红）。
 *
 * `<script setup>` 里的顶层代码**每个实例都会重新执行**，计数器因此每次都从 0 起；
 * 两条边又在同一毫秒创建，Date.now() 也相同 —— 算出的 id 完全一样
 * （实测两条边都是 efx_8gzbf_0_*）。
 * 于是红色那条边把渐变塞进了正常边的 <linearGradient> 里，正常线也被染红。
 * 现在每次挂载现取一个新号，并加上随机后缀，彻底不撞。
 */
let _edgeFxUid = 0
const _fxIdBase = `efx_${Date.now().toString(36)}${(_edgeFxUid++).toString(36)}${Math.random()
  .toString(36)
  .slice(2, 7)}`
const _svgNS = 'http://www.w3.org/2000/svg'

// 流动层：外层组(导轨容器 + 块位容器) —— 导轨与"块位滑块"按块数渲染，块内容全由 JS 直接写进对应滑块。
const railHostEl = ref<SVGGElement | null>(null)
const capsuleHostEl = ref<SVGGElement | null>(null)
// 块位容器：里面每个 <g class="ef-block-trans"> 是一个块位，JS 把该块的渐变/路径写进它（随它的 translate 整体移动）。
const slotsHostEl = ref<SVGGElement | null>(null)
/** 块位数量 = 色块数 + 1：多备一位，接住"尾端正滑出路径"的那一块（保证流动是无缝循环而非跳变） */
const flowRailCount = computed(() => {
  const n = Math.max(1, Math.min(63, Math.floor(flowCount.value) || 1))
  return n + 1
})

// 块池（按块位下标存放：每块 = 软辉光 path + 亮芯 path + 各自一条 linearGradient），全部非响应式
let _capSoftGrads: SVGLinearGradientElement[] = []
let _capHotGrads: SVGLinearGradientElement[] = []
let _capSoftPaths: SVGPathElement[] = []
let _capHotPaths: SVGPathElement[] = []
let _capRaf = 0
/** 逐帧循环是否在跑（_capRaf 每帧会被换成新句柄，不能用它判断“已启动”） */
let _capLooping = false
let _capPrevTs = 0
let _capAnimDist = 0
let _capConfigSig = ''
let _capOwnHost: SVGGElement | null = null

/** 点划线端点格式：负值/无 NaN 时回退 0（SVG 属性一律给合法坐标，防浏览器静默丢整条 path） */
const _ptAttr = (v: number) => (Number.isFinite(v) ? String(v) : '0')

/**
 * 沿路径取 [a,b] 的子路径 d（SVG 无法直接裁 path，只能重画：折线近似，10px 一点）。
 * 坐标写成"相对 origin(即块起点 p0)"的局部坐标 —— 块位滑块会做 translate(p0) 把它们搬回世界位置，
 * 于是块内形状与渐变可以整帧复用、不随画布位置变化。
 */
function _dSliceOf(rail: SVGPathElement, a: number, b: number, totalLen: number, ox: number, oy: number): string {
  const lo = Math.max(0, Math.min(totalLen, a))
  const hi = Math.max(0, Math.min(totalLen, b))
  if (hi - lo <= 0.01) return ''
  const steps = Math.max(1, Math.min(64, Math.round((hi - lo) / 10)))
  let d = ''
  for (let s = 0; s <= steps; s++) {
    const p = rail.getPointAtLength(lo + ((hi - lo) * s) / steps)
    d += `${s === 0 ? 'M' : 'L'} ${_ptAttr(p.x - ox)} ${_ptAttr(p.y - oy)} `
  }
  return d
}

// 合并可见层所需常量（随配置实时算）
function _capsuleLayerConst() {
  const glow = edgeGlowEnabled.value
  const softA = glow ? Math.max(0.15, flowIntensity.value * 0.45) : 0
  const hotA = Math.min(1, flowIntensity.value + 0.1)
  return {
    softW: Math.max(2, lineWidth.value * 2.4),
    hotW: Math.max(1.5, lineWidth.value),
    softA,
    hotA,
    color: flowColor.value,
    fade: Math.max(1, Math.min(50, flowFade.value)),
    softOn: glow,
  }
}

/**
 * 建一条 linearGradient（块内两端渐隐）：渐变被钉在【整块】的两端，offset 0→f 淡入、100-f→100 淡出，
 * 即"两端各占块长的 f% 渐隐、中间 100-2f% 是亮核"（与参考 demo 的 4 个 stop 同口径）。
 */
function _makeGrad(host: SVGGElement, id: string, maxAlpha: number, color: string, fade: number): SVGLinearGradientElement {
  const g = document.createElementNS(_svgNS, 'linearGradient')
  g.id = id
  g.setAttribute('gradientUnits', 'userSpaceOnUse')
  host.appendChild(g)
  // f = 渐隐占块长的百分比；夹到 1~50（太小看不出柔边、50 = 两端各占一半、没有亮核）
  const f = Math.max(1, Math.min(50, fade))
  const stops: Array<[number, number]> = [
    [0, 0],
    [f, maxAlpha],
    [100 - f, maxAlpha],
    [100, 0],
  ]
  for (const [off, op] of stops) {
    const s = document.createElementNS(_svgNS, 'stop')
    s.setAttribute('offset', `${off}%`)
    s.setAttribute('stop-color', color)
    s.setAttribute('stop-opacity', String(op))
    g.appendChild(s)
  }
  return g
}

function _makeFlowPath(host: SVGGElement, gradId: string, width: number): SVGPathElement {
  const p = document.createElementNS(_svgNS, 'path')
  p.setAttribute('fill', 'none')
  p.setAttribute('stroke', `url(#${gradId})`)
  p.setAttribute('stroke-width', String(width))
  p.setAttribute('stroke-linecap', 'round')
  p.setAttribute('pointer-events', 'none')
  host.appendChild(p)
  return p
}

/**
 * 把已建好的渐变改成当前颜色（用户 2026-12-03：正常连线被染红）。
 *
 * 根因：这套渐变只在 _ensureCapsuleBlock 里建一次。换颜色时主线与箭头都改了，
 * 流光胶囊却还用建库时那份旧颜色 —— 红色边切回正常模型后流动的光斑仍然是红的，
 * 正常边也可能残留上一次的红。所以每帧同步一次，不能只指望「重建」。
 */
function _syncGrad(g: SVGLinearGradientElement | undefined, maxAlpha: number, color: string): void {
  if (!g) return
  for (const stop of Array.from(g.querySelectorAll('stop'))) {
    const off = String(stop.getAttribute('offset') ?? '')
    if (stop.getAttribute('stop-color') !== color) stop.setAttribute('stop-color', color)
    // 两端（0% / 100%）恒为透明，只有中间两段承担真正的透明度
    const want = off === '0%' || off === '100%' ? '0' : String(maxAlpha)
    if (stop.getAttribute('stop-opacity') !== want) stop.setAttribute('stop-opacity', want)
  }
}

/** 配置（不含逐帧几何）→ 整体重建池子，保证新块按最新配置取色/取色块数。
 *  注意：isHighlighted / edgeGlowIntensity 只作用于容器 drop-shadow，逐帧直接改 style.filter，不纳入重建签名。
 *  路径几何(edgePath)要进签名：端点/线型一变，缓存的"块子路径"必须作废，否则块会画在旧位置上。 */
function _syncCapsuleConfig() {
  const c = _capsuleLayerConst()
  const sig = [
    c.softOn, c.softA, c.hotA, c.color, c.fade, c.softW, c.hotW, flowCount.value,
    edgePath.value,
  ].join('|')
  if (sig === _capConfigSig) return
  _capConfigSig = sig
  // 清空重建（配置改动罕见）：块都在各自块位的 <g> 里，逐位清空 + 池子归零
  for (const slot of _blockTrans(slotsHostEl.value)) slot.innerHTML = ''
  _capSoftGrads = []
  _capHotGrads = []
  _capSoftPaths = []
  _capHotPaths = []
  _sliceCache = new WeakMap()
}

/** 给第 i 个块位补出"块 = 软辉光 path + 亮芯 path + 各自渐变"（缺哪个补哪个；多出来的由调用方清） */
function _ensureCapsuleBlock(slot: SVGGElement, i: number, color: string, fade: number, softW: number, hotW: number, softA: number, hotA: number) {
  if (_capSoftGrads[i]) return
  // 软辉光层：辉光关掉时 alpha=0（此时它不参与可见，但保留结构省去分支）
  const sg = _makeGrad(slot, `${_fxIdBase}_sl${i}`, softA, color, fade)
  const hg = _makeGrad(slot, `${_fxIdBase}_hl${i}`, hotA, color, fade)
  _capSoftPaths[i] = _makeFlowPath(slot, sg.id, softW)
  _capHotPaths[i] = _makeFlowPath(slot, hg.id, hotW)
  _capSoftGrads[i] = sg
  _capHotGrads[i] = hg
}

/** 子路径 d 缓存：按"导轨元素 → (起, 止)"记账 —— 块只是整体平移、形状不变，故每块每段只需算一次；
 *  以元素为键（而非序号）可避免首帧导轨还没渲染齐时"回落到主导轨"算出的 d 被后续帧误命中。 */
let _sliceCache = new WeakMap<SVGPathElement, Map<string, string>>()
function _slicedD(rail: SVGPathElement, a: number, b: number, totalLen: number, ox: number, oy: number): string {
  const key = `${Math.round(a)}|${Math.round(b)}|${Math.round(totalLen)}|${Math.round(ox)}|${Math.round(oy)}`
  let byKey = _sliceCache.get(rail)
  if (!byKey) {
    byKey = new Map<string, string>()
    _sliceCache.set(rail, byKey)
  }
  let d = byKey.get(key)
  if (d === undefined) {
    d = _dSliceOf(rail, a, b, totalLen, ox, oy)
    byKey.set(key, d)
  }
  return d
}

/** 导轨容器里的全部 path（首条 = 整条路径的连续导轨，其余按块位序 = 各块的"隐形导轨"） */
function _railEls(railRoot: SVGGElement | null): SVGPathElement[] {
  if (!railRoot) return []
  return Array.from(railRoot.children).filter(
    (el): el is SVGPathElement => el instanceof SVGPathElement,
  )
}

/** 块位滑块（按块位序；只做整体平移，块内容由 JS 写在它里面） */
function _blockTrans(wrap: SVGGElement | null): SVGGElement[] {
  if (!wrap) return []
  return Array.from(wrap.children).filter(
    (el): el is SVGGElement =>
      el instanceof SVGGElement && el.classList.contains('ef-block-trans'),
  )
}

/**
 * 逐帧：按"固定 N 块 + 每份占比"把每块的 (子路径, 渐变两端) 写到 DOM，并整体推进相位。
 * 块 = 2 层（软辉光 / 亮芯）；每层一条 path（该块的子路径）+ 一条钉在块两端的渐变。
 */
function _renderFlowFrame(ts: number) {
  _capRaf = requestAnimationFrame(_renderFlowFrame)
  const host = capsuleHostEl.value
  const holder = railHostEl.value
  const slotsHost = slotsHostEl.value
  // 未激活（没选中相关节点/本边）→ 直接返回：不显示光斑也不推进相位（逐帧开销≈0）
  if (!flowActive.value || !edgeShowVisual.value || !host || !holder || !slotsHost) {
    _capPrevTs = 0
    return
  }
  const rails = _railEls(holder)
  const trans = _blockTrans(slotsHost)
  const railNode = rails[0]
  if (!railNode) return
  let totalLen = 0
  try {
    totalLen = railNode.getTotalLength()
  } catch {
    /* 几何尚未就绪 */
  }
  if (!(totalLen > 0)) return
  // 宿主重挂载(flowActive 开关导致 v-if 重建)时池子里是旧的已卸载节点 → 归零重建，避免对无关宿主 removeChild
  if (host !== _capOwnHost) {
    _capOwnHost = host
    _capSoftGrads = []
    _capHotGrads = []
    _capSoftPaths = []
    _capHotPaths = []
    _capConfigSig = ''
    _sliceCache = new WeakMap()
    _capAnimDist = 0
  }
  const c = _capsuleLayerConst()
  // 配置签名变化 → 清空各块位（导轨/块位滑块本身留给 Vue 管，不动它们）
  _syncCapsuleConfig()

  const n = Math.max(1, Math.floor(Number.isFinite(flowCount.value) ? flowCount.value : 1))
  const ratio = Math.max(0, Math.min(100, Number.isFinite(flowRatio.value) ? flowRatio.value : 0))
  const seg = totalLen / n // 每份长度 = 相位循环周期（totalLen>0 且 n>=1，必为正）

  const blocks = computeFlowBlocks({
    totalLength: totalLen,
    count: n,
    ratioPercent: ratio,
    animDist: _capAnimDist,
  })
  if (blocks.length === 0) {
    // 不出块（例如占比 0）：清空各块位即可，导轨照常显示
    for (const slot of trans) slot.innerHTML = ''
  } else {
    // 用不到的块位（配多了/块数变少了）清空，避免旧块残留
    for (let k = blocks.length; k < trans.length; k++) trans[k].innerHTML = ''
    const clampN = (v: number) => Math.max(0, Math.min(totalLen, v))
    for (let i = 0; i < blocks.length; i++) {
      const rail = rails[i]
      const transEl = trans[i]
      // 首帧可能只有主导轨/还没渲染出块位滑块 → 这一块本帧先不画，下一帧自然补齐
      if (!rail || !transEl) continue
      _ensureCapsuleBlock(transEl, i, c.color, c.fade, c.softW, c.hotW, c.softA, c.hotA)
      /* 颜色/透明度每帧同步：换模型后流光必须立刻跟着变，不能停在建库时的旧色 */
      _syncGrad(_capSoftGrads[i], c.softA, c.color)
      _syncGrad(_capHotGrads[i], c.hotA, c.color)
      const b = blocks[i]
      // 每块整体挪到"块起点"所在位置（SVG 精确平移）；块内的路径形状/渐变坐标一律用局部坐标写，
      // 省去逐帧对每个点做世界坐标转换（也避免大偏移下的浮点误差）。
      const p0 = railNode.getPointAtLength(clampN(b.start))
      const ox = p0.x
      const oy = p0.y
      transEl.setAttribute('transform', `translate(${_ptAttr(p0.x)} ${_ptAttr(p0.y)})`)
      // 该块的子路径（越界的块由 _dSliceOf 按路径自然裁剪 → 头端滑入、尾端滑出）
      const dBlock = _slicedD(rail, b.start, b.end, totalLen, ox, oy)
      _capSoftPaths[i]?.setAttribute('d', dBlock)
      _capHotPaths[i]?.setAttribute('d', dBlock)
      // 渐变钉在该块两端（局部坐标）：软辉光/亮芯共用同一套坐标
      const p1 = rail.getPointAtLength(clampN(b.start))
      const p2 = rail.getPointAtLength(clampN(b.end))
      for (const g of [_capSoftGrads[i], _capHotGrads[i]]) {
        if (!g) continue
        g.setAttribute('x1', _ptAttr(p1.x - ox))
        g.setAttribute('y1', _ptAttr(p1.y - oy))
        g.setAttribute('x2', _ptAttr(p2.x - ox))
        g.setAttribute('y2', _ptAttr(p2.y - oy))
      }
    }
  }
  // 相位推进：速度是"倍数"、不是 px/帧 —— 走完整条路径的时间固定（基准秒数 ÷ 倍数），
  // 与线长无关，因此短线和长线同时出发、同时到达（口径见 edgeFlow.ts 的 computeFlowAdvance）。
  // 只在帧间隔合理时累加：速度 0 / 切页签回来时帧差极大 → 不推进，避免动画凭空跳一大段。
  const dt = _capPrevTs ? ts - _capPrevTs : 0
  if (dt > 0 && dt < 100) {
    const advance = computeFlowAdvance({
      totalLength: totalLen,
      speedMultiplier: flowSpeed.value,
      deltaMs: dt,
      baseSeconds: FLOW_BASE_SECONDS,
    })
    _capAnimDist = (_capAnimDist + advance) % seg
  }
  _capPrevTs = ts
  // 高亮光晕：整组 drop-shadow。辉光强度只在开启辉光后才生效（关辉光一律 none）。
  host.style.filter =
    edgeGlowEnabled.value && isHighlighted.value
      ? `drop-shadow(0 0 ${4 * edgeGlowIntensity.value}px ${c.color})`
      : 'none'
}

/**
 * 只在「这条边真的在流光」时才跑逐帧；空闲边一个 rAF 都不占。
 *
 * 以前是每条边常驻一个 rAF（未激活也每帧进函数、再开头 return）：单看每条"几乎零开销"，
 * 但一个画布几十上百条边时，每帧都要唤醒同样多的回调，滚动/缩放时和节点拖拽抢同一帧。
 * 现在 flowActive 变化才开关循环，空闲成本为 0；重新激活时 _capPrevTs 归零，避免相位一次跳很远。
 */
function syncFlowLoop(): void {
  if (flowActive.value && edgeShowVisual.value) {
    // SSR / 无 DOM 环境不启动 rAF（首帧同步已挪到 onMounted）
    if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') return
    if (!_capLooping) {
      _capLooping = true
      _capRaf = requestAnimationFrame(_renderFlowFrame)
    }
    return
  }
  if (_capLooping) cancelAnimationFrame(_capRaf)
  _capLooping = false
  _capRaf = 0
  _capPrevTs = 0
}

watch([flowActive, edgeShowVisual], syncFlowLoop)

onMounted(syncFlowLoop)
onUnmounted(() => {
  if (_capLooping) cancelAnimationFrame(_capRaf)
  _capLooping = false
  _capRaf = 0
})
</script>

<template>
  <g
    class="custom-edge"
    :class="{ highlight: isHighlighted, 'is-temporary': isTemporaryEdge }"
    :style="gStyle"
    @dblclick="showCutButtonAtPointer"
    @mousemove="onMouseMove"
  >
    <template v-if="edgeShowVisual">
      <template v-if="!flowActive">
        <path
          class="ef-base"
          :class="isHighlighted ? '' : 'ef-base--dim'"
          :d="edgePath"
          fill="none"
          :stroke="warnEdge ? EDGE_WARN_COLOR : edgeColor"
          :stroke-width="lineWidth"
          stroke-linecap="round"
          :stroke-dasharray="dashArray"
        />
      </template>
      <template v-else>
        <g ref="capsuleHostEl">
          <g ref="railHostEl">
            <!-- 覆盖整条路径的连续导轨：流动时它保证"线始终连通"（色块浮在它上面）。
                 它同时是本层第 1 条路径 = 测长/取点的主参考（getTotalLength / getPointAtLength）。 -->
            <path
              class="ef-rail"
              :d="edgePath"
              fill="none"
              :stroke="railColor"
              :stroke-width="railWidth"
              stroke-linecap="round"
              :stroke-dasharray="dashArray"
            />
            <!-- 每个块位一支"隐形导轨"（整条路径、不描边，仅用于按块位截取子路径弧长）： -->
            <path
              v-for="i in flowRailCount"
              :key="'rail' + i"
              class="ef-rail-clip"
              :d="edgePath"
              fill="none"
              stroke="none"
              stroke-width="0.001"
            />
          </g>
          <!-- 块位滑块：每个块位一个 <g>，JS 把该块的 path + linearGradient 写进来；它只负责"平移到当前块起点"。
               内容不进 Vue 响应式(规避 vdom patch 清空 d 的坑)，由 JS 逐帧直接 DOM 写入。 -->
          <g ref="slotsHostEl" class="ef-capsules">
            <g v-for="i in flowRailCount" :key="'slot' + i" class="ef-block-trans"></g>
          </g>
        </g>
      </template>
      <path
        v-if="edgeMarkerEnd"
        class="ef-arrow"
        :d="arrowPath"
        fill="none"
        :stroke="arrowColor"
        :stroke-width="arrowStroke"
        stroke-linecap="round"
        stroke-linejoin="round"
        :style="{ opacity: isHighlighted ? 1 : 0.6 }"
      />

    </template>

    <!-- 透明点击热区：独立于可见性 —— 隐藏连线时仍可选中/双击删除；临时拖线不渲染 -->
    <path
      v-if="!isTemporaryEdge"
      class="edge-hit-area"
      :data-edge-id="id"
      :d="edgePath"
      fill="none"
      stroke="transparent"
      :stroke-width="Math.max(12, lineWidth)"
      stroke-linecap="round"
    />

    <!-- 删除按钮必须**排在热区之后**：SVG 没有 z-index，后画的在上层、命中测试也归它。
         之前按钮写在热区前面（顺序被 e1e1e997 把热区挪到末尾时打乱），于是宽 12px 的透明热区
         整条盖住 32×32 的圆钮中心 —— 双击能弹出按钮，但点下去命中的是热区，看起来"按钮没反应"。 -->
    <foreignObject
      v-if="showCutButton && edgeShowVisual"
      :x="cutButtonPosition.x - 16"
      :y="cutButtonPosition.y - 16"
      width="32"
      height="32"
      style="overflow: visible"
    >
      <Button class="cut-btn" variant="ghost" size="icon-sm" type="button" @click.stop="cutEdge" @mousedown.stop title="删除连线">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" class="w-4 h-4">
          <path d="M14.1 14.1L19 19m-7-7l7-7m-7 7l-2.9 2.9M12 12L9.1 9.1" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </Button>
    </foreignObject>
  </g>
</template>

<style scoped>
.custom-edge { cursor: pointer; }
.custom-edge .ef-base,
.custom-edge .ef-rail,
.custom-edge .ef-arrow {
  transition: stroke 0.2s, stroke-width 0.2s, opacity 0.2s;
}
.edge-hit-area { pointer-events: stroke; }
/* Temporary drag line (rendered inside ConnectionLine) must never capture pointer:
   otherwise it steals hover/drop from the node/port below and causes flicker. */
.custom-edge.is-temporary path,
.custom-edge.is-temporary foreignObject {
  pointer-events: none;
}
.custom-edge.is-temporary { cursor: default; }
.ef-base { opacity: 0.45; }
.ef-base--dim { opacity: 0.3; }
.ef-rail { opacity: 0.65; }
/* 块的"隐形导轨"：不描边、只保留可测长的几何（stroke:none 但仍能 getTotalLength/getPointAtLength） */
.ef-rail-clip { opacity: 0; }
/* 块的平移滑块：只负责把块搬到当前相位，本身不描边、不挡点击 */
.ef-block-trans { pointer-events: none; }
/* 胶囊渐变光斑容器：子 path 均为 pointer-events:none（由 _makeFlowPath 内联设置），容器再兜底一次 */
.ef-capsules { pointer-events: none; }
.cut-btn {
  width: 32px; height: 32px; padding: 0; border-radius: 50%;
  background: var(--ui-overlay-solid, rgba(255, 255, 255, 0.95)); color: var(--ui-ink-dim, #374151);
  box-shadow: var(--ui-shadow-md, 0 2px 8px rgba(0, 0, 0, 0.15));
  transition: background 0.15s;
}
.cut-btn:hover { background: var(--ui-danger, #ef4444); color: var(--ui-tip-ink, #fff); }
</style>

<style>
.vue-flow__edge.animated .custom-edge path.ef-base {
  stroke-dasharray: var(--ce-da) !important;
}
</style>
