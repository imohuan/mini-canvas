<script setup lang="ts">
/**
 * iframe 里的 `<plume-input>`：组件库输入框。
 *
 * 模型写法：
 *   <plume-input name="keyword" label="关键词" placeholder="输入关键词"></plume-input>
 *
 * 改值后向宿主回写 `window.api.setValues({ [name]: 文本 })`。
 */
import { onMounted, ref } from 'vue'
import { useA2UiComponent } from './a2uiUi'

const Input = useA2UiComponent('Input')

interface CardApi {
  onContext?: (fn: (ctx: { values?: unknown }) => void) => void
  setValues?: (values: Record<string, unknown>) => void
}

const props = withDefaults(
  defineProps<{
    name?: string
    label?: string
    value?: string
    placeholder?: string
    /** number 时按数字回写 */
    type?: 'text' | 'number'
    disabled?: boolean
  }>(),
  { name: '', label: '', value: '', placeholder: '', type: 'text', disabled: false },
)

const current = ref(props.value)

function api(): CardApi | undefined {
  return (window as Window & { api?: CardApi }).api
}

function commit(value: string | number): void {
  const next = props.type === 'number' && Number.isFinite(Number(value)) ? Number(value) : String(value)
  current.value = String(value)
  if (props.name) api()?.setValues?.({ [props.name]: next })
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
    <Input
      :model-value="current"
      :type="type"
      :placeholder="placeholder || label || name"
      :disabled="disabled"
      class="pe-control"
      @update:model-value="commit"
    />
  </label>
</template>

<style scoped>
/* 只排版：颜色 / 圆角 / 高度交给组件库与宿主同步进来的 --ui-* 变量 */
.pe-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.pe-label { color: var(--ui-ink, #18202b); font-size: 12px; font-weight: 600; line-height: 18px; }
.pe-control { width: 100%; }
</style>
