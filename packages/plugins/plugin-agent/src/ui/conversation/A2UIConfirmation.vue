<script setup lang="ts">
/**
 * A2UIConfirmation —— ask / 普通工具 / 生成工具共用的审批卡。
 *
 * 字段来源统一成三档：
 * - ask：工具参数里的 fields；
 * - generation：/api/actions 的动作 fields；
 * - generic：SDK 缓存的 MCP inputSchema。
 *
 * 复杂 schema 退回 JSON 编辑器，确认后仍走同一条“改参数再放行”的通道。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import { withAdminToken } from '@plume-canvas/plugin-sdk'
import { RefreshCw, X } from 'lucide-vue-next'
import type { ApprovalCard } from '../../model/sessionModel.js'
import {
  actionToFields,
  askFieldsToParams,
  generationEditArgs,
  mergeApprovalFields,
  schemaToFields,
} from '../../model/approvalUi.js'
import {
  actionById,
  defaultValuesOfAction,
  loadCanvasNodeKind,
  loadGenerationActions,
  loadGenerationDefaults,
  loadGenerationLabels,
  type GenerationActionView,
} from '../../model/generationActions.js'
import HtmlCardFrame from '../render/HtmlCardFrame.vue'
import { BUILTIN_GENERATION_TOOL, specMatchesSchema } from '../../model/a2ui.js'
import {
  emptyGenerationDefaults,
  defaultActionFor,
  valuesForAction,
  type GenerationDefaults,
  type GenerationKind,
} from '../../model/generationDefaults.js'

const props = defineProps<{ approval: ApprovalCard }>()
const emit = defineEmits<{
  decide: [decision: 'allow' | 'deny', editedArguments?: string]
}>()

const Button = useUiComponent('Button')
const Badge = useUiComponent('Badge')
/** 参数面板本体：直接铺进卡片，不再套「参数」二级下拉（用户口径 2026-12-11） */
const ToolParamPanel = useUiComponent('toolParamGroupPanel')
/** 全屏预览：参考图缩略图点开走主题注册的 MediaViewer（与对话里看大图同一件） */
const MediaViewer = useUiComponent('mediaViewer')

interface AskArgs {
  title?: string
  description?: string
  fields?: Array<Record<string, unknown>>
  values?: Record<string, unknown>
  submitLabel?: string
  cancelLabel?: string
  text?: string
  cancelled?: boolean
}

const parsed = computed<AskArgs>(() => {
  try {
    const raw = JSON.parse(props.approval.arguments || '{}')
    return raw && typeof raw === 'object' ? (raw as AskArgs) : {}
  } catch {
    return {}
  }
})

const mode = computed<'ask' | 'generation' | 'generic'>(() =>
  props.approval.kind === 'ask'
    ? 'ask'
    : props.approval.kind === 'generation'
      ? 'generation'
      : 'generic',
)

const askFields = computed(() =>
  askFieldsToParams(
    Array.isArray(parsed.value.fields)
      ? (parsed.value.fields as Array<Record<string, unknown>>)
      : [],
  ),
)
const genericForm = computed(() => schemaToFields(props.approval.schema))
const saved = computed(() => props.approval.ui)
const isBuiltinGeneration = computed(() =>
  mode.value === 'generation' &&
  saved.value?.toolName === BUILTIN_GENERATION_TOOL,
)
const savedStale = computed(() =>
  Boolean(
    saved.value &&
    !isBuiltinGeneration.value &&
    props.approval.schema &&
    !specMatchesSchema(saved.value, props.approval.schema),
  ),
)
const savedComponent = computed(() =>
  saved.value?.kind === 'component' && !savedStale.value ? saved.value : undefined,
)
const savedHtml = computed(() =>
  saved.value?.kind === 'html' && saved.value.html && !savedStale.value ? saved.value.html : '',
)

const actions = ref<GenerationActionView[]>([])
const generationDefaults = ref<GenerationDefaults>(emptyGenerationDefaults())
const actionsLoaded = ref(false)
const actionId = ref('')
const prompt = ref('')
const priceText = ref('')
let priceTimer: ReturnType<typeof setTimeout> | undefined

/**
 * 参考素材（用户口径 2026-12-11）：
 *
 * - 画布上的入边节点 = 这次生成会用的参考图（与 MCP 端 collectReferenceResources 同一口径）；
 * - 卡片里可以**临时**删掉某张、或临时上传一张新的 —— 都只改这次请求，
 *   不动画布节点和连线（用户原话：作为临时的使用，不修改画布的任何内容）。
 */
type RefKind = 'image' | 'video' | 'audio' | 'text'
interface RefItem {
  /** 稳定 key：画布节点用 node:<id>，临时上传用 temp:<n> */
  key: string
  nodeId?: string
  kind: RefKind
  name: string
  url?: string
  text?: string
}
const canvasRefs = ref<RefItem[]>([])
const hiddenRefNodeIds = ref<string[]>([])
const tempRefs = ref<RefItem[]>([])
const refsLoaded = ref(false)
const refBusy = ref(false)
const refError = ref('')
const refFileInput = ref<HTMLInputElement | null>(null)
/** 正在替换哪一条（空 = 新增） */
const replaceTarget = ref<RefItem | null>(null)
/** 预览（MediaViewer） */
const previewUrl = ref<string | null>(null)
const previewKind = ref<RefKind>('image')

/** 用户有没有动过参考图（删过入边 / 传过临时图）——决定提交时要不要带这两个字段 */
const refsTouched = ref(false)

const visibleRefs = computed(() => [
  ...canvasRefs.value.filter((item) => !item.nodeId || !hiddenRefNodeIds.value.includes(item.nodeId)),
  ...tempRefs.value,
])
const previewItem = computed(() =>
  previewUrl.value
    ? {
        name: previewKind.value === 'image' ? '参考图' : previewKind.value === 'video' ? '参考视频' : '参考音频',
        kind: previewKind.value,
        url: previewUrl.value,
      }
    : null,
)

const canvasIdOf = computed(() => {
  const args = parsed.value as Record<string, unknown>
  return typeof args.canvasId === 'string' && args.canvasId
    ? args.canvasId
    : typeof args.canvas_id === 'string' && args.canvas_id
      ? args.canvas_id
      : 'default'
})
const targetNodeIdOf = computed(() => {
  const args = parsed.value as Record<string, unknown>
  return typeof args.nodeId === 'string' ? args.nodeId : typeof args.node_id === 'string' ? args.node_id : ''
})

const currentAction = computed(() =>
  mode.value === 'generation' ? actionById(actions.value, actionId.value) : undefined,
)
const generationFields = computed(() =>
  currentAction.value ? actionToFields(currentAction.value) : [],
)

const fields = computed(() => {
  if (mode.value === 'ask') return askFields.value
  if (mode.value === 'generation') return generationFields.value
  if (savedComponent.value?.fields?.length) return savedComponent.value.fields
  return genericForm.value.fields
})

const useJson = computed(() => {
  if (mode.value === 'ask') return false
  if (mode.value === 'generation') return actionsLoaded.value && !currentAction.value
  if (savedHtml.value) return false
  if (savedComponent.value) return savedComponent.value.fallbackJson === true
  return genericForm.value.unsupported
})

const title = computed(() => {
  if (parsed.value.title) return parsed.value.title
  if (saved.value?.title) return saved.value.title
  if (mode.value === 'generation') return '确认生成参数'
  if (mode.value === 'generic') {
    const short = props.approval.toolName.replace(/^mcp__[A-Za-z0-9_-]+__/, '')
    return '确认执行 ' + short
  }
  return '需要你的确认'
})

const description = computed(() => {
  if (parsed.value.description) return parsed.value.description
  if (saved.value?.description) return saved.value.description
  if (savedHtml.value) return ''
  if (mode.value === 'generation') return '生成会消耗额度。可以先换模型、改参数，确认后再执行。'
  if (mode.value === 'generic') return '这个工具在审批清单里；检查参数后再放行。'
  return ''
})

const values = ref<Record<string, unknown>>({})
const text = ref('')
const jsonText = ref('')
const jsonError = ref('')
const htmlReady = ref(false)

function defaultsOf(list: Array<{ key: string; default?: unknown }>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of list) {
    if (field.default !== undefined) out[field.key] = field.default
  }
  return out
}

function valuesFromArgs(list: Array<{ key: string }>, args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of list) {
    if (Object.prototype.hasOwnProperty.call(args, field.key)) out[field.key] = args[field.key]
  }
  const nested = args.values
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    for (const field of list) {
      if (Object.prototype.hasOwnProperty.call(nested, field.key)) {
        out[field.key] = (nested as Record<string, unknown>)[field.key]
      }
    }
  }
  return out
}

function resetValues(): void {
  const args = parsed.value as Record<string, unknown>
  if (mode.value === 'ask') {
    values.value = { ...defaultsOf(askFields.value), ...(parsed.value.values ?? {}) }
    text.value = typeof parsed.value.values?.text === 'string'
      ? parsed.value.values.text
      : typeof parsed.value.text === 'string'
        ? parsed.value.text
        : ''
    return
  }
  if (mode.value === 'generation') {
    const action = currentAction.value
    const next = action ? { ...defaultValuesOfAction(action), ...valuesFromArgs(generationFields.value, args) } : {}
    values.value = next
    actionId.value = typeof args.actionId === 'string' ? args.actionId : actionId.value
    prompt.value = typeof args.prompt === 'string' ? args.prompt : ''
    jsonText.value = prettyJson(args)
    return
  }
  if (savedHtml.value) {
    const nested = typeof args.values === 'object' && args.values && !Array.isArray(args.values)
      ? (args.values as Record<string, unknown>)
      : {}
    values.value = { ...args, ...nested }
    jsonText.value = prettyJson(args)
    htmlReady.value = false
    return
  }
  values.value = { ...defaultsOf(genericForm.value.fields), ...valuesFromArgs(genericForm.value.fields, args) }
  jsonText.value = prettyJson(args)
}

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return '{}'
  }
}

function onFieldChange(key: string, value: string | number | boolean): void {
  values.value = { ...values.value, [key]: value }
}

function onHtmlValues(next: Record<string, unknown>): void {
  values.value = { ...values.value, ...next }
}

function nextAskArgs(): AskArgs {
  return {
    ...parsed.value,
    values: askFields.value.length ? { ...values.value } : { text: text.value },
  }
}

function parsedJsonArguments(): string | undefined {
  try {
    const value = JSON.parse(jsonText.value || '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('必须是 JSON 对象')
    jsonError.value = ''
    return JSON.stringify(value)
  } catch (err) {
    jsonError.value = err instanceof Error ? err.message : String(err)
    return undefined
  }
}

function confirm(): void {
  if (mode.value === 'ask') {
    emit('decide', 'allow', JSON.stringify(nextAskArgs()))
    return
  }
  if (savedHtml.value) {
    emit('decide', 'allow', mergeApprovalFields(props.approval.arguments, { ...values.value }))
    return
  }
  if (useJson.value) {
    const next = parsedJsonArguments()
    if (next) emit('decide', 'allow', next)
    return
  }
  if (mode.value === 'generation') {
    emit('decide', 'allow', generationEditArgs(props.approval.arguments, {
      actionId: actionId.value,
      prompt: prompt.value,
      values: { ...values.value },
      // 参考图的增删只在卡片里做了时才写回（没动过就不带这两个字段）
      ...(refsTouched.value
        ? {
            referenceResources: tempRefs.value.map((r) => ({
              kind: r.kind,
              ...(r.name ? { name: r.name } : {}),
              ...(r.url ? { url: r.url } : {}),
              ...(r.text && !r.url ? { value: r.text } : {}),
            })),
            excludeReferenceNodeIds: hiddenRefNodeIds.value,
          }
        : {}),
    }))
    return
  }
  emit('decide', 'allow', mergeApprovalFields(props.approval.arguments, { ...values.value }))
}

function cancel(): void {
  // ask 的取消是结构化结果；生成 / 普通工具取消就是拒绝执行。
  if (mode.value === 'ask') {
    emit('decide', 'allow', JSON.stringify({ ...nextAskArgs(), cancelled: true }))
    return
  }
  emit('decide', 'deny')
}

function schedulePrice(): void {
  if (mode.value !== 'generation' || !currentAction.value) {
    priceText.value = ''
    return
  }
  if (priceTimer) clearTimeout(priceTimer)
  priceTimer = setTimeout(async () => {
    const label = await loadGenerationLabels({
      actionId: actionId.value,
      values: values.value,
      ...(prompt.value.trim() ? { promptText: prompt.value } : {}),
    })
    priceText.value = label.sendLabel || label.selectLabel || ''
  }, 220)
}

function nodeKindOf(type: unknown): RefKind {
  return type === 'video' ? 'video' : type === 'audio' ? 'audio' : type === 'image' ? 'image' : 'text'
}

/**
 * 读画布上的入边参考素材（与 MCP 端 collectReferenceResources 同一口径）：
 * target = 目标节点的边，其 source 节点的 data.url / data.resourceId 就是素材地址。
 * 读失败不挡审批卡：参考图区显示「没读到」提示，用户仍能临时上传。
 */
async function loadCanvasRefs(): Promise<void> {
  const nodeId = targetNodeIdOf.value
  if (!nodeId) return
  const canvasId = canvasIdOf.value
  refsLoaded.value = false
  refError.value = ''
  try {
    const res = await fetch('/api/canvases/' + encodeURIComponent(canvasId), {
      headers: withAdminToken({ accept: 'application/json' }),
    })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const body = (await res.json()) as Record<string, unknown>
    const nodes = Array.isArray(body.nodes) ? body.nodes : []
    const edges = Array.isArray(body.edges) ? body.edges : []
    const byId = new Map(
      nodes
        .filter((n): n is Record<string, unknown> => !!n && typeof n === 'object')
        .map((n) => [String(n.id), n]),
    )
    const out: RefItem[] = []
    for (const edge of edges) {
      if (!edge || typeof edge !== 'object') continue
      if (String(edge.target) !== nodeId) continue
      const node = byId.get(String(edge.source))
      if (!node) continue
      const data = (node.data && typeof node.data === 'object' ? (node.data as Record<string, unknown>) : {})
      const kind = nodeKindOf(node.type)
      const rawUrl = data.url
      const resourceId = data.resourceId
      const url =
        typeof rawUrl === 'string' && rawUrl
          ? rawUrl
          : typeof resourceId === 'string' && resourceId
            ? '/api/canvases/' + canvasId + '/resources/' + resourceId.replace(/^[^/]+\//, '')
            : undefined
      const text = kind === 'text' && typeof data.text === 'string' ? data.text : undefined
      const label = typeof data.label === 'string' && data.label.trim() ? data.label : undefined
      if (!url && !text) continue
      out.push({
        key: 'node:' + node.id,
        nodeId: node.id,
        kind,
        name: label || (kind === 'video' ? '视频' : kind === 'audio' ? '音频' : kind === 'image' ? '图片' : '文本'),
        ...(url ? { url } : {}),
        ...(text && !url ? { text } : {}),
      })
    }
    canvasRefs.value = out
    refsLoaded.value = true
  } catch (err) {
    refError.value = err instanceof Error ? err.message : String(err)
    canvasRefs.value = []
    refsLoaded.value = true
  }
}

function removeRef(item: RefItem): void {
  if (item.nodeId) hiddenRefNodeIds.value = [...hiddenRefNodeIds.value.filter((id) => id !== item.nodeId), item.nodeId]
  else tempRefs.value = tempRefs.value.filter((r) => r.key !== item.key)
  refsTouched.value = true
}

function openReplace(item: RefItem): void {
  replaceTarget.value = item
  refFileInput.value?.click()
}

function openAdd(): void {
  replaceTarget.value = null
  refFileInput.value?.click()
}

function previewRef(item: RefItem): void {
  if (!item.url) return
  previewKind.value = item.kind
  previewUrl.value = item.url
}

function closePreview(): void {
  previewUrl.value = null
}

/**
 * 临时上传参考图：字节直接 POST 到画布 resources（与 MCP resource_upload 同一条通道）。
 * 拿到的**同源 URL**只写进这次请求的参数里 —— 不建节点、不连线、不动画布。
 */
async function onRefFilesPicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = (input.files ?? [])[0]
  input.value = ''
  if (!file) return
  const target = replaceTarget.value
  if (target?.nodeId) hiddenRefNodeIds.value = [...hiddenRefNodeIds.value.filter((id) => id !== target.nodeId), target.nodeId]
  const ext = '.' + file.name.split('.').pop()!.replace(/[^A-Za-z0-9]/g, '').toLowerCase()
  refBusy.value = true
  refError.value = ''
  try {
    const res = await fetch(
      '/api/canvases/' + encodeURIComponent(canvasIdOf.value) + '/resources?name=' + encodeURIComponent(file.name),
      {
        method: 'POST',
        headers: withAdminToken({ 'content-type': 'application/octet-stream', accept: 'application/json' }),
        body: file,
      },
    )
    if (!res.ok) {
      const msg = await res.text().catch(() => 'HTTP ' + res.status)
      throw new Error(msg || 'HTTP ' + res.status)
    }
    const body = (await res.json()) as Record<string, unknown>
    const url = typeof body.url === 'string' ? body.url : undefined
    if (!url) throw new Error('上传后没有返回地址')
    const item: RefItem = {
      key: 'temp:' + Date.now() + ':' + Math.random().toString(36).slice(2, 6),
      kind: 'image',
      name: file.name,
      url,
    }
    if (target?.nodeId) {
      canvasRefs.value = canvasRefs.value.map((r) => (r.nodeId === target.nodeId ? { ...r, url } : r))
    } else {
      tempRefs.value = [...tempRefs.value, item]
    }
    replaceTarget.value = null
    refsTouched.value = true
  } catch (err) {
    refError.value = err instanceof Error ? err.message : String(err)
  } finally {
    refBusy.value = false
  }
}

watch(
  () => props.approval.id,
  () => {
    const args = parsed.value as Record<string, unknown>
    actionId.value = typeof args.actionId === 'string' ? args.actionId : ''
    canvasRefs.value = []
    hiddenRefNodeIds.value = []
    tempRefs.value = []
    refsTouched.value = false
    refError.value = ''
    previewUrl.value = null
    resetValues()
    schedulePrice()
    if (mode.value === 'generation') void loadCanvasRefs()
  },
  { immediate: true },
)

watch(
  () => values.value,
  () => {
    if (mode.value === 'generation') schedulePrice()
  },
  { deep: true },
)
watch(prompt, () => {
  if (mode.value === 'generation') schedulePrice()
})

onMounted(async () => {
  if (mode.value !== 'generation') return
  const [list, defaults] = await Promise.all([loadGenerationActions(), loadGenerationDefaults()])
  actions.value = list
  generationDefaults.value = defaults
  actionsLoaded.value = true
  const args = parsed.value as Record<string, unknown>
  const canvasId = typeof args.canvasId === 'string' && args.canvasId ? args.canvasId : 'default'
  const nodeId = typeof args.nodeId === 'string' ? args.nodeId : ''
  const kind = !actionId.value && nodeId ? await loadCanvasNodeKind(canvasId, nodeId) : undefined
  if (!actionId.value) {
    const fallback = defaultActionFor(defaults, kind)
    if (fallback) actionId.value = fallback
  }
  if (!actionId.value && actions.value.length === 1) actionId.value = actions.value[0]!.id
  const wanted = typeof args.values === 'object' && args.values && !Array.isArray(args.values)
    ? (args.values as Record<string, unknown>)
    : {}
  const action = currentAction.value
  if (action) {
    const defaults = defaultValuesOfAction(action)
    values.value = {
      ...defaults,
      ...valuesForAction(generationDefaults.value, action.nodeTypes?.[0] as GenerationKind | undefined, action.id),
      ...valuesFromArgs(generationFields.value, { ...args, values: wanted }),
    }
  }
  schedulePrice()
})

const choiceItems = computed(() => choiceItemsFromActions(actions.value))
</script>

<template>
  <div class="ac-a2ui" role="group" aria-label="AI 需要你的确认">
    <div class="ac-a2ui-head">
      <div class="ac-a2ui-title-row">
        <p class="ac-a2ui-title">{{ title }}</p>
        <Badge v-if="mode === 'generation'" variant="secondary">会消耗额度</Badge>
      </div>
      <p v-if="description" class="ac-a2ui-desc">{{ description }}</p>
      <p v-if="savedStale" class="ac-a2ui-warning" role="status">
        A2UI 已过期：工具参数定义变了，请到设置里的「A2UI 工具」重新生成。
      </p>
    </div>

    <!--
      生成：模型**只读**。

      actionId 是 AI 在生成时已经指定的模型：换模型会让它给的提示词与参数失效，
      所以这里只展示当前用哪个模型，只允许改参数（用户口径 2026-12-11）。
    -->
    <div v-if="mode === 'generation'" class="ac-a2ui-generation">
      <div class="ac-a2ui-model-row">
        <span class="ac-a2ui-label">模型</span>
        <span class="ac-a2ui-model-readonly" :title="actionId">{{ currentAction?.title || actionId || '未知模型' }}</span>
      </div>

      <label class="ac-a2ui-field">
        <span class="ac-a2ui-label">提示词</span>
        <textarea v-model="prompt" class="ac-a2ui-textarea" rows="3" aria-label="生成提示词" placeholder="生成时使用的提示词" />
      </label>

      <!-- 参考图：入边素材缩略图 + 临时替换 / 删除（只改这次请求，不动画布） -->
      <div v-if="visibleRefs.length" class="ac-a2ui-refs">
        <div class="ac-a2ui-refs-head">
          <span class="ac-a2ui-label">参考图</span>
          <Button variant="outline" size="xs" :disabled="refBusy" @click="openAdd">
            + 临时添加
          </Button>
        </div>
        <div class="ac-a2ui-ref-list">
          <!-- 卡片：点卡片本体全屏预览；右上角 hover 显示关闭（删除）、右下角 hover 显示替换 -->
          <div v-for="item in visibleRefs" :key="item.key" class="ac-a2ui-ref" @click="previewRef(item)">
            <img
              v-if="item.url"
              :src="item.url"
              class="ac-a2ui-ref-thumb"
              :alt="item.name"
              :title="item.name"
            />
            <span v-else class="ac-a2ui-ref-text">{{ item.name }}</span>
            <div class="ac-a2ui-ref-name">{{ item.name }}</div>
            <button type="button" class="ac-a2ui-ref-close" aria-label="删除参考图" @click.stop="removeRef(item)">
              <X :size="13" :stroke-width="2.4" />
            </button>
            <button type="button" class="ac-a2ui-ref-replace" aria-label="替换参考图" @click.stop="openReplace(item)">
              <RefreshCw :size="13" :stroke-width="2.4" />
            </button>
          </div>
        </div>
      </div>
      <p v-if="refError" class="ac-a2ui-error" role="alert">{{ refError }}</p>
    </div>

    <ToolParamPanel
      v-if="!savedHtml && !useJson && fields.length"
      :params="fields as never"
      :values="values"
      :id-prefix="'a2ui-' + approval.id"
      @change="onFieldChange"
    />

    <HtmlCardFrame
      v-if="savedHtml"
      :html="savedHtml"
      :title="saved?.title || 'A2UI 界面'"
      :values="values"
      :params="fields as unknown as Array<Record<string, unknown>>"
      @ready="htmlReady = true"
      @set-values="onHtmlValues"
    />

    <textarea
      v-else-if="useJson"
      v-model="jsonText"
      class="ac-a2ui-json"
      rows="10"
      spellcheck="false"
      aria-label="工具参数 JSON"
    />
    <p v-if="jsonError" class="ac-a2ui-error" role="alert">{{ jsonError }}</p>
    <p v-if="mode === 'generation' && actionsLoaded && !actions.length" class="ac-a2ui-empty">
      没有读到生成动作清单，可以直接编辑上面的 JSON。
    </p>

    <textarea
      v-if="mode === 'ask' && !fields.length"
      v-model="text"
      class="ac-a2ui-textarea"
      rows="3"
      aria-label="输入内容"
      placeholder="在这里输入…"
    />

    <div class="ac-a2ui-foot">
      <Button variant="outline" size="sm" @click="cancel">
        {{ saved?.cancelLabel || parsed.cancelLabel || '取消' }}
      </Button>
      <Button size="sm" :disabled="Boolean(jsonError) || (Boolean(savedHtml) && !htmlReady)" @click="confirm">
        <span>{{ saved?.submitLabel || parsed.submitLabel || (mode === 'generation' ? '确认生成' : '确认') }}</span>
        <span v-if="mode === 'generation' && priceText" class="ac-a2ui-price">{{ priceText }}</span>
      </Button>
    </div>
  </div>

    <!-- 参考图临时上传（只改这次请求，不建节点、不连线） -->
    <input
      ref="refFileInput"
      type="file"
      accept="image/*"
      hidden
      @change="onRefFilesPicked"
    />

    <!-- 参考图全屏预览：主题注册的 MediaViewer（与对话里看大图同一件） -->
    <MediaViewer :item="previewItem" @close="closePreview" />
</template>

<style scoped>
.ac-a2ui {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 4px 0 10px;
  padding: 12px;
  border: 1px solid var(--ui-line, #363636);
  border-radius: 10px;
  background: var(--ui-panel, rgb(255 255 255 / 0.03));
}

.ac-a2ui-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ac-a2ui-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ac-a2ui-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-ink, #f7f7f7);
}

.ac-a2ui-desc {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--ui-ink-dim, #919191);
}

.ac-a2ui-warning {
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--ui-warn, #e3a25f);
}

.ac-a2ui-generation {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ac-a2ui-model-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ac-a2ui-label {
  flex: none;
  font-size: 12px;
  color: var(--ui-ink-dim, #919191);
}

.ac-a2ui-model-readonly {
  min-width: 0;
  padding: 6px 9px;
  border: 1px solid var(--ui-line, #363636);
  border-radius: 8px;
  background: var(--ui-panel-soft, rgb(255 255 255 / 0.04));
  color: var(--ui-ink, #f7f7f7);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 价格放在确认按钮文字右侧（用户口径 2026-12-11），不再是模型行里的独立一格 */
.ac-a2ui-foot .ac-a2ui-price {
  margin-left: 6px;
  font-size: 12px;
  font-weight: 400;
  color: var(--ui-accent, #8ab4f8);
}

/* —— 参考图 —— 缩略图 + 名称 + 预览 / 替换 / 删除 */
.ac-a2ui-refs {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ac-a2ui-refs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ac-a2ui-ref-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.ac-a2ui-ref {
  width: 116px;
  position: relative;
  cursor: pointer;
}
.ac-a2ui-ref-thumb {
  display: block;
  width: 100%;
  height: 76px;
  object-fit: cover;
  border: 1px solid var(--ui-line, #363636);
  border-radius: 8px;
  background: var(--ui-code-bg, rgb(0 0 0 / 0.2));
}
.ac-a2ui-ref-text {
  display: block;
  min-height: 76px;
  padding: 8px;
  border: 1px solid var(--ui-line, #363636);
  border-radius: 8px;
  background: var(--ui-panel-soft, rgb(255 255 255 / 0.04));
  font-size: 11px;
  color: var(--ui-ink-dim, #919191);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
}
.ac-a2ui-ref-name {
  margin-top: 4px;
  font-size: 11px;
  color: var(--ui-ink-dim, #919191);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 右上角关闭 / 右下角替换：默认隐藏，hover 卡片时浮出 */
.ac-a2ui-ref-close,
.ac-a2ui-ref-replace {
  position: absolute;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--ui-line, #363636);
  border-radius: 6px;
  background: rgb(0 0 0 / 0.6);
  color: var(--ui-ink, #f7f7f7);
  opacity: 0;
  transition: opacity 0.15s ease;
  cursor: pointer;
}
.ac-a2ui-ref:hover .ac-a2ui-ref-close,
.ac-a2ui-ref:hover .ac-a2ui-ref-replace {
  opacity: 1;
}
.ac-a2ui-ref-close {
  top: 4px;
  right: 4px;
}
.ac-a2ui-ref-close:hover {
  color: var(--ui-danger, #ef4444);
  border-color: var(--ui-danger, #ef4444);
}
.ac-a2ui-ref-replace {
  bottom: 4px;
  right: 4px;
}
.ac-a2ui-ref-replace:hover {
  color: var(--ui-accent, #8ab4f8);
  border-color: var(--ui-accent, #8ab4f8);
}

.ac-a2ui-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ac-a2ui-textarea,
.ac-a2ui-json {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  padding: 8px 10px;
  border: 1px solid var(--ui-line, #363636);
  border-radius: 8px;
  background: var(--ui-code-bg, rgb(0 0 0 / 0.2));
  color: var(--ui-ink, #f7f7f7);
  font: inherit;
  font-size: 12px;
  line-height: 1.6;
}

.ac-a2ui-json {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.ac-a2ui-error {
  margin: 0;
  font-size: 12px;
  color: var(--ui-danger, #ef4444);
}

.ac-a2ui-empty {
  margin: 0;
  font-size: 12px;
  color: var(--ui-ink-mute, #8c95a3);
}

.ac-a2ui-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

/*
 * 参数面板本体（toolParamGroupPanel）是给**浮层**设计的：根用 flex、滚动区
 * 层层 `flex: 1 1 auto` 去撑满浮层的固定高度。直接铺进审批卡（普通文档流、高度
 * 由内容决定）时没有固定高度可撑，整条 flex 链被压成 0，字段一个都看不见。
 *
 * 这里把面板改成**块级布局**、由 `.tpg-scroll` 自己滚动：绕开 ScrollArea 的
 * flex 高度链，高度跟着内容走，超过上限再滚。
 */
.ac-a2ui :deep(.tpg-panel) {
  display: block;
  height: auto;
}
.ac-a2ui :deep(.tpg-scroll) {
  display: block;
  flex: none;
  height: auto;
  max-height: min(360px, 55vh);
  overflow: auto;
}
.ac-a2ui :deep(.tpg-scroll [data-slot='scroll-area-viewport']) {
  display: block;
  height: auto;
  max-height: none;
  overflow: visible;
}
.ac-a2ui :deep(.tpg-scroll [data-slot='scroll-area-viewport'] > div) {
  display: block;
  height: auto;
  min-width: 0;
}
.ac-a2ui :deep(.tpg-scroll .tpg-menu) {
  display: flex;
  flex-direction: column;
  height: auto;
}
.ac-a2ui :deep(.tpg-scroll [data-slot='scroll-area-scrollbar']) {
  display: none;
}
</style>
