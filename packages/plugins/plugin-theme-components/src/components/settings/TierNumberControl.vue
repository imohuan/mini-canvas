<script setup lang="ts">
/**
 * 分档详情里的一行数字：滑块 + 数字框（带 - / +）。
 *
 * 四个分档页的「最大边 / 帧图清晰度 / 切换阈值 / 渲染倍率」都用同一套外观，
 * 避免有的页面用默认字段控件、有的用自绘控件，切来切去像两个产品。
 */
import { computed } from 'vue'
import {
  NumberField,
  NumberFieldContent,
  NumberFieldDecrement,
  NumberFieldIncrement,
  NumberFieldInput,
  Slider,
  componentConfig,
} from '@plume-canvas/ui-kit'
import { Minus, Plus } from 'lucide-vue-next'
import ShadcnSettingsRow from './ShadcnSettingsRow.vue'

const props = withDefaults(
  defineProps<{
    label: string
    description?: string
    modelValue: number
    min: number
    max: number
    step: number
    /** 有值时右侧显示这句话，不画滑块（低档没有切换点） */
    fixedText?: string
    ariaLabel?: string
  }>(),
  {
    description: '',
    fixedText: '',
    ariaLabel: '',
  },
)

const emit = defineEmits<{
  (e: 'update', value: number): void
  (e: 'commit'): void
}>()

const sizeTier = computed(() => componentConfig.size)
const ariaLabel = computed(() => props.ariaLabel || props.label)

function firstOf(value: number | number[] | undefined): number {
  if (Array.isArray(value)) return value[0] ?? props.modelValue
  return typeof value === 'number' ? value : props.modelValue
}
</script>

<template>
  <ShadcnSettingsRow :label="label" :description="description" :stacked="!fixedText">
    <span v-if="fixedText" class="tier-fixed">{{ fixedText }}</span>
    <div v-else class="tier-number">
      <Slider
        class="tier-number__slider"
        :size="sizeTier"
        :model-value="[modelValue]"
        :min="min"
        :max="max"
        :step="step"
        :aria-label="ariaLabel"
        @update:model-value="emit('update', firstOf($event))"
        @value-commit="emit('commit')"
      />
      <NumberField
        class="tier-number__field"
        :model-value="modelValue"
        :size="sizeTier"
        :min="min"
        :max="max"
        :step="step"
        :format-options="{ useGrouping: false }"
        @update:model-value="emit('update', $event ?? modelValue)"
      >
        <NumberFieldContent>
          <NumberFieldDecrement class="tier-number__btn" :size="sizeTier">
            <Minus :size="12" />
          </NumberFieldDecrement>
          <NumberFieldInput class="tier-number__input" :size="sizeTier" :aria-label="ariaLabel" />
          <NumberFieldIncrement class="tier-number__btn" :size="sizeTier">
            <Plus :size="12" />
          </NumberFieldIncrement>
        </NumberFieldContent>
      </NumberField>
    </div>
  </ShadcnSettingsRow>
</template>

<style scoped>
.tier-number {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
}

.tier-number__slider {
  flex: 1;
  min-width: 100px;
}

.tier-number__field {
  flex: none;
  width: 108px;
}

.tier-number__input {
  font-variant-numeric: tabular-nums;
}

.tier-number__btn {
  padding: 0 4px;
  color: var(--ui-ink-dim, #6b7280);
}

.tier-number__btn:hover {
  color: var(--ui-ink, #18202b);
}

.tier-fixed {
  color: var(--ui-ink-mute, #8c95a3);
  font-size: var(--plume-size-control-font, 0.875rem);
}
</style>
