<script setup lang="ts">
/**
 * iframe 里的 `<plume-select>`：组件库下拉（不是原生 <select>）。
 *
 * 模型写法：
 *   <plume-select name="mode" label="内容范围" options="编辑精选::select,全部公开内容::all"></plume-select>
 *
 * 改值后向宿主回写 `window.api.setValues({ [name]: 值 })`。
 * 宿主同步进来的 values 会覆盖这里的初始值（`api.onContext`）。
 */
import { computed, onMounted, ref } from 'vue'
import { useA2UiComponent } from './a2uiUi'

const Select = useA2UiComponent('Select')
const SelectContent = useA2UiComponent('SelectContent')
const SelectItem = useA2UiComponent('SelectItem')
const SelectTrigger = useA2UiComponent('SelectTrigger')
const SelectValue = useA2UiComponent('SelectValue')

interface CardApi {
  onContext?: (fn: (ctx: { values?: unknown }) => void) => void
  setValues?: (values: Record<string, unknown>) => void
}

const props = withDefaults(
  defineProps<{
    /** 回写 values 时用的键 */
    name?: string
    label?: string
    /** 候选项：`显示名::值`，逗号分隔 */
    options?: string
    value?: string
    placeholder?: string
    disabled?: boolean
  }>(),
  { name: '', label: '', options: '', value: '', placeholder: '', disabled: false },
)

const current = ref(props.value)

const parsed = computed(() =>
  props.options
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const at = item.indexOf('::')
      return at > 0 ? { label: item.slice(0, at), value: item.slice(at + 2) } : { label: item, value: item }
    }),
)

const currentLabel = computed(
  () => parsed.value.find((option) => option.value === current.value)?.label ?? '',
)

function api(): CardApi | undefined {
  return (window as Window & { api?: CardApi }).api
}

function commit(value: string): void {
  current.value = value
  if (props.name) api()?.setValues?.({ [props.name]: value })
}

onMounted(() => {
  api()?.onContext?.((ctx) => {
    const values = ctx.values
    if (!props.name || !values || typeof values !== 'object' || Array.isArray(values)) return
    const next = (values as Record<string, unknown>)[props.name]
    if (typeof next === 'string' || typeof next === 'number') current.value = String(next)
  })
})
</script>

<template>
  <label class="pe-field">
    <span v-if="label" class="pe-label">{{ label }}</span>
    <Select :model-value="current" :disabled="disabled" @update:model-value="(v: unknown) => commit(String(v ?? ''))">
      <SelectTrigger size="sm" class="pe-control" :aria-label="label || name">
        <SelectValue :placeholder="placeholder || label || name">{{ currentLabel }}</SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" side="bottom" :side-offset="4">
        <SelectItem v-for="option in parsed" :key="option.value" :value="option.value">
          {{ option.label }}
        </SelectItem>
      </SelectContent>
    </Select>
  </label>
</template>

<style scoped>
/* 只排版：颜色 / 圆角 / 高度交给组件库与宿主同步进来的 --ui-* 变量 */
.pe-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.pe-label { color: var(--ui-ink, #18202b); font-size: 12px; font-weight: 600; line-height: 18px; }
.pe-control { width: 100%; }
</style>
