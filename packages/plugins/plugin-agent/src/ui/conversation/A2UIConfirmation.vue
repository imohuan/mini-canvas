<script setup lang="ts">
/**
 * A2UIConfirmation —— 通用询问 / 生成确认卡。
 *
 * 第一版先支持 `ask`：字段直接用工具参数里的 fields 渲染（和底栏同一套
 * toolParamGroup），用户确认后把 values 写回工具参数。`generation_create`
 * 继续走通用卡，等 actions 字段接进来后再切到这张卡。
 */
import { computed, ref, watch } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import type { ApprovalCard } from '../../model/sessionModel.js'

const props = defineProps<{ approval: ApprovalCard }>()
const emit = defineEmits<{
  decide: [decision: 'allow' | 'deny', editedArguments?: string]
}>()

const Button = useUiComponent('Button')
const ToolParamGroup = useUiComponent('toolParamGroup')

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

const fields = computed(() => (Array.isArray(parsed.value.fields) ? parsed.value.fields : []))
const values = ref<Record<string, unknown>>({})
const text = ref('')

watch(
  () => props.approval.id,
  () => {
    const initial: Record<string, unknown> = {}
    for (const f of fields.value) {
      const key = String(f.key ?? '')
      if (!key) continue
      if (f.default !== undefined) initial[key] = f.default
    }
    values.value = { ...initial, ...(parsed.value.values ?? {}) }
    text.value = typeof parsed.value.values?.text === 'string'
      ? parsed.value.values.text
      : typeof parsed.value.text === 'string'
        ? parsed.value.text
        : ''
  },
  { immediate: true },
)

function onFieldChange(key: string, value: string | number | boolean): void {
  values.value = { ...values.value, [key]: value }
}

function nextArgs(): AskArgs {
  const next: AskArgs = {
    ...parsed.value,
    values: fields.value.length ? { ...values.value } : { text: text.value },
  }
  return next
}

function confirm(): void {
  emit('decide', 'allow', JSON.stringify(nextArgs()))
}

function cancel(): void {
  // ask 的取消是结构化结果：放行工具，让它返回 { ok:false, cancelled:true }
  emit('decide', 'allow', JSON.stringify({ ...nextArgs(), cancelled: true }))
}
</script>

<template>
  <div class="ac-a2ui" role="group" aria-label="AI 需要你的确认">
    <div class="ac-a2ui-head">
      <p class="ac-a2ui-title">{{ parsed.title || '需要你的确认' }}</p>
      <p v-if="parsed.description" class="ac-a2ui-desc">{{ parsed.description }}</p>
    </div>

    <ToolParamGroup
      v-if="fields.length"
      :params="fields as never"
      :values="values"
      :id-prefix="'a2ui-' + approval.id"
      @change="onFieldChange"
    />
    <textarea
      v-else
      v-model="text"
      class="ac-a2ui-textarea"
      rows="3"
      aria-label="输入内容"
      placeholder="在这里输入…"
    />

    <div class="ac-a2ui-foot">
      <Button variant="outline" size="sm" @click="cancel">
        {{ parsed.cancelLabel || '取消' }}
      </Button>
      <Button size="sm" @click="confirm">
        {{ parsed.submitLabel || '确认' }}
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

.ac-a2ui-textarea {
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

.ac-a2ui-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
