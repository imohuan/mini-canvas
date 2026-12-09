<script setup lang="ts">
/**
 * 生成默认参数：图片 / 视频 / 音频 / 文本各记住一个默认模型和默认 values。
 * 完全自动授权时，generation_create 会按「用户默认 < 节点已存 < AI 明确给」合并。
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
import {
  emptyGenerationDefaults,
  type GenerationDefaults,
  type GenerationKind,
} from '../../model/generationDefaults.js'
import './settings.css'

const Button = useUiComponent('Button')
const Select = useUiComponent('Select')
const SelectContent = useUiComponent('SelectContent')
const SelectItem = useUiComponent('SelectItem')
const SelectTrigger = useUiComponent('SelectTrigger')
const SelectValue = useUiComponent('SelectValue')
const ToolParamGroup = useUiComponent('toolParamGroup')
const ShadcnSettingsSection = useUiComponent('settingsSection')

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
const busy = ref(false)

const KINDS: Array<{ key: GenerationKind; label: string }> = [
  { key: 'image', label: '图片' },
  { key: 'video', label: '视频' },
  { key: 'audio', label: '音频' },
  { key: 'text', label: '文本' },
]

const choicesOf = (kind: GenerationKind) =>
  actions.value.filter((action) => !action.nodeTypes?.length || action.nodeTypes.includes(kind))

const currentActionOf = (kind: GenerationKind) => {
  const id = defaults.value.byType[kind]?.actionId
  return id ? actions.value.find((action) => action.id === id) : undefined
}

const fieldsOf = (kind: GenerationKind) => {
  const action = currentActionOf(kind)
  return action ? actionToFields(action) : []
}

function applyAction(kind: GenerationKind, actionId: string): void {
  const action = actions.value.find((item) => item.id === actionId)
  defaults.value = {
    ...defaults.value,
    byType: {
      ...defaults.value.byType,
      [kind]: {
        actionId,
        values: action ? defaultValuesOfAction(action) : {},
      },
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
    byType: {
      ...defaults.value.byType,
      [kind]: { ...current, values: { ...values[kind] } },
    },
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
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  await Promise.all([agent.loadGenerationDefaults(), loadGenerationActions().then((list) => (actions.value = list))])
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

const loaded = computed(() => actions.value.length > 0)
</script>

<template>
  <div class="ap ap-defaults">
    <p v-if="s.error" class="ap-error">{{ s.error }}</p>
    <p class="ap-hint">
      完全自动授权时，AI 没明确给的参数会按这里补；节点里已经存过的值优先于这里。
    </p>

    <ShadcnSettingsSection v-for="kind in KINDS" :key="kind.key" :title="kind.label">
      <div class="ap-defaults-row">
        <span class="ap-defaults-label">默认模型</span>
        <Select :model-value="defaults.byType[kind.key]?.actionId || ''" @update:model-value="(v: unknown) => applyAction(kind.key, String(v))">
          <SelectTrigger class="ap-defaults-select" :aria-label="kind.label + '默认模型'">
            <SelectValue :placeholder="loaded ? '不设置默认模型' : '正在读取模型…'" />
          </SelectTrigger>
          <SelectContent class="settings-floating-layer">
            <SelectItem v-if="!defaults.byType[kind.key]?.actionId" value="__none__" disabled>不设置默认模型</SelectItem>
            <SelectItem v-for="action in choicesOf(kind.key)" :key="action.id" :value="action.id">
              {{ action.title }}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      <ToolParamGroup
        v-if="fieldsOf(kind.key).length"
        :params="fieldsOf(kind.key)"
        :values="values[kind.key]"
        :id-prefix="'generation-default-' + kind.key"
        @change="(key: string, value: string | number | boolean) => onFieldChange(kind.key, key, value)"
      />
      <p v-else class="ap-empty">选一个模型后可以调默认参数。</p>
    </ShadcnSettingsSection>

    <div class="ap-defaults-actions">
      <Button type="button" :disabled="busy" @click="save">
        <Save aria-hidden="true" /> 保存默认参数
      </Button>
    </div>
  </div>
</template>

<style scoped>
.ap-defaults { display: flex; flex-direction: column; gap: 12px; }
.ap-defaults-row { display: flex; align-items: center; gap: 10px; padding-bottom: 8px; }
.ap-defaults-label { flex: none; min-width: 4rem; font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px); color: var(--ui-ink-dim, #6b7280); }
.ap-defaults-select { width: min(360px, 100%); }
.ap-defaults-actions { display: flex; justify-content: flex-end; }
</style>
