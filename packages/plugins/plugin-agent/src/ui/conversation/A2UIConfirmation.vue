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
import type { ApprovalCard } from '../../model/sessionModel.js'
import { actionToFields, generationEditArgs, mergeApprovalFields, schemaToFields } from '../../model/approvalUi.js'
import {
  actionById,
  choiceItemsFromActions,
  defaultValuesOfAction,
  loadCanvasNodeKind,
  loadGenerationActions,
  loadGenerationDefaults,
  loadGenerationLabels,
  type GenerationActionView,
} from '../../model/generationActions.js'
import ChoicePicker from './ChoicePicker.vue'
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
const ToolParamGroup = useUiComponent('toolParamGroup')
const DropdownMenu = useUiComponent('DropdownMenu')
const DropdownMenuTrigger = useUiComponent('DropdownMenuTrigger')
const DropdownMenuContent = useUiComponent('DropdownMenuContent')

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
  Array.isArray(parsed.value.fields) ? (parsed.value.fields as never[]) : [],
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
const pickerOpen = ref(false)
const pickerView = ref<'card' | 'split'>('split')
const priceText = ref('')
let priceTimer: ReturnType<typeof setTimeout> | undefined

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

function pickAction(item: { id: string }): void {
  actionId.value = item.id
  pickerOpen.value = false
  const action = currentAction.value
  values.value = action
    ? {
        ...defaultValuesOfAction(action),
        ...valuesForAction(generationDefaults.value, action.nodeTypes?.[0] as GenerationKind | undefined, action.id),
      }
    : {}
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

watch(
  () => props.approval.id,
  () => {
    const args = parsed.value as Record<string, unknown>
    actionId.value = typeof args.actionId === 'string' ? args.actionId : ''
    resetValues()
    schedulePrice()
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

    <!-- 生成：模型 / 动作切换。默认是分栏，也可切卡片；带搜索。 -->
    <div v-if="mode === 'generation'" class="ac-a2ui-generation">
      <div class="ac-a2ui-model-row">
        <span class="ac-a2ui-label">模型</span>
        <DropdownMenu v-model:open="pickerOpen">
          <DropdownMenuTrigger as-child>
            <button type="button" class="ac-a2ui-model-trigger" :aria-expanded="pickerOpen">
              <span>{{ currentAction?.title || actionId || '选择模型' }}</span>
              <span class="ac-a2ui-caret" aria-hidden="true">⌄</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            side="bottom"
            class="ac-a2ui-picker p-0"
            :collision-padding="20"
            :style="{
              width: pickerView === 'split' ? 'min(588px, calc(100vw - 40px))' : 'min(380px, calc(100vw - 40px))',
              minWidth: pickerView === 'split' ? 'min(588px, calc(100vw - 40px))' : 'min(380px, calc(100vw - 40px))',
              maxHeight: 'min(520px, calc(100dvh - 120px))',
            }"
          >
            <ChoicePicker
              :items="choiceItems"
              :current-id="actionId"
              :view="pickerView"
              title="选择生成模型"
              placeholder="搜索模型…"
              rail-label="类型"
              group-by="group"
              @update:view="pickerView = $event"
              @pick="pickAction"
            />
          </DropdownMenuContent>
        </DropdownMenu>
        <span v-if="priceText" class="ac-a2ui-price">{{ priceText }}</span>
      </div>

      <label class="ac-a2ui-field">
        <span class="ac-a2ui-label">提示词</span>
        <textarea v-model="prompt" class="ac-a2ui-textarea" rows="3" aria-label="生成提示词" placeholder="生成时使用的提示词" />
      </label>
    </div>

    <ToolParamGroup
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
        {{ saved?.submitLabel || parsed.submitLabel || (mode === 'generation' ? '确认生成' : '确认') }}
      </Button>
    </div>
  </div>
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

.ac-a2ui-model-trigger {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 240px;
  padding: 6px 9px;
  border: 1px solid var(--ui-line, #363636);
  border-radius: 8px;
  background: var(--ui-panel-soft, rgb(255 255 255 / 0.04));
  color: var(--ui-ink, #f7f7f7);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.ac-a2ui-model-trigger > span:first-child {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ac-a2ui-caret {
  flex: none;
  color: var(--ui-ink-dim, #919191);
}

.ac-a2ui-price {
  margin-left: auto;
  flex: none;
  font-size: 12px;
  color: var(--ui-accent, #8ab4f8);
}

.ac-a2ui-picker {
  width: min(588px, calc(100vw - 24px));
  max-height: 360px;
  overflow: auto;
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
</style>
