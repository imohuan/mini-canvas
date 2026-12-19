<script setup lang="ts">
/**
 * NodeBottomBar —— 默认底栏皮（themeRegistry 槽 bottomBar 的默认赢家）。
 *
 * 入口只保留外壳与编排：显示条件、动作/提示词/素材/标签/AI/预览等状态
 * 住在 ./node-bottom-bar 下的 hooks 与子组件里。对外路径、props、class、
 * 文案与执行顺序保持不变。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { registerTagSpec } from '@plume-canvas/editor'
import './node-bottom-bar/bottom-bar-layout.css'
import './node-bottom-bar/bottom-bar-cards.css'
import './node-bottom-bar/bottom-bar-tagmenu.css'
import './node-bottom-bar/bottom-bar-editor-footer.css'
import './node-bottom-bar/bottom-bar-preview.css'
import { useCanvasRender, useGenPanelMetrics, useSoleNodeSelected, useUiComponent, RenderEvents, LAYERS, type FeedbackService } from '@plume-canvas/canvas-render'
import type { NotifyContract } from '@plume-canvas/plugin-sdk'
import type { ToolParamDef } from '@plume-canvas/kernel'
import type { PromptPreset } from './promptPresets'
import { bottomBarTagSpecFor, toToolResources } from './panelSource'
import { promptSegmentsFromDoc } from './promptSegments'
import HtmlPanelFrame from './node-bottom-bar/HtmlPanelFrame.vue'
import { initialPromptText } from './promptPersist'
import { readRunState } from './runState'
import { paramSummary as paramSummaryOf } from './node-bottom-bar/paramSummary'
import { exitReference, referenceActive, referenceOwner, selectionEpoch, toggleReference as toggleReferenceMode } from './referenceMode'
import { resolveBottomBarShown } from './bottomBarOverlay'
import { invalidRefHint, type RefTile } from './refTiles'
import { refTileIssues, summarizeIssues } from './refTileIssues'
import { registerStartDragHandler } from './ctrlDragMode'
import { exitCtrlDragMode as unifiedExitCtrlDragMode } from './selectionMode'
import {
  BottomBarActions,
  BottomBarModelPicker,
  BottomBarChoicePicker,
  BottomBarCardList,
  BottomBarHoverPreview,
  BottomBarPills,
  BottomBarPresets,
  BottomBarPromptEditor,
  BottomBarSettingsPanel,
  BottomBarTagMenu,
  BottomBarTagPreview,
  ICON_WARN,
  ICON_EXPAND,
  ICON_COLLAPSE,
  ICON_SEND,
  useBottomBarActions,
  useBottomBarAiActions,
  useBottomBarCards,
  useBottomBarMaterials,
  useBottomBarPersistence,
  useBottomBarPreview,
  useBottomBarPrompt,
  useAgentChat,
  readBarModelChoice,
  choiceStillValid,
  currentCanvasId,
  useBottomBarTagMenu,
  useCtrlResourceDrag,
  useBarNudge,
  useActionLabels,
  countResourcesByKind,
  resourceItemsOf,
  type BottomBarEditorHandle,
} from './node-bottom-bar'

const props = defineProps<{ id: string; data: Record<string, unknown> }>()
const { ctx, host, renderEdges, renderNodes } = useCanvasRender()
const Button = useUiComponent('Button')

// 单选才显示（与既有三份面板同语义）
const visible = useSoleNodeSelected(props.id)
const metrics = useGenPanelMetrics()
const panelStyle = computed<Record<string, string>>(() => ({
  // 宽度全局一份（用户 2026-11-18）：所有节点类型的底栏同宽
  width: metrics.value.panelWidth + 'px',
}))
/**
 * 展开态照搬未展开的宽度（用户 2026-12-19）：之前固定 760px 把宽底栏挤成窄列，
 * 换行、卡片排布全变了。现在用同一份 panelWidth，只兜底不超过视口。
 */
const expandedPanelStyle = computed<Record<string, string>>(() => ({
  width: `min(${metrics.value.panelWidth}px, calc(100vw - 64px))`,
}))

/**
 * 贴边收拢：底栏宽度固定，节点靠近视口左右边缘时会被裁掉一半。
 * 这里只做横向平移，宽度与插槽定位规则都不变（见 useBarNudge 的说明）。
 */
const barEl = ref<HTMLElement | null>(null)
const editorStyle = computed<Record<string, string>>(() => ({
  // 最小高读设置面板（panelEditorMinHeight，默认 64）：这里原来写死 20px，
  // 把面板里的配置整个盖掉了 —— 用户调了高度看不出任何变化（2026-11-14 报）。
  '--nb-min': metrics.value.editorMinHeight + 'px',
  '--nb-min-w': metrics.value.editorMinWidth + 'px',
  '--nb-max': metrics.value.editorMaxHeight + 'px',
}))

const doc = computed(() => ctx.tryGet<{
  getNode(id: string): { type?: string; data?: Record<string, unknown> } | undefined
  subscribe(fn: () => void): () => void
}>('doc'))

// —— 动作 / 参数 ——
const actionApi = useBottomBarActions(props, { ctx, host, doc })
const {
  nodeType,
  actions,
  hasActions,
  actionOptions,
  currentId,
  currentAction,
  currentActionLabel,
  currentActionSource,
  currentModelIcon,
  values,
  storedActionId,
  selectAction,
  onFieldChange,
  paramDefs,
  promptBinding,
  showEditor,
} = actionApi

function onActionPicked(value: string | number): void {
  selectAction(String(value))
}

/** 当前动作所属平台的账号（多于一个才在触发器上出现账号入口） */
const currentActionAccounts = computed<Array<{ id: string; name?: string }>>(() => {
  const raw = (currentAction.value as { accounts?: Array<{ id: string; name?: string }> } | undefined)?.accounts
  return Array.isArray(raw) ? raw : []
})

/**
 * 当前选中的账号 id（空 = 用平台默认号）。
 *
 * 只有这个号属于**当前动作所属平台**时才认：账号 id 是平台内的，
 * 换了动作（换平台）后旧 id 还在 values 里，不校验就会让触发器挂上一个别的平台的号。
 */
const currentAccountId = computed<string>(() => {
  const raw = typeof values.value.__accountId === 'string' ? values.value.__accountId : ''
  if (!raw) return ''
  return currentActionAccounts.value.some((a) => a.id === raw) ? raw : ''
})

/** 当前动作所属平台的默认账号 id（选中它时触发器不再写账号名，避免「· 默认」重复） */
const currentActionDefaultAccount = computed<string>(() => {
  const raw = (currentAction.value as { defaultAccount?: unknown } | undefined)?.defaultAccount
  return typeof raw === 'string' ? raw : ''
})

/**
 * 选了某个账号：只记下来（写进 `values.__accountId`，随任务一起提交），不改当前动作。
 *
 * 用户口径 2026-11-10：模型行仍然只有一行，账号在二级菜单里选；选中后触发器文本后面显示账号名。
 */
function onAccountPicked(_actionId: string, accountId: string): void {
  onFieldChange('__accountId', accountId)
}

/**
 * provider 自带的 HTML 面板（有它就替掉默认的参数控件）。
 *
 * 有输入框时坐在输入框上方，没有输入框时贴着底栏行下面 —— 同一份 HTML，两种摆法。
 */
const panelHtml = computed(() => (currentAction.value as { panelHtml?: string } | undefined)?.panelHtml ?? '')
/** 参数区交给 HTML 面板时，默认的参数摘要按钮就不画了（避免两套 UI 打架） */
const useHtmlPanel = computed(() => panelHtml.value.trim() !== '')
const htmlPanelTheme = computed<Record<string, string>>(() => ({
  ink: 'var(--ui-ink, #e5e7eb)',
  inkDim: 'var(--ui-ink-dim, #9ca3af)',
  line: 'var(--ui-line, rgb(255 255 255 / 0.1))',
  surface: 'var(--ui-surface, rgb(255 255 255 / 0.04))',
  accent: 'var(--ui-accent, #0891b2)',
}))
/** 面板一次改多个参数：合并后统一写回一次，别逐个触发落盘 */
function onPanelValues(next: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined) continue
    onFieldChange(k, v as string | number | boolean)
  }
}
/** 面板发来的一句提示，走统一的通知口（没有就不显示，不抛错） */
function onPanelNotify(payload: { level: 'info' | 'success' | 'error'; message: string }): void {
  if (!payload.message) return
  const n = ctx.tryGet<NotifyContract>('notify')
  if (payload.level === 'error') n?.error(payload.message)
  else if (payload.level === 'success') n?.success(payload.message)
  else n?.info(payload.message)
}

// —— 提示词 ——
let persistValuesSoonRef: () => void = () => {}
const AGENT_MODEL_TYPES = new Set(['text'])
/**
 * 节点数据里记着的底栏动作 id（挂载第一拍就有）。
 *
 * 底栏刚挂载时 `nodeType` 还没从 doc 同步回来（是 undefined），只看类型会把对话节点
 * 判成「非对话」，于是输入框拿 `data.text`（模型答案）当初始值，接着又把答案写回
 * `barPrompt` —— 用户实测：跑完一轮再刷新，输入框里全是答案。
 */
const dataActionId = computed(() => {
  const raw = props.data?.barValues as { actionId?: unknown } | undefined
  return typeof raw?.actionId === 'string' ? raw.actionId : ''
})
/** 对话模式：文本节点（或数据里已记着 agent:chat）用 Agent 的模型下拉 */
const conversationMode = computed(
  () => AGENT_MODEL_TYPES.has(String(nodeType.value ?? '')) || dataActionId.value === 'agent:chat',
)
const promptApi = useBottomBarPrompt({
  ctx,
  props,
  promptBinding,
  /**
   * 对话模式：文本节点用 Agent 的模型下拉（agent:chat）。
   *
   * 这个标志决定「输入框放哪一份内容」——用户 2026-11-10：
   * 输入框存的是**你的问题**（barPrompt），节点正文存的是**模型的答案**（data.text）。
   * 两者解耦后，发送完问题还在、答案流式写进节点，占位符也不会和正文叠在一起。
   */
  conversation: conversationMode,
  persistValuesSoon: () => persistValuesSoonRef(),
})
const { prompt, promptDoc, onPromptUpdate, CHAR_LIMIT, charCount } = promptApi
const aiPreviewText = ref<string | null>(null)

// —— 文本节点：任务化对话（用户 2026-11-09） ——
// 这个下拉不是「底栏动作」，而是 Agent 里配好的模型清单；
// 选中的模型存进节点 data.barModel；点发送 = 提交任务给后台（动作 agent:chat），
// 后台调模型、边生成边把正文写进本节点 data.text，加载态与终态也由后台写 —— 前端只提交。
const agentChat = useAgentChat({
  ctx,
  nodeId: props.id,
  // 画布 id 从 URL 读（与宿主 / cloud-client 同一口径）；显式传下去，别让下单层自己猜
  canvasId: currentCanvasId(),
  prompt,
})
const { choice: agentChoice, pick: pickAgentModel, send: sendAgentMessage } = agentChat

/**
 * 文本 / 图片 / 视频都用 Agent 的模型下拉（用户口径 2026-11-07）。
 * 音频目前 Agent 侧没有对应模型，仍用底栏原有的动作下拉。
 */
/**
 * 只有文本节点直接用「Agent 的对话模型」——图片 / 视频要走生成动作（带比例、时长等参数），
 * 由下面的 ChoicePicker 承接（同样是卡片 + 分栏那套面板）。
 */
const useAgentModels = computed(() => AGENT_MODEL_TYPES.has(String(nodeType.value ?? '')))

/**
 * Agent 的两块面板是否真的注册了。
 *
 * 直接探测 ui 场而不是等子组件回报：回报会晚一帧，首帧旧下拉已藏、新面板未出。
 */
const agentModelPickerComp = useUiComponent('agentModelPicker')
const agentChoicePickerComp = useUiComponent('agentChoicePicker')
const agentPickerAvailable = computed(() => Boolean(agentModelPickerComp.value))
const choicePickerAvailable = computed(() => Boolean(agentChoicePickerComp.value))

/** 真正用哪一套：节点类型能用 + Agent 的模型面板确实注册了 */
const useAgentModelsEffective = computed(() => useAgentModels.value && agentPickerAvailable.value)

/** 输入框：动作要输入框，或当前类型能用 Agent 的模型面板且组件确实在 */
const showPromptEditor = computed(() => showEditor.value || useAgentModelsEffective.value)

/** 动作 → ChoicePicker 的一行：参数摘要拼进副标题，图标与触发器同一份 */
const actionChoices = computed(() =>
  actionOptions.value.map((o) => {
    const action = actions.value.find((a) => a.id === o.value)
    const summary = (action?.fields ?? [])
      .filter((f) => f.kind !== 'style')
      .map((f) => values.value[f.key])
      .filter((v) => v !== undefined && v !== '')
      .map(String)
      .join(' · ')
    const rowAccounts = (action as { accounts?: Array<{ id: string; name?: string }> } | undefined)?.accounts
    const pickedAccount = typeof values.value.__accountId === 'string' ? values.value.__accountId : ''
    return {
      value: o.value,
      label: o.label,
      description: o.description ?? '',
      group: [o.group, (o as { source?: string }).source].filter(Boolean).join(' · '),
      note: summary,
      /** provider 图标 / 图标名 / 兜底 —— 下拉列表与触发器必须同源 */
      model: o.model,
      /** 多账号：这个动作所属平台的账号清单（多于一个才出入口） */
      accounts: rowAccounts,
      /** 平台默认号：选中它时触发器不写账号名 */
      defaultAccount: (action as { defaultAccount?: string } | undefined)?.defaultAccount ?? '',
      /**
       * 当前选中的账号（记在节点 barValues.__accountId 里）。
       *
       * 只有这个号确实属于本行的平台才带上 —— 账号 id 是平台内的，
       * 把 A 平台的号挂到 B 平台的行上，二级菜单会高亮一个不存在的项。
       */
      accountId: rowAccounts?.some((a) => a.id === pickedAccount) ? pickedAccount : '',
    }
  }),
)
// 打开时把节点里记着的模型读回来；Agent 删掉那个模型（或没存过）时落到「默认模型」
// —— 用户 2026-11-09：下拉里标了「默认」的那颗就是初始选中，不该是空的「选择模型」。
// 与 Agent 会话的初始模型同一条规则（usable.find(isDefault) ?? usable[0]，见 sessions.ts）。
watch(
  [() => props.data?.barModel, useAgentModels],
  () => {
    if (!useAgentModels.value) return
    const saved = readBarModelChoice(props.data)
    const models = agentChat.availableModels()
    if (choiceStillValid(saved, models)) { agentChoice.value = saved }
    else {
      const usable = models.filter((m) => m.hasKey)
      const def = usable.find((m) => m.isDefault) ?? usable[0]
      agentChoice.value = def ? { provider: def.provider, modelId: def.modelId } : null
    }
  },
  { immediate: true },
)

function onAgentModelPicked(m: { provider: string; modelId: string }): void {
  pickAgentModel(m)
  // 跟着作品走：换机器 / 刷新后仍记得选的是哪个模型
  try { ctx.get('doc').updateNode(props.id, { data: { barModel: { provider: m.provider, modelId: m.modelId } } }) } catch { /* 节点已不在 */ }
}

const persistence = useBottomBarPersistence({
  ctx,
  props,
  currentId,
  values,
  storedActionId,
  showEditor,
  promptBinding,
  conversation: conversationMode,
  prompt,
  promptDoc,
})
const { persistValues, persistValuesSoon, flushPersistValues } = persistence
persistValuesSoonRef = persistValuesSoon

/*
 * 参数变化就安排落盘（400ms 防抖）。
 *
 * 之前这里只在「提示词变化」时保存（见 useBottomBarPrompt 的 persistValuesSoon 回调），
 * 于是**切动作 / 改参数都不落盘**：节点 data.barValues 永远停在上一次，
 * 重新选中节点时按旧值恢复 —— 表现就是「切到另一个动作，参数回到默认」，
 * 以及旧动作的 model 值（v2）串到新动作（候选只有 a/b/c）上、下拉显示空白
 * （用户 2026-11-09 截图）。
 *
 * 现在把 currentId / values 一起盯住：换动作与改值都写入，与提示词那条同一份防抖。
 */
watch(
  [currentId, values],
  () => persistValuesSoon(),
  { deep: true },
)

/**
 * 换模型必须**立刻**落盘（用户 2026-12-03 报「切回模型后提醒全没了」）。
 *
 * 根因：原来换模型也走 400ms 防抖。这一小段窗口里节点的 barValues 还是旧模型：
 * 连线（读 doc 判 caps）和参考卡片都按旧模型算，
 * 若这时点到别的节点、底栏重新挂载，还会从旧数据恢复成旧模型 —— 表现就是
 * 「刚切完提醒是对的，再切一下就全没了」，而且下拉显示的模型和实际判定对不上。
 *
 * 换模型是一次明确的选择，没有拖滑块的连续变化，不需要防抖。
 */
watch(currentId, () => flushPersistValues())

// —— 上游素材 / 卡片 ——
const materialApi = useBottomBarMaterials({ ctx, props, renderEdges, renderNodes })
const {
  refOrder,
  shownMaterials,
  videoThumbTick,
  videoProvider,
  videoThumbOf,
  cardImageOf,
  ensureFullVideoThumb,
  cards,
  editorResources,
  resolveResource,
} = materialApi

const editorComponentRef = ref<BottomBarEditorHandle | null>(null)
let openTagMenuRef: (item: import('@plume-canvas/editor').ResourceItem, anchor: { left: number; top: number; right: number; bottom: number }) => void = () => {}

const cardApi = useBottomBarCards({
  ctx,
  props,
  renderEdges,
  /** 当前模型收哪些素材：上传到参考格时按它拦（用户 2026-12-03） */
  accepts: computed(() => (currentAction.value as { accepts?: string[] } | undefined)?.accepts),
  refOrder,
  shownMaterials,
  cards,
  cardImageOf,
  videoThumbOf,
  ensureFullVideoThumb,
  videoThumbTick,
  editorComponentRef,
  prompt,
  promptDoc,
  persistValues,
  onPromptText: onPromptUpdate,
  onOpenTagMenu: (item, anchor) => openTagMenuRef(item, anchor),
})
const {
  promptChips,
  refTiles,
  loadingTiles,
  brokenTiles,
  clearBrokenTile,
  markBrokenTile,
  slotErrorOf,
  cardTooltip,
  openCard,
  dragging,
  onDragEndMark,
  onRemovePointerDown,
  onCardsClickCapture,
  onCardDblClick,
  onCardsKeydown,
  onReorderTiles,
  onAtPointerDown,
  onAtClick,
  markRefSlotsInPrompt,
  onPasteFiles,
  bindTileToNode,
  refreshSlotChips,
  slotsDropHot,
  onSlotDragOver,
  onSlotDragLeave,
  onSlotDrop,
  markDragEnd,
} = cardApi

const tagMenuView = ref<{ anchorEl: HTMLElement | null; focusSearch(): void } | null>(null)
const tagApi = useBottomBarTagMenu({
  ctx,
  props,
  shownMaterials,
  videoThumbTick,
  videoThumbOf,
  videoProvider,
  replaceChipWith: cardApi.replaceChipWith,
  getAnchorEl: () => tagMenuView.value?.anchorEl ?? null,
  focusSearch: () => tagMenuView.value?.focusSearch(),
  /** 菜单开着时别让编辑器再弹这颗标签的 hover 预览（用户 2026-11-25：两个浮层不能同时出现） */
  suppressEditorPreview: (chipId?: string) => editorComponentRef.value?.suppressResourcePreview?.(chipId),
})
openTagMenuRef = tagApi.openTagMenu
const {
  tagMenuOpen,
  tagMenuQuery,
  tagMenuChip,
  tagMenuAnchorShift,
  tagMenuPreviewEntry,
  tagMenuPreviewVisible,
  tagMenuPreviewBox,
  tagMenuPreviewPos,
  tagMenuRootStyle,
  tagMenuFlat,
  tagMenuSections,
  tagMenuActiveKind,
  tagMenuActiveItems,
  tagMenuFlatItems,
  tagMenuThumbOf,
  hoverTagMenuRow,
  leaveTagMenuRow,
  pickTagMenuNode,
  restoreEditingChip,
} = tagApi

// 菜单不管从哪条路关（点外 / Esc / 选中 / 失效），都把标签恢复成缩略图
watch(tagMenuOpen, (open) => { if (!open) restoreEditingChip() })

/**
 * 当前模型收哪些素材、每类最多几个（用户 2026-12-03）。
 *
 * 视频节点本身图片 / 视频 / 音频都能连，但模型未必都吃。
 * 已经连进来的不收素材要当着用户的面标出来，不能等点发送才被上游拒绝。
 */
const actionAccepts = computed(() => (currentAction.value as { accepts?: string[] } | undefined)?.accepts)
const maxRefs = computed(() => (currentAction.value as { maxRefs?: Record<string, number> } | undefined)?.maxRefs)

/**
 * 每张卡片的「为什么不能用」。
 *
 * 两种问题分开算：模型不吃这种素材（发不出去），或这类连多了（多出来的用不上）。
 * 判定本身在 refTileIssues.ts 里，纯函数，可单测。
 */
const tileIssueMap = computed(() => {
  const map = new Map<string, { level: string; text: string }>()
  const list = refTileIssues(refTiles.value, { accepts: actionAccepts.value, maxRefs: maxRefs.value })
  for (const one of list) map.set(one.key, { level: one.level, text: one.text })
  return map
})

/** 预览框下方那行说明用同一份判定，所以三处说的是同一句话 */
function previewIssueOf(tile: RefTile): { level: string; text: string } | undefined {
  return tileIssueMap.value.get(tile.key)
}

// —— 悬浮预览 ——
const previewApi = useBottomBarPreview({
  refTiles,
  cardImageOf,
  openFullscreen: (tile: RefTile) => openCard({
    id: tile.nodeId ?? tile.key,
    name: tile.label,
    kind: tile.kind ?? 'image',
    ...(tile.url ? { url: tile.url } : {}),
  }),
  issueOf: previewIssueOf,
})
const {
  previewPos,
  previewBox,
  livePreviewTile,
  previewIssue,
  schedulePreview,
  onPreviewMediaReady,
  cancelPreviewSchedule,
  schedulePreviewClose,
  cancelPreviewClose,
  closePreviewNow,
  openFullscreenFromPreview,
  toggleAudioPlay,
  stopPreviewAudio,
} = previewApi

// —— 参考选择态 ——
const referencing = ref(false)
function syncReference(): void {
  referencing.value = referenceActive() && referenceOwner() === props.id
}
syncReference()
watch(selectionEpoch, syncReference)
function toggleReference(): void {
  toggleReferenceMode(props.id)
  syncReference()
}

// —— 失效引用 ——
const invalidHint = computed(() => invalidRefHint(refTiles.value))
const invalidTiles = computed(() => refTiles.value.filter((t) => t.invalid))

/** 给底栏警告图标和发送按钮的一句话：先说发不出去的，再说用不上的 */
const unsupportedHint = computed(() => {
  const issues = [...tileIssueMap.value.values()].map((i) => ({
    level: i.level === 'error' ? ('error' as const) : ('warn' as const),
    text: i.text,
  }))
  return summarizeIssues(issues)
})

/**
 * 只有「真的发不出去」才挡住发送（用户 2026-12-03）。
 *
 * 两类阻挡：引用失效（标签指向的节点没了）、模型不吃这种素材（error）。
 * 数量超限（warn）不算：多出来的那段只是用不上，平台会自己裁，
 * 把它也算成阻挡会让整颗按钮变红、完全发不了，那是过度反应。
 */
const blockingIssueHint = computed(() => {
  const errors = [...tileIssueMap.value.values()].filter((i) => i.level === 'error')
  if (errors.length === 0) return ''
  return errors[0].text + (errors.length > 1 ? '（还有 ' + (errors.length - 1) + ' 处）' : '')
})
const blockHint = computed(() => invalidHint.value || blockingIssueHint.value)

async function clearInvalidRefs(): Promise<void> {
  const ids = invalidTiles.value.map((t) => t.key).filter(Boolean)
  if (ids.length === 0) return
  const feedback = ctx.get<FeedbackService>('feedback')
  const ok = feedback
    ? await feedback.confirm({
      title: '清理失效引用',
      description: '会从提示词里删除 ' + ids.length + ' 个失效引用（正文其它内容不动），继续？',
      confirmText: '删除',
      cancelText: '取消',
      tone: 'destructive',
    })
    : false
  if (!ok) return
  const removed = editorComponentRef.value?.removeRefChips?.(ids) === true
  if (!removed) return
  void nextTick().then(() => {
    const alive = new Set(promptChips.value.map((c) => c.id))
    const order = refOrder.value.filter((k) => alive.has(k))
    try {
      ctx.get('doc').updateNode(props.id, { data: { refOrder: order } })
    } catch { /* 节点已不在：忽略 */ }
    refreshSlotChips()
  })
}

const runState = computed(() => readRunState(props.data))
const running = computed(() => runState.value.status === 'running')
const canRun = computed(() => !running.value && !!currentAction.value && !blockHint.value)

// —— 折叠 / 提交 ——
const submitted = ref(false)
function resetSubmitted(): void {
  submitted.value = false
}
const barShown = computed(() =>
  resolveBottomBarShown({
    soleSelected: visible.value,
    hasActions: hasActions.value,
    // 用户口径（2026-11-07）：预设按钮在所有类型都显示；
    // 零动作节点（音频、删掉复制 / 删除后的文本）也要能出底栏。
    hasPresets: true,
    submitted: submitted.value,
  }),
)
if (typeof ctx.on === 'function') {
  const clickOff = ctx.on(RenderEvents.NodeClick, (p: { nodeId?: string }) => {
    if (p?.nodeId === props.id) resetSubmitted()
  })
  // 与既有行为一致：这个监听随组件生命周期存在，沿用本地保存的 disposer。
  onBeforeUnmount(() => clickOff.dispose())
}

async function onRun(): Promise<void> {
  // 文本走 Agent 的任务化对话：提交任务（带上选的模型），生成过程由后台写节点
  if (useAgentModelsEffective.value) {
    if (!agentChat.canSend()) return
    // 只把「你的问题」落盘：写 barPrompt（persistValues 在对话模式已经这么做）。
    // **不写 data.text** —— 那是节点正文 = 模型答案（用户 2026-11-10：
    // 发送后输入框不能被答案覆盖，占位符也不能和正文叠字）。
    persistValues()
    /**
     * **发请求之前**就把节点置成「加载中」（用户 2026-11-10：
     * 现在要等后台第一帧才算开始，中间一两秒画面上什么都没变）。
     * 用 updateNodeRuntime：进度帧不进撤销栈，与后台写的是同一把 key。
     */
    ctx.get('doc').updateNodeRuntime(props.id, {
      data: {
        text: '',
        runState: {
          status: 'running',
          progress: 0,
          message: '任务已提交，等待执行…',
          actionId: 'agent:chat',
          startedAt: Date.now(),
          stats: { chars: 0, tokens: 0 },
          // 对话任务支持取消（后台 agent-chat 声明了 cancel）：节点壳据此画按钮
          canCancel: true,
        },
      },
    })
    submitted.value = true
    const r = await sendAgentMessage()
    // 任务建成了就交给后台：加载态 / 完成 / 失败全由后台的 runState 帧驱动，
    // 不在这里 resetSubmitted —— 否则卡片还没进入加载态按钮就先解锁了（连点窗口）。
    // 只有下单失败才立即解锁并提示。
    if (!r.ok) {
      resetSubmitted()
      ctx.tryGet<NotifyContract>('notify')?.error(r.error)
    }
    return
  }
  /*
   * 按钮现在不再真禁用（为了能悬停看原因），所以这里必须自己拦：
   * 点下去给一句人话，而不是静默什么都不发生（用户 2026-12-03）。
   */
  if (!currentAction.value) return
  if (blockHint.value || !canRun.value) {
    const reason = blockHint.value
    const notify = ctx.tryGet<NotifyContract>('notify')
    if (reason) notify?.error(reason)
    return
  }
  if (submitted.value || running.value) return
  persistValues()
  if (promptBinding.value === 'text') ctx.get('doc').updateNode(props.id, { data: { text: prompt.value } })
  submitted.value = true
  await ctx.get<{ run(nodeId: string, actionId: string, input?: unknown): Promise<unknown> }>('nodeTask').run(props.id, currentAction.value.id, {
    prompts: promptSegmentsFromDoc(promptDoc.value, prompt.value),
    values: values.value,
    resources: toToolResources(shownMaterials.value),
  })
  resetSubmitted()
}

// —— 展开 / 设置 ——
const expanded = ref(false)

/**
 * 底栏根节点的 pointerdown：只拦画布拖拽，**不能拦住浮层的「点外关闭」**。
 *
 * 为什么不能写 `@pointerdown.stop`（用户 2026-11-09 截图）：
 * reka 的 DismissableLayer 在 **document** 上监听 pointerdown 来判断「点在外部」。
 * 之前这里无条件 stop，事件到这一层就断了，document 永远收不到 —— 于是：
 *   1. 点空白处关不掉；
 *   2. 再点同一个 trigger 关不掉（那次 pointerdown 被拦，reka 既没收到外部点击、
 *      也没走自己的 toggle）；
 *   3. 点左边的模型下拉时也不关（两个触发器都在这个节点里）。
 *
 * 需要的只是「别让画布开始拖拽」（CanvasFlow 在外层用 pointerdown 判断），
 * 所以改成按需 stop：有浮层开着就放行，平时照旧拦掉。
 */
function onRootPointerDown(e: PointerEvent): void {
  // 有浮层开着（底栏自己的下拉、参数面板、预设弹窗…）→ 放行，
  // 让 document 上的「点外关闭」判定能收到这一次点击。
  if (document.querySelector('[data-dismissable-layer]')) return
  e.stopPropagation()
}

/** 贴边收拢：只在收起态生效（展开是全屏 dialog，有自己的居中） */
const { shift: barShift } = useBarNudge({
  el: barEl,
  shown: barShown,
  paused: expanded,
})
function onExpandKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && expanded.value) {
    e.stopPropagation()
    expanded.value = false
  }
}
onMounted(() => window.addEventListener('keydown', onExpandKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onExpandKeydown, true))
const settingsOpen = ref(false)

// —— AI 按钮 ——
const aiApi = useBottomBarAiActions({
  ctx,
  props,
  nodeType,
  currentAction,
  promptBinding,
  conversation: conversationMode,
  prompt,
  // 目标画布 id：与 useAgentChat 同一口径，下单要显式给（多画布下不能靠 URL 猜）
  canvasId: currentCanvasId(),
})
const { aiRunningId, aiActiveId, aiPhase, aiEditorLocked, aiError, aiButtons, runAiAction } = aiApi
watch(
  () => aiApi.aiPreviewText.value,
  (next) => {
    if (typeof next === 'string') {
      aiPreviewText.value = next
      return
    }
    /**
     * 任务结束（成功或失败）：清掉临时预览，输入框回到节点里的权威文本。
     *
     * 成功时后台已把结果写进节点；失败时节点仍是原文 —— 预览不能把原文盖住，
     * 否则「输入框里还是半截流式内容」，用户会以为原文被替换了。
     */
    aiPreviewText.value = null
    prompt.value = initialPromptText(props.data, { preferBarPrompt: conversationMode.value })
  },
)
watch(
  () => aiPreviewText.value,
  (next) => {
    if (next !== null) prompt.value = next
  },
)

// —— 动作文案（参数下拉标题 / 发送按钮里的花费）——
//
// 用户 2026-11-17：「下拉里直接显示当前花费」「发送按钮做成图标+文本」。
// 文案由 provider 的 selectLabel / sendLabel 算，函数过不了 JSON，
// 所以这里只问后台要字符串；provider 没声明的动作一个请求都不发。
const actionLabelApi = useActionLabels({
  ctx,
  currentAction,
  paramDefs,
  values,
  summary: computed(() =>
    paramSummaryOf({ fields: paramDefs.value, values: values.value ?? {}, placeholder: '参数' }),
  ),
  resourceCounts: computed(() => countResourcesByKind(shownMaterials.value)),
  /*
   * 素材地址也一起上报（用户 2026-12-02）：后台读字节量宽高 / 时长，
   * token 计价的模型才能算准输入费用。拖入 / 移除素材时价格会跟着变。
   */
  resourceItems: computed(() => resourceItemsOf(shownMaterials.value)),
  /* 音频按字数 / 秒数报价：把输入框里的文字一起报上去 */
  promptText: computed(() => prompt.value ?? ''),
})
const { selectLabel: actionSelectLabel, sendLabel: actionSendLabel } = actionLabelApi

// —— 最左侧 @ 按钮 ——
function insertAt(): void {
  editorComponentRef.value?.insertText?.('@')
}

// —— 预设提示词（用户 2026-11-06） ——
/**
 * 把预设正文填进输入框。
 *
 * 输入框已有内容时**接在后面**，不覆盖用户正在写的东西：
 * 用户选预设多半是「先有这半句，再加一段固定要求」。
 * 走 editor 的 setText（按行拆段落），比 insertText 稳 —— 后者插不了换行。
 */
/**
 * 把预设正文放进输入框。
 *
 * mode（用户 2026-11-09）：'append' 接在现有内容后面（默认，保持旧行为）；
 * 'replace' 清空后只留这条预设。
 */
function applyPreset(content: string, mode: 'append' | 'replace' = 'append'): void {
  const editor = editorComponentRef.value
  if (mode === 'replace') {
    if (editor?.setText) {
      editor.setText(content)
      editor.focusEnd?.()
      return
    }
    onPromptUpdate(content)
    return
  }
  if (editor?.setText) {
    // 读编辑器里**实际**的正文，而不是组件状态：两者正常同步，但以输入框里看到的为准
    const current = (editor.exportText?.() ?? prompt.value).trim()
    editor.setText(current ? current.replace(/\s+$/, '') + '\n\n' + content : content)
    editor.focusEnd?.()
    return
  }
  // 编辑器还没挂上（极短的一瞬）：至少把正文写进状态，下次渲染会带上
  const next = prompt.value.trim() ? prompt.value.replace(/\s+$/, '') + '\n\n' + content : content
  onPromptUpdate(next)
}

/** 本节点当前可用的动作 id（预设判「禁用」用） */
const availableActionIds = computed(() => actions.value.map((a) => a.id))
/** 新建预设时能选的模型清单（名字 + 该模型自己的参数定义） */
const modelChoices = computed(() =>
  actions.value
    .filter((a) => (a.needsPrompt ?? false) || (a.fields?.length ?? 0) > 0)
    .map((a) => ({
      id: a.id,
      title: a.title,
      params: (a.fields ?? []) as ToolParamDef[],
      /** provider 的 icon 一路带到弹窗：那边的选择器也要长同一副样子 */
      icon: a.icon,
      types: a.types,
      templates: a.templates ?? [],
      /** provider 自带 HTML 参数面板（底栏「参数」下拉渲染的就是它）；弹窗复用同一份 */
      panelHtml: (a as { panelHtml?: string }).panelHtml ?? '',
    })),
)

/**
 * 应用「带模型 / 参数」的预设：先切到它的模型（若当前节点有这个模型），
 * 再把参数与提示词一起写进去 —— 用户点一条预设，期望的是「配置整个切过去」。
 */
function applyTypedPreset(preset: PromptPreset): void {
  if (preset.actionId && availableActionIds.value.includes(preset.actionId)) {
    selectAction(preset.actionId)
  }
  if (preset.values) {
    // 等切模型的默认值写完之后再覆盖，避免被 selectAction 重置掉
    void nextTick(() => onPanelValues({ ...preset.values }))
  }
  if (preset.content.trim()) applyPreset(preset.content, preset.applyMode ?? 'append')
}

// —— Ctrl 拖资源 ——
const ctrlApi = useCtrlResourceDrag({
  ctx,
  props,
  renderEdges,
  refTiles,
  barShown,
  barEl,
  /** 当前模型收哪些素材：拖到参考格时按它拦（用户 2026-12-03） */
  accepts: computed(() => (currentAction.value as { accepts?: string[] } | undefined)?.accepts),
  bindTileToNode,
  markDragEnd,
  cancelPreviewTimers: () => { cancelPreviewSchedule(); cancelPreviewClose() },
  stopPreviewAudio,
})

// —— 生命周期：保持原挂载/卸载职责（标签规格、Ctrl 拖拽、预览与选择态） ——
onMounted(() => {
  registerTagSpec(bottomBarTagSpecFor(() => shownMaterials.value))
  registerStartDragHandler(ctrlApi.startCtrlDrag)
})
onBeforeUnmount(() => {
  registerStartDragHandler(null)
  registerTagSpec(null)
  cancelPreviewSchedule()
  cancelPreviewClose()
  stopPreviewAudio()
  unifiedExitCtrlDragMode()
  exitReference()
  ctx.tryGet<{ notify(m: string, o?: object): unknown }>('canvas')?.notify('', { source: 'bottom-bar' })
  flushPersistValues()
})
</script>

<template>
  <Teleport to="body" :disabled="!expanded">
  <div
    v-if="barShown"
    class="nb-shell"
    :class="{ 'is-expanded': expanded }"
    :style="expanded ? { zIndex: 'var(--ui-layer-dialog, 100000)' } : undefined"
    @pointerdown.self="expanded = false"
  >
    <div
      ref="barEl"
      class="nb-root nodrag nopan"
      :class="{ 'is-expanded': expanded, 'is-ai-locking': aiEditorLocked }"
      :style="expanded ? expandedPanelStyle : [panelStyle, barShift ? { transform: 'translateX(' + barShift + 'px)' } : undefined]"
      :role="expanded ? 'dialog' : undefined"
      :aria-modal="expanded ? 'true' : undefined"
      data-testid="node-bottom-bar"
      @pointerdown="onRootPointerDown"
    >
      <BottomBarPills
        :expanded="expanded"
        :referencing="referencing"
        :card-count="cards.length"
        :invalid-count="invalidTiles.length"
        @toggle-reference="toggleReference"
        @mark="markRefSlotsInPrompt"
        @clear-invalid="clearInvalidRefs"
      />

            <Button variant="ghost" size="icon-sm"
              class="nb-expand nb-icon-btn"
              type="button"
              :aria-label="expanded ? '收起' : '展开'"
              :aria-expanded="expanded"
              @click.stop="expanded = !expanded"
            >
              <span aria-hidden="true" v-html="expanded ? ICON_COLLAPSE : ICON_EXPAND" />
            </Button>

      <BottomBarCardList
        :ref-tiles="refTiles"
        :loading-tiles="loadingTiles"
        :broken-tiles="brokenTiles"
        :dragging="dragging"
        :ctrl-dragging="!!ctrlApi.ctrlDrag()"
        :slots-drop-hot="slotsDropHot"
        :card-image-of="cardImageOf"
        :card-tooltip="cardTooltip"
        :slot-error-of="slotErrorOf"
        :tile-issue-map="tileIssueMap"
        @drag-end="onDragEndMark"
        @reorder="onReorderTiles"
        @drag-start="dragging = true"
        @click-capture="onCardsClickCapture"
        @keydown="onCardsKeydown"
        @preview-enter="schedulePreview"
        @preview-leave="cancelPreviewSchedule(); schedulePreviewClose()"
        @card-click="$event.pending ? $event : undefined"
        @card-dbl-click="onCardDblClick"
        @slot-drag-over="onSlotDragOver"
        @slot-drag-leave="onSlotDragLeave"
        @slot-drop="onSlotDrop"
        @clear-broken="clearBrokenTile"
        @mark-broken="markBrokenTile"
        @audio-play="toggleAudioPlay"
        @at-pointer-down="onAtPointerDown"
        @at-click="onAtClick"
        @remove-pointer-down="onRemovePointerDown"
      />

      <BottomBarHoverPreview
        :live-preview-tile="livePreviewTile"
        :preview-pos="previewPos"
        :preview-box="previewBox"
        :card-image-of="cardImageOf"
        :preview-issue="previewIssue"
        @enter="cancelPreviewClose"
        @leave="schedulePreviewClose"
        @media-ready="onPreviewMediaReady"
        @open-fullscreen="openFullscreenFromPreview"
      />

      <component :is="(currentAction as any).panel" v-if="currentAction?.panel" :id="props.id" :data="props.data" />

      <!-- 没有输入框的动作：HTML 面板直接占输入框那一行（用户口径：面板就渲染在输入框位置） -->
      <HtmlPanelFrame
        v-if="useHtmlPanel && !showEditor"
        :html="panelHtml"
        :values="values"
        :params="paramDefs"
        :action-id="currentId"
        :model="currentActionLabel"
        :node-type="nodeType"
        :disabled="running"
        :theme="htmlPanelTheme"
        :max-height="240"
        class="nb-panel-inline"
        @set-values="onPanelValues"
        @run="onRun"
        @notify="onPanelNotify"
      />

      <BottomBarPromptEditor
        v-if="showPromptEditor"
        :prompt="prompt"
        :prompt-doc="promptDoc"
        :editor-style="editorStyle"
        :ai-phase="aiPhase"
        :ai-editor-locked="aiEditorLocked"
        :editor-resources="editorResources"
        :resolve-resource="resolveResource"
        :on-paste-files="onPasteFiles"
        @update="onPromptUpdate"
        @update-prompt-doc="promptDoc = $event"
        @ready="editorComponentRef = $event"
      >
        <template #tag-menu>
          <BottomBarTagMenu
            ref="tagMenuView"
            :open="tagMenuOpen"
            :anchor-style="tagMenuRootStyle"
            :query="tagMenuQuery"
            :chip="tagMenuChip"
            :flat="tagMenuFlat"
            :flat-items="tagMenuFlatItems"
            :sections="tagMenuSections"
            :active-kind="tagMenuActiveKind"
            :active-items="tagMenuActiveItems"
            :thumb-of="tagMenuThumbOf"
            @update:open="tagMenuOpen = $event"
            @update:query="tagMenuQuery = $event"
            @update:active-kind="tagMenuActiveKind = $event"
            @row-enter="hoverTagMenuRow"
            @row-leave="leaveTagMenuRow"
            @pick="pickTagMenuNode"
          />
        </template>
      </BottomBarPromptEditor>

      <BottomBarTagPreview
        :open="tagMenuOpen"
        :entry="tagMenuPreviewEntry"
        :visible="tagMenuPreviewVisible"
        :pos="tagMenuPreviewPos"
        :box="tagMenuPreviewBox"
      />

      <BottomBarActions
        :id="props.id"
        :current-id="currentId"
        :current-action-label="currentActionLabel"
        :current-action-source="currentActionSource"
        :current-model-icon="currentModelIcon"
        :running="running"
        :param-defs="paramDefs"
        :hide-params="useHtmlPanel"
        :panel-html="useHtmlPanel && showEditor ? panelHtml : ''"
        :panel-theme="htmlPanelTheme"
        :values="values"
        :ai-buttons="aiButtons"
        :ai-running-id="aiRunningId"
        :ai-active-id="aiActiveId"
        :ai-error="aiError"
        :show-editor="showPromptEditor"
        :char-count="charCount"
        :char-limit="CHAR_LIMIT"
        :invalid-hint="invalidHint"
        :unsupported-hint="unsupportedHint"
        :blocking-hint="blockHint"
        :can-run="useAgentModelsEffective ? Boolean(agentChoice) : canRun"
        :submitted="submitted"
        :current-action-title="currentAction?.title ?? ''"
        :icon-warn="ICON_WARN"
        :icon-send="ICON_SEND"
        :param-label="actionSelectLabel"
        :send-label="actionSendLabel"
        :ai-visible-count="metrics.aiVisibleCount"
        :action-options="actionOptions"
        :has-model-picker="useAgentModelsEffective || choicePickerAvailable"
        @action-picked="onActionPicked"
        @field-change="onFieldChange"
        @panel-values="onPanelValues"
        @panel-notify="onPanelNotify"
        @ai-click="runAiAction"
        @insert-at="insertAt"
        @run="onRun"
      >
        <template #model-picker>
          <BottomBarModelPicker
            v-if="useAgentModelsEffective"
            :models="agentChat.availableModels()"
            :model="agentChoice"
            :disabled="running"
            @pick="onAgentModelPicked"
          />
          <!-- 图片 / 视频：同一套卡片 + 分栏面板，但选的是生成动作（带参数） -->
          <BottomBarChoicePicker
            v-if="!useAgentModelsEffective && choicePickerAvailable"
            :options="actionChoices"
            :current-id="currentId"
            :accounts="currentActionAccounts"
            :account-id="currentAccountId"
            :default-account="currentActionDefaultAccount"
            @pick-account="onAccountPicked"
            :current-label="currentActionLabel"
            :current-source="currentActionSource"
            :current-model-icon="currentModelIcon"
            :disabled="running"
            @pick="onActionPicked"
          />
        </template>
        <template #presets>
          <BottomBarPresets
            :disabled="aiEditorLocked"
            :node-type="nodeType"
            :has-target="showPromptEditor"
            :available-ids="availableActionIds"
            :model-choices="modelChoices"
            :current-id="currentId"
            @apply="applyPreset"
            @apply-preset="applyTypedPreset"
          />
        </template>
      </BottomBarActions>

      <BottomBarSettingsPanel :settings-open="settingsOpen" />
    </div>
  </div>
  </Teleport>
</template>
