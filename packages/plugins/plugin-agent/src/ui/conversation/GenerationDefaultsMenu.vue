<script setup lang="ts">
/**
 * 生成默认参数：图片 / 视频 / 音频 / 文本各记一个默认模型和参数。
 * 面板复用生成确认卡的模型选择器；完全自动授权时用它补齐 AI 没给的参数。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import { Save } from 'lucide-vue-next'
import { useAgent } from '../../plugin/useAgent.js'
import {
  defaultValuesOfAction,
  loadGenerationActions,
  type GenerationActionView,
} from '../../model/generationActions.js'
import { actionToFields } from '../../model/approvalUi.js'
import ChoicePicker from './ChoicePicker.vue'
import {
  emptyGenerationDefaults,
  type GenerationDefaults,
  type GenerationKind,
} from '../../model/generationDefaults.js'

const Button = useUiComponent('Button')
const DropdownMenu = useUiComponent('DropdownMenu')
const DropdownMenuTrigger = useUiComponent('DropdownMenuTrigger')
const DropdownMenuContent = useUiComponent('DropdownMenuContent')
const ToolParamGroup = useUiComponent('toolParamGroup')

defineProps<{ open?: boolean }>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const agent = useAgent()
const s = agent.state
const actions = ref<GenerationActionView[]>([])
const defaults = ref<GenerationDefaults>(emptyGenerationDefaults())
const values = reactive<Record<GenerationKind, Record<string, unknown>>>({
  image: {},
  video: {},
  audio: {},
  text: {},
})
const activeKind = ref<GenerationKind>('video')
const pickerView = ref<'card' | 'split'>('split')
const pickerOpen = ref(false)
const query = ref('')
const busy = ref(false)
const saved = ref(false)
let savedTimer: ReturnType<typeof setTimeout> | undefined

const KINDS: Array<{ key: GenerationKind; label: string }> = [
  { key: 'image', label: '图片' },
  { key: 'video', label: '视频' },
  { key: 'audio', label: '音频' },
  { key: 'text', label: '文本' },
]

const choicesOf = (kind: GenerationKind) =>
  actions.value.filter((action) => !action.nodeTypes?.length || action.nodeTypes.includes(kind))

const choiceItems = computed(() =>
  KINDS.flatMap(({ key, label }) =>
    choicesOf(key).map((action) => {
      const item = { ...action }
      return { ...item, id: key + '::' + action.id, title: action.title, group: label }
    }),
  ),
)

const currentActionOf = (kind: GenerationKind) => {
  const id = defaults.value.byType[kind]?.actionId
  return id ? actions.value.find((action) => action.id === id) : undefined
}

const currentAction = computed(() => currentActionOf(activeKind.value))
const currentId = computed(() =>
  defaults.value.byType[activeKind.value]?.actionId
    ? activeKind.value + '::' + defaults.value.byType[activeKind.value]!.actionId
    : '',
)
const fieldsOf = computed(() => (currentAction.value ? actionToFields(currentAction.value) : []))

function pickKind(kind: GenerationKind): void {
  activeKind.value = kind
  pickerOpen.value = false
  query.value = ''
}

function applyAction(kind: GenerationKind, actionId: string): void {
  const action = actions.value.find((item) => item.id === actionId)
  defaults.value = {
    ...defaults.value,
    byType: {
      ...defaults.value.byType,
      [kind]: { actionId, values: action ? defaultValuesOfAction(action) : {} },
    },
  }
  values[kind] = action ? defaultValuesOfAction(action) : {}
}

function onFieldChange(kind: GenerationKind, key: string, value: string | number | boolean): void {
  values[kind] = { ...values[kind], [key]: value }
  const current = defaults.value.byType[kind]
  if (!current) return
  defaults.value = {
    ...defaults.value,
    byType: { ...defaults.value.byType, [kind]: { ...current, values: { ...values[kind] } } },
  }
}

async function save(): Promise<void> {
  busy.value = true
  try {
    const byType = { ...defaults.value.byType }
    for (const kind of Object.keys(values) as GenerationKind[]) {
      const current = byType[kind]
      if (current) byType[kind] = { ...current, values: { ...values[kind] } }
    }
    await agent.saveGenerationDefaults({ ...defaults.value, byType })
    saved.value = true
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => {
      saved.value = false
      emit('update:open', false)
    }, 1200)
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  await Promise.all([
    agent.loadGenerationDefaults(),
    loadGenerationActions().then((list) => (actions.value = list)),
  ])
  defaults.value = s.generationDefaults
  for (const kind of KINDS) {
    const saved = defaults.value.byType[kind.key]
    const action = currentActionOf(kind.key)
    values[kind.key] = {
      ...(action ? defaultValuesOfAction(action) : {}),
      ...(saved?.values ?? {}),
    }
  }
})
</script>

<template>
  <div class="ac-defaults">
    <div class="ac-panel-head">
      <div class="ac-panel-head-top">
        <div class="ac-panel-heading">
          <span class="ac-panel-title">生成默认</span>
          <span class="ac-panel-count">{{ actions.length }}</span>
        </div>
      </div>
      <p class="ac-panel-lede">完全自动授权时，AI 没给的参数按这里补。</p>
      <p v-if="saved" class="ac-defaults-saved" role="status">已保存</p>
    </div>
    <div class="ac-defaults-tabs">
      <button v-for="kind in KINDS" :key="kind.key" type="button" class="ac-defaults-tab"
        :class="{ 'is-active': activeKind === kind.key }" @click="pickKind(kind.key)">
        {{ kind.label }}
      </button>
    </div>
    <div class="ac-defaults-model">
      <span class="ac-defaults-label">默认模型</span>
      <DropdownMenu v-model:open="pickerOpen">
        <DropdownMenuTrigger as-child>
          <button type="button" class="ac-a2ui-model-trigger" :aria-expanded="pickerOpen">
            <span>{{ currentAction?.title || '不设置默认模型' }}</span>
            <span class="ac-a2ui-caret" aria-hidden="true">⌄</span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="bottom" class="ac-a2ui-picker p-0"
          :collision-padding="20"
          :style="{
            width: pickerView === 'split' ? 'min(588px, calc(100vw - 40px))' : 'min(380px, calc(100vw - 40px))',
            minWidth: pickerView === 'split' ? 'min(588px, calc(100vw - 40px))' : 'min(380px, calc(100vw - 40px))',
            maxHeight: 'min(520px, calc(100dvh - 120px))',
          }">
          <ChoicePicker
            :items="choiceItems"
            :current-id="currentId"
            :view="pickerView"
            title="选择默认模型"
            placeholder="搜索模型…"
            rail-label="类型"
            group-by="group"
            @update:view="pickerView = $event"
            @pick="(item) => { applyAction(activeKind, item.id.split('::')[1] ?? ''); pickerOpen = false }"
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <ToolParamGroup
      v-if="fieldsOf.length"
      :params="fieldsOf as never"
      :values="values[activeKind]"
      :id-prefix="'generation-default-' + activeKind"
      @change="(key: string, value: string | number | boolean) => onFieldChange(activeKind, key, value)"
    />
    <p v-else class="ac-defaults-empty">选一个模型后可以调默认参数。</p>
    <div class="ac-defaults-actions">
      <Button type="button" size="sm" :disabled="busy" @click="save">
        <Save aria-hidden="true" /> 保存默认参数
      </Button>
    </div>
  </div>
</template>

<style scoped>
.ac-defaults { display: flex; flex-direction: column; gap: 10px; }
.ac-defaults-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
.ac-defaults-tab { padding: 4px 10px; border: 1px solid var(--ui-line, #363636); border-radius: 999px; font-size: 12px; color: var(--ui-ink-dim, #919191); background: transparent; cursor: pointer; }
.ac-defaults-tab.is-active { border-color: var(--ui-accent, #8ab4f8); color: var(--ui-ink, #f7f7f7); background: color-mix(in srgb, var(--ui-accent, #8ab4f8) 14%, transparent); }
.ac-defaults-model { display: flex; align-items: center; gap: 8px; }
.ac-defaults-label { font-size: 12px; color: var(--ui-ink-dim, #919191); }
.ac-defaults-empty { margin: 0; font-size: 12px; color: var(--ui-ink-dim, #919191); }
.ac-defaults-saved { margin: 0; font-size: 12px; color: var(--ui-accent, #8ab4f8); }
.ac-defaults-actions { display: flex; justify-content: flex-end; }
</style>
