<script setup lang="ts">
/**
 * iframe 里的 `<plume-switch>`：组件库开关。
 *
 * 模型写法：
 *   <plume-switch name="strict" label="严格参考" value="false"></plume-switch>
 *
 * 改值后向宿主回写 `window.api.setValues({ [name]: 布尔值 })`。
 */
import { onMounted, ref } from 'vue'
import { useA2UiComponent } from './a2uiUi'

const Switch = useA2UiComponent('Switch')

interface CardApi {
  onContext?: (fn: (ctx: { values?: unknown }) => void) => void
  setValues?: (values: Record<string, unknown>) => void
}

const props = withDefaults(
  defineProps<{
    name?: string
    label?: string
    value?: string
    disabled?: boolean
  }>(),
  { name: '', label: '', value: 'false', disabled: false },
)

const current = ref(props.value === 'true')

function api(): CardApi | undefined {
  return (window as Window & { api?: CardApi }).api
}

function commit(value: boolean): void {
  current.value = value
  if (props.name) api()?.setValues?.({ [props.name]: value })
}

onMounted(() => {
  api()?.onContext?.((ctx) => {
    const values = ctx.values
    if (!props.name || !values || typeof values !== 'object' || Array.isArray(values)) return
    const next = (values as Record<string, unknown>)[props.name]
    if (typeof next === 'boolean') current.value = next
  })
})
</script>

<template>
  <label class="pe-row">
    <Switch :model-value="current" :disabled="disabled" @update:model-value="commit" />
    <span v-if="label" class="pe-label">{{ label }}</span>
  </label>
</template>

<style scoped>
/* 只排版：颜色 / 圆角 / 高度交给组件库与宿主同步进来的 --ui-* 变量 */
.pe-row { display: inline-flex; align-items: center; gap: 8px; min-width: 0; cursor: pointer; }
.pe-label { color: var(--ui-ink, #18202b); font-size: 12px; font-weight: 600; line-height: 18px; }
</style>
