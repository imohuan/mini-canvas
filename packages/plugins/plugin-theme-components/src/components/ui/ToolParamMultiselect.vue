<script setup lang="ts">
/**
 * ToolParamMultiselect —— 多选参数专用控件：一组复选框，可多选。
 *
 * 基础控件里没有多选（下拉/按钮网格都是单选），而 ask 这类工具会声明
 * `type: 'multiselect'`。走预置组件通道（`kind: 'multiselect'`）画出来，
 * 值是字符串数组。与比例网格同一套：主题可整体换皮。
 */
import { computed } from 'vue'
import type { ToolParamDef } from '@plume-canvas/kernel'
import ToolParamHint from './ToolParamHint.vue'

const props = withDefaults(
  defineProps<{
    param: ToolParamDef
    modelValue?: string | number | boolean | string[]
    disabled?: boolean
    columns?: number
  }>(),
  { modelValue: '', disabled: false, columns: 3 },
)

const emit = defineEmits<{
  'update:modelValue': [value: string[]]
}>()

const options = computed(() => props.param.options ?? [])

/** 选中值（数组）。兼容传进来的是逗号串（历史值）。 */
const selected = computed<string[]>(() => {
  const v = props.modelValue
  if (Array.isArray(v)) return v.map(String)
  const s = String(v ?? '')
  return s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []
})

function isChecked(value: string): boolean {
  return selected.value.includes(value)
}

function toggle(value: string): void {
  if (props.disabled) return
  const next = isChecked(value)
    ? selected.value.filter((v) => v !== value)
    : [...selected.value, value]
  emit('update:modelValue', next)
}
</script>

<template>
  <section class="tpms-block" :data-param-key="param.key">
    <div v-if="param.label || param.description" class="tpms-head">
      <h4 v-if="param.label" class="tpms-title">{{ param.label }}</h4>
      <ToolParamHint :text="param.description" />
    </div>
    <div class="tpms-list">
      <label
        v-for="opt in options"
        :key="opt.value"
        class="tpms-item"
        :class="{ 'is-disabled': disabled }"
      >
        <input
          type="checkbox"
          :checked="isChecked(String(opt.value))"
          :disabled="disabled"
          @change="toggle(String(opt.value))"
        />
        <span>{{ opt.label }}</span>
      </label>
    </div>
  </section>
</template>

<style scoped>
.tpms-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tpms-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tpms-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-ink, #374151);
}
.tpms-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 6px 10px;
}
.tpms-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ui-ink, #374151);
  cursor: pointer;
  user-select: none;
}
.tpms-item.is-disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
</style>
