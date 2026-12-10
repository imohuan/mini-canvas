<script setup lang="ts">
/**
 * 生成默认参数：图片 / 视频 / 音频 / 文本各记一个默认模型和参数。
 * 面板复用生成确认卡的模型选择器；完全自动授权时用它补齐 AI 没给的参数。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import { AudioLines, ChevronsUpDown, FileText, Image, Save, SlidersHorizontal, Video } from 'lucide-vue-next'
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
const ToolParamGroup = useUiComponent('toolParamGroup')
const DropdownMenu = useUiComponent('DropdownMenu')
const DropdownMenuTrigger = useUiComponent('DropdownMenuTrigger')
const DropdownMenuContent = useUiComponent('DropdownMenuContent')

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
const query = ref('')
const busy = ref(false)
const saved = ref(false)
const modelMenuOpen = ref(false)

const KINDS: Array<{ key: GenerationKind; label: string; icon: typeof Image }> = [
  { key: 'image', label: '图片', icon: Image },
  { key: 'video', label: '视频', icon: Video },
  { key: 'audio', label: '音频', icon: AudioLines },
  { key: 'text', label: '文本', icon: FileText },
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
const modelTriggerLabel = computed(() => currentAction.value?.title ?? '选择默认模型')

function pickKind(kind: GenerationKind): void {
  activeKind.value = kind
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
  modelMenuOpen.value = false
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
        <span class="ac-defaults-tab-icon" aria-hidden="true">
          <component :is="kind.icon" :size="12" />
        </span>
        {{ kind.label }}
      </button>
    </div>
    <div class="ac-defaults-model">
      <DropdownMenu v-model:open="modelMenuOpen">
        <DropdownMenuTrigger as-child>
          <Button variant="outline" size="sm" class="ac-defaults-trigger" type="button"
            :aria-label="'选择' + KINDS.find((kind) => kind.key === activeKind)?.label + '默认模型'">
            <SlidersHorizontal aria-hidden="true" />
            <span class="ac-defaults-trigger-label">{{ modelTriggerLabel }}</span>
            <ChevronsUpDown class="ac-defaults-caret" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          side="bottom"
          update-position-strategy="always"
          class="ac-defaults-menu"
        >
          <ChoicePicker
            :items="choiceItems"
            :current-id="currentId"
            title="选择默认模型"
            placeholder="搜索模型或类型…"
            rail-label="类型"
            group-by="group"
            @pick="(item) => applyAction(activeKind, item.id.split('::')[1] ?? '')"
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
.ac-defaults-trigger {
  width: 100%;
  justify-content: flex-start;
  gap: 8px;
  height: 34px;
  padding-inline: 10px;
}
.ac-defaults-trigger-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
  font-weight: 500;
}
.ac-defaults-caret { width: 14px; height: 14px; color: var(--ui-ink-dim, #919191); }
.ac-defaults-menu {
  width: min(588px, calc(100vw - 24px));
  height: min(400px, calc(100dvh - 220px));
  padding: 0;
  overflow: hidden;
}
.ac-defaults-menu :deep(.ac-panel),
.ac-defaults-menu :deep(.ac-model-panel),
.ac-defaults-menu :deep(.cp-panel) {
  height: 100%;
  min-height: 0 !important;
  max-height: none;
}
.ac-defaults-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
.ac-defaults-tab { padding: 4px 10px; border: 1px solid var(--ui-line, #363636); border-radius: 999px; font-size: 12px; color: var(--ui-ink-dim, #919191); background: transparent; cursor: pointer; }
.ac-defaults-tab.is-active { border-color: var(--ui-accent, #8ab4f8); color: var(--ui-ink, #f7f7f7); background: color-mix(in srgb, var(--ui-accent, #8ab4f8) 14%, transparent); }
.ac-defaults-model { display: flex; align-items: center; gap: 8px; }
.ac-defaults-label { font-size: 12px; color: var(--ui-ink-dim, #919191); }
.ac-defaults-empty { margin: 0; font-size: 12px; color: var(--ui-ink-dim, #919191); }
.ac-defaults-saved { margin: 0; font-size: 12px; color: var(--ui-accent, #8ab4f8); }
.ac-defaults-actions { display: flex; justify-content: flex-end; }
</style>
