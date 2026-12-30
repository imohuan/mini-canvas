<script setup lang="ts">
/**
 * iframe 里的 `<plume-slider>`：组件库滑块（不是原生 <input type="range">）。
 *
 * 模型写法：
 *   <plume-slider name="limit" label="最大结果数" min="1" max="50" step="1" value="10"></plume-slider>
 *
 * 改值后向宿主回写 `window.api.setValues({ [name]: 数值 })`。
 */
import { onMounted, ref } from 'vue'
import { useA2UiComponent } from './a2uiUi'

const Slider = useA2UiComponent('Slider')

interface CardApi {
  onContext?: (fn: (ctx: { values?: unknown }) => void) => void
  setValues?: (values: Record<string, unknown>) => void
}

const props = withDefaults(
  defineProps<{
    name?: string
    label?: string
    min?: number
    max?: number
    step?: number
    value?: number
    unit?: string
    disabled?: boolean
  }>(),
  { name: '', label: '', min: 0, max: 100, step: 1, value: 0, unit: '', disabled: false },
)

const current = ref(Number(props.value))

function api(): CardApi | undefined {
  return (window as Window & { api?: CardApi }).api
}

function commit(value: number): void {
  current.value = value
  if (props.name) api()?.setValues?.({ [props.name]: value })
}

onMounted(() => {
  api()?.onContext?.((ctx) => {
    const values = ctx.values
    if (!props.name || !values || typeof values !== 'object' || Array.isArray(values)) return
    const next = (values as Record<string, unknown>)[props.name]
    if (typeof next === 'number' && Number.isFinite(next)) current.value = next
    else if (typeof next === 'string' && next.trim() !== '' && Number.isFinite(Number(next))) {
      current.value = Number(next)
    }
  })
})
</script>

<template>
  <div class="pe-field">
    <span class="pe-head">
      <span v-if="label" class="pe-label">{{ label }}</span>
      <span class="pe-value">{{ current }}<template v-if="unit"> {{ unit }}</template></span>
    </span>
    <Slider
      :model-value="[current]"
      :min="min"
      :max="max"
      :step="step"
      :disabled="disabled"
      class="pe-control"
      :aria-label="label || name"
      @update:model-value="(v: number[] | undefined) => commit(Number(v?.[0] ?? min))"
    />
  </div>
</template>

<style scoped>
/* 只排版：颜色 / 圆角 / 高度交给组件库与宿主同步进来的 --ui-* 变量 */
.pe-field { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.pe-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.pe-label { color: var(--ui-ink, #18202b); font-size: 12px; font-weight: 600; line-height: 18px; }
.pe-value { color: var(--ui-ink-dim, #6b7280); font-size: 12px; line-height: 18px; }
.pe-control { width: 100%; }
</style>
