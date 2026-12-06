<script setup lang="ts">
/**
 * TierTimelineSettings —— 设置页里的交互式「画布显示档位」。
 *
 * 交互参考：packages/plugins/plugin-node-image/prototype/tier-timeline.html
 * 视觉不照搬原型：这里只使用设置页现有组件和 --ui-* token，亮色 / 暗色、
 * 五档控件尺寸和窄窗口都由主题决定。
 *
 * 数据只读写现有 settings key，不另存一份：
 * - 低档：Tier3Width / Tier3Height
 * - 中档：Tier2Width / Tier2Height
 * - 高档：DisplayMaxSide
 * - 阈值：Tier3Zoom（中档起点）、Tier2Zoom（高档起点）
 * - 质量：ThumbQuality（三档共用）
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { SettingsPanelSource } from '@plume-canvas/canvas-render'
import { createCoalescer } from '@plume-canvas/canvas-render'
import {
  Button,
  NumberField,
  NumberFieldContent,
  NumberFieldDecrement,
  NumberFieldIncrement,
  NumberFieldInput,
  Slider,
  componentConfig,
} from '@plume-canvas/ui-kit'
import { Minus, Plus, RotateCcw } from 'lucide-vue-next'
import ShadcnSettingsRow from './ShadcnSettingsRow.vue'
import { tierSectionSpec } from './tierSection'
import {
  formatZoom,
  memoryMb,
  percentToZoom,
  tierQualityKey,
  tierRange,
  tierSidePatch,
  tierThresholdKey,
  tierTimelineModel,
  zoomToPercent,
  type TierTimelineId,
  type TierTimelineModel,
} from './tierTimeline'

const props = defineProps<{
  group: string
  settings: SettingsPanelSource
  sectionId: string
}>()

const spec = computed(() => tierSectionSpec(props.sectionId))
const prefix = computed(() => spec.value?.prefix ?? 'image')
const sizeTier = computed(() => componentConfig.size)

const tick = ref(0)
let off: { dispose(): void } | undefined

onMounted(() => {
  off = props.settings.onChange(() => void (tick.value += 1))
})
onBeforeUnmount(() => off?.dispose())

function snapshot(): Map<string, unknown> {
  const values = new Map<string, unknown>()
  for (const group of props.settings.groups()) {
    for (const entry of props.settings.groupOf(group)) values.set(entry.key, entry.value)
  }
  return values
}

const model = computed<TierTimelineModel>(() => {
  void tick.value
  const values = snapshot()
  return tierTimelineModel(prefix.value, (key) => values.get(key), values.get('minZoom'))
})

const selected = ref<TierTimelineId>('high')

const selectedTier = computed(() => model.value.tiers[selected.value])
const selectedRange = computed(() => tierRange(model.value, selected.value))

const sideDraft = ref(selectedTier.value.maxSide)
const qualityDraft = ref(model.value.quality)
const thresholdDraft = ref(selectedTier.value.threshold)

watch(
  () => selectedTier.value.maxSide,
  (value) => {
    sideDraft.value = value
  },
  { immediate: true },
)
watch(
  () => model.value.quality,
  (value) => {
    qualityDraft.value = value
  },
  { immediate: true },
)
watch(
  () => selectedTier.value.threshold,
  (value) => {
    thresholdDraft.value = value
  },
  { immediate: true },
)
const coalescer = createCoalescer((pairs) => {
  for (const [key, value] of pairs) {
    // 数据目录里装的插件版本可能比面板旧，少一个 key 很正常；
    // 一个键写失败不该让整批设置（尤其是「恢复默认」）跟着中断。
    try {
      props.settings.set(key, value as string | number | boolean)
    } catch {
      // 未注册的键：跳过
    }
  }
})
onBeforeUnmount(() => coalescer.dispose())

function write(key: string, value: number): void {
  coalescer.push(key, value)
}

function writeSide(value: number): void {
  sideDraft.value = value
  const patch = tierSidePatch(prefix.value, selected.value, value)
  for (const [key, next] of Object.entries(patch)) write(key, next)
}

function writeQuality(value: number): void {
  qualityDraft.value = value
  write(tierQualityKey(prefix.value), value)
}

function writeThreshold(value: number): void {
  const key = tierThresholdKey(prefix.value, selected.value)
  if (!key) return
  const next = clampThreshold(value, selected.value, model.value)
  thresholdDraft.value = next
  write(key, next)
}

function clampThreshold(value: number, id: TierTimelineId, current: TierTimelineModel): number {
  if (id === 'mid') {
    return round2(Math.min(current.highThreshold - 0.01, Math.max(current.minZoom + 0.01, value)))
  }
  if (id === 'high') {
    return round2(Math.min(current.maxZoom - 0.05, Math.max(current.midThreshold + 0.01, value)))
  }
  return current.minZoom
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function firstOf(value: number | number[] | undefined): number {
  if (Array.isArray(value)) return value[0] ?? 0
  return typeof value === 'number' ? value : 0
}

function commit(): void {
  coalescer.flush()
}

function selectTier(id: TierTimelineId): void {
  selected.value = id
}

const thresholdEditable = computed(() => selected.value !== 'low')
const thresholdMin = computed(() =>
  selected.value === 'mid' ? model.value.minZoom + 0.01 : model.value.midThreshold + 0.01,
)
const thresholdMax = computed(() =>
  selected.value === 'mid' ? model.value.highThreshold - 0.01 : model.value.maxZoom - 0.05,
)

const timelineEl = ref<HTMLElement | null>(null)
const drag = ref<{ kind: 'mid' | 'high'; pointerId: number } | null>(null)

function percentOf(zoom: number): number {
  return zoomToPercent(zoom, model.value.minZoom, model.value.maxZoom)
}

function intervalStyle(id: TierTimelineId): Record<string, string> {
  const [start, end] = tierRange(model.value, id)
  return {
    left: percentOf(start) + '%',
    width: Math.max(0, percentOf(end) - percentOf(start)) + '%',
  }
}

function keyframeStyle(id: TierTimelineId): Record<string, string> {
  return { left: percentOf(model.value.tiers[id].threshold) + '%' }
}

function zoomFromEvent(event: PointerEvent): number {
  const el = timelineEl.value
  if (!el) return model.value.maxZoom
  const rect = el.getBoundingClientRect()
  const percent = rect.width > 0 ? ((event.clientX - rect.left) / rect.width) * 100 : 0
  return percentToZoom(percent, model.value.minZoom, model.value.maxZoom)
}

function startDrag(kind: 'mid' | 'high', event: PointerEvent): void {
  event.preventDefault()
  event.stopPropagation()
  drag.value = { kind, pointerId: event.pointerId }
  ;(event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId)
  selectTier(kind)
}

function onHandlePointerDown(id: 'mid' | 'high', event: PointerEvent): void {
  startDrag(id, event)
}

function onPointerMove(event: PointerEvent): void {
  const current = drag.value
  if (!current || event.pointerId !== current.pointerId) return
  const zoom = zoomFromEvent(event)
  writeThreshold(zoom)
}

function endDrag(event?: PointerEvent): void {
  if (!drag.value) return
  if (event && event.pointerId !== drag.value.pointerId) return
  drag.value = null
  commit()
}

onMounted(() => {
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', endDrag)
  window.addEventListener('pointercancel', endDrag)
})
onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', endDrag)
  window.removeEventListener('pointercancel', endDrag)
})

function resetDefaults(): void {
  const defaults: Array<[string, number]> = [
    [prefix.value + 'Tier3Width', 160],
    [prefix.value + 'Tier3Height', 160],
    [prefix.value + 'Tier2Width', 512],
    [prefix.value + 'Tier2Height', 512],
    [prefix.value + 'DisplayMaxSide', 1080],
    [prefix.value + 'Tier3Zoom', 0.3],
    [prefix.value + 'Tier2Zoom', 0.45],
    [tierQualityKey(prefix.value), 80],
  ]
  for (const [key, value] of defaults) write(key, value)
  commit()
  selected.value = 'high'
}

const handles: Array<'mid' | 'high'> = ['mid', 'high']

const ticks = computed(() =>
  [0.5, 1, 2].filter(
    (value) => value > model.value.minZoom + 0.02 && value < model.value.maxZoom - 0.02,
  ),
)

function compactRange(range: [number, number]): string {
  return range[0].toFixed(2) + '–' + range[1].toFixed(2) + '×'
}

function nudgeThreshold(id: 'mid' | 'high', delta: number): void {
  writeThreshold(Math.round((model.value.tiers[id].threshold + delta) * 100) / 100)
  commit()
}

const memoryLabel = computed(() => {
  const mb = memoryMb(sideDraft.value)
  return '≈ ' + mb.toFixed(mb < 10 ? 1 : 0) + ' MB'
})
</script>

<template>
  <div v-if="spec" class="tier-timeline" :data-tier-section="sectionId">
    <div class="tier-timeline__top">
      <div class="tier-tabs" role="tablist" aria-label="画布显示档位">
        <button
          v-for="id in model.order"
          :key="'tab-' + id"
          type="button"
          role="tab"
          class="tier-tab"
          :class="['is-' + id, { 'is-selected': selected === id }]"
          :aria-selected="selected === id"
          @click="selectTier(id)"
        >
          <span class="tier-tab__name">{{ model.tiers[id].short }}</span>
          <span class="tier-tab__side">
            {{ model.tiers[id].maxSide }}px
            <span class="tier-tab__sep">·</span>
            {{ compactRange(tierRange(model, id)) }}
          </span>
        </button>
      </div>
      <Button
        variant="ghost"
        size="sm"
        class="tier-timeline__reset"
        title="恢复图片分档默认值"
        @click="resetDefaults"
      >
        <RotateCcw :size="13" />
        恢复默认
      </Button>
    </div>

    <div class="tier-rail">
      <div
        ref="timelineEl"
        class="tier-rail__track"
        role="group"
        aria-label="画布缩放档位时间轴"
      >
        <div class="tier-rail__fill">
          <button
            v-for="id in model.order"
            :key="'seg-' + id"
            type="button"
            class="tier-seg"
            :class="['is-' + id, { 'is-selected': selected === id }]"
            :style="intervalStyle(id)"
            :aria-label="model.tiers[id].name + '生效区间'"
            @click="selectTier(id)"
          ></button>
        </div>
        <button
          v-for="id in handles"
          :key="'handle-' + id"
          type="button"
          class="tier-handle"
          :class="['is-' + id, { 'is-selected': selected === id, 'is-dragging': drag?.kind === id }]"
          :style="keyframeStyle(id)"
          :aria-label="model.tiers[id].name + '切换点 ' + formatZoom(model.tiers[id].threshold)"
          title="拖动或按左右键调整"
          @pointerdown="onHandlePointerDown(id, $event)"
          @keydown.left.prevent="nudgeThreshold(id, -0.01)"
          @keydown.right.prevent="nudgeThreshold(id, 0.01)"
        >
          <i></i>
        </button>
      </div>
      <div class="tier-rail__ticks" aria-hidden="true">
        <span class="is-start">{{ formatZoom(model.minZoom) }}</span>
        <span
          v-for="tickValue in ticks"
          :key="tickValue"
          :style="{ left: percentOf(tickValue) + '%' }"
        >
          {{ tickValue }}×
        </span>
        <span class="is-end">{{ formatZoom(model.maxZoom) }}</span>
      </div>
    </div>

    <div class="tier-detail">
      <div class="tier-detail__head">
        <strong class="tier-detail__name">
          <i class="tier-detail__dot" :class="'is-' + selected"></i>
          {{ selectedTier.name }}
        </strong>
        <span class="tier-detail__meta">
          {{ formatZoom(selectedRange[0]) }} – {{ formatZoom(selectedRange[1]) }}
          <span class="tier-detail__sep">·</span>
          {{ memoryLabel }} 内存
        </span>
      </div>

      <div class="tier-detail__controls">
          <ShadcnSettingsRow
            label="最大显示边"
            description="只限制画布上的显示尺寸；编辑、裁剪、导出仍然使用原图。"
            stacked
          >
            <div class="tier-number">
              <Slider
                class="tier-number__slider"
                :size="sizeTier"
                :model-value="[sideDraft]"
                :min="64"
                :max="4096"
                :step="16"
                aria-label="最大显示边"
                @update:model-value="writeSide(firstOf($event))"
                @value-commit="writeSide(firstOf($event)); commit()"
              />
              <NumberField
                class="tier-number__field"
                :model-value="sideDraft"
                :size="sizeTier"
                :min="64"
                :max="4096"
                :step="16"
                :format-options="{ useGrouping: false }"
                @update:model-value="writeSide($event ?? sideDraft)"
              >
                <NumberFieldContent>
                  <NumberFieldDecrement class="tier-number__btn" :size="sizeTier">
                    <Minus :size="12" />
                  </NumberFieldDecrement>
                  <NumberFieldInput class="tier-number__input" :size="sizeTier" aria-label="最大显示边" />
                  <NumberFieldIncrement class="tier-number__btn" :size="sizeTier">
                    <Plus :size="12" />
                  </NumberFieldIncrement>
                </NumberFieldContent>
              </NumberField>
            </div>
          </ShadcnSettingsRow>

          <ShadcnSettingsRow
            label="压缩质量"
            description="数字大更清楚，请求和解码更重；数字小更省，但细节会变软。"
            stacked
          >
            <div class="tier-number">
              <Slider
                class="tier-number__slider"
                :size="sizeTier"
                :model-value="[qualityDraft]"
                :min="1"
                :max="100"
                :step="1"
                aria-label="压缩质量"
                @update:model-value="writeQuality(firstOf($event))"
                @value-commit="writeQuality(firstOf($event)); commit()"
              />
              <NumberField
                class="tier-number__field"
                :model-value="qualityDraft"
                :size="sizeTier"
                :min="1"
                :max="100"
                :step="1"
                :format-options="{ useGrouping: false }"
                @update:model-value="writeQuality($event ?? qualityDraft)"
              >
                <NumberFieldContent>
                  <NumberFieldDecrement class="tier-number__btn" :size="sizeTier">
                    <Minus :size="12" />
                  </NumberFieldDecrement>
                  <NumberFieldInput class="tier-number__input" :size="sizeTier" aria-label="压缩质量" />
                  <NumberFieldIncrement class="tier-number__btn" :size="sizeTier">
                    <Plus :size="12" />
                  </NumberFieldIncrement>
                </NumberFieldContent>
              </NumberField>
            </div>
          </ShadcnSettingsRow>

          <ShadcnSettingsRow
            label="切换阈值"
            :description="
              thresholdEditable
                ? '画布缩放到这个值时，从这里开始使用本档位。'
                : '低清档从画布最小缩放开始，固定为 ' + formatZoom(model.minZoom) + '，不能单独设切换点。'
            "
            :stacked="thresholdEditable"
          >
            <div v-if="thresholdEditable" class="tier-number">
              <Slider
                class="tier-number__slider"
                :size="sizeTier"
                :model-value="[thresholdDraft]"
                :min="thresholdMin"
                :max="thresholdMax"
                :step="0.01"
                aria-label="切换阈值"
                @update:model-value="writeThreshold(firstOf($event))"
                @value-commit="writeThreshold(firstOf($event)); commit()"
              />
              <NumberField
                class="tier-number__field"
                :model-value="thresholdDraft"
                :size="sizeTier"
                :min="thresholdMin"
                :max="thresholdMax"
                :step="0.01"
                :format-options="{ useGrouping: false }"
                @update:model-value="writeThreshold($event ?? thresholdDraft)"
              >
                <NumberFieldContent>
                  <NumberFieldDecrement class="tier-number__btn" :size="sizeTier">
                    <Minus :size="12" />
                  </NumberFieldDecrement>
                  <NumberFieldInput class="tier-number__input" :size="sizeTier" aria-label="切换阈值" />
                  <NumberFieldIncrement class="tier-number__btn" :size="sizeTier">
                    <Plus :size="12" />
                  </NumberFieldIncrement>
                </NumberFieldContent>
              </NumberField>
            </div>
            <span v-else class="tier-fixed">固定</span>
          </ShadcnSettingsRow>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tier-timeline {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 6px 0 12px;
}

.tier-timeline__top {
  display: flex;
  align-items: center;
  gap: 12px;
}

.tier-tabs {
  display: grid;
  flex: 1;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2px;
  min-width: 0;
  padding: 3px;
  border: 1px solid var(--ui-line-faint, var(--ui-line-soft, #eef0f4));
  border-radius: var(--plume-control-radius, var(--radius-control, 8px));
  background: var(--ui-panel-soft, #f7f8fa);
}

.tier-tab {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 1px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: calc(var(--plume-control-radius, var(--radius-control, 8px)) - 2px);
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background var(--dur-hover, 0.18s) ease, border-color var(--dur-hover, 0.18s) ease,
    box-shadow var(--dur-hover, 0.18s) ease;
}

.tier-tab:hover {
  background: var(--ui-hover-soft, rgb(0 0 0 / 0.035));
}

.tier-tab.is-selected {
  border-color: color-mix(in srgb, var(--ui-accent, #0891b2) 32%, var(--ui-line, #e2e5ea));
  background: var(--ui-panel, #fff);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.06);
}

.tier-tab__name {
  overflow: hidden;
  color: var(--ui-ink-dim, #6b7280);
  font-size: var(--plume-size-control-font, 0.875rem);
  font-weight: 600;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tier-tab.is-selected .tier-tab__name {
  color: var(--ui-ink, #18202b);
}

.tier-tab__side {
  overflow: hidden;
  color: var(--ui-ink-mute, #8c95a3);
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 3px);
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tier-tab__sep {
  margin: 0 2px;
  opacity: 0.7;
}

.tier-timeline__reset {
  flex: none;
  color: var(--ui-ink-dim, #6b7280);
}

.tier-rail {
  padding: 0 7px;
}

.tier-rail__track {
  position: relative;
  display: flex;
  height: 22px;
  align-items: center;
  touch-action: none;
}

.tier-rail__fill {
  position: absolute;
  top: 50%;
  right: 0;
  left: 0;
  height: 10px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--ui-line-faint, var(--ui-line-soft, #eef0f4));
  transform: translateY(-50%);
}

.tier-seg {
  position: absolute;
  top: 0;
  bottom: 0;
  min-width: 1px;
  padding: 0;
  border: 0;
  cursor: pointer;
  transition: background var(--dur-hover, 0.18s) ease;
}

.tier-seg.is-low {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 16%, var(--ui-panel, #fff));
}

.tier-seg.is-mid {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 28%, var(--ui-panel, #fff));
}

.tier-seg.is-high {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 40%, var(--ui-panel, #fff));
}

:global(.dark) .tier-seg.is-low {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 26%, var(--ui-panel, #fff));
}

:global(.dark) .tier-seg.is-mid {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 38%, var(--ui-panel, #fff));
}

:global(.dark) .tier-seg.is-high {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 50%, var(--ui-panel, #fff));
}

.tier-seg.is-selected {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ui-accent, #0891b2) 55%, transparent);
}

.tier-handle {
  position: absolute;
  top: 50%;
  z-index: 2;
  display: flex;
  width: 13px;
  height: 20px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1.5px solid var(--ui-accent, #0891b2);
  border-radius: 5px;
  background: var(--ui-panel, #fff);
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.14);
  transform: translate(-50%, -50%);
  cursor: pointer;
  touch-action: none;
  transition: box-shadow var(--dur-hover, 0.18s) ease, background var(--dur-hover, 0.18s) ease;
}

.tier-handle i {
  width: 3px;
  height: 8px;
  border-radius: 999px;
  background: var(--ui-accent, #0891b2);
  opacity: 0.6;
}

.tier-handle:hover {
  box-shadow: 0 0 0 3px var(--ui-accent-soft, rgb(8 145 178 / 0.12)), 0 1px 3px rgb(0 0 0 / 0.14);
}

.tier-handle:active {
  cursor: grabbing;
}

.tier-handle.is-selected,
.tier-handle.is-dragging {
  background: var(--ui-accent, #0891b2);
}

.tier-handle.is-selected i,
.tier-handle.is-dragging i {
  background: var(--ui-panel, #fff);
  opacity: 0.92;
}

.tier-handle.is-dragging {
  box-shadow: 0 0 0 4px var(--ui-accent-soft, rgb(8 145 178 / 0.12)), 0 1px 4px rgb(0 0 0 / 0.18);
}

.tier-handle:focus-visible {
  outline: 2px solid var(--ui-accent-ring, rgb(8 145 178 / 0.6));
  outline-offset: 2px;
}

.tier-rail__ticks {
  position: relative;
  height: 14px;
  margin-top: 5px;
}

.tier-rail__ticks span {
  position: absolute;
  top: 0;
  color: var(--ui-ink-mute, #8c95a3);
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 4px);
  font-variant-numeric: tabular-nums;
  transform: translateX(-50%);
}

.tier-rail__ticks span.is-start {
  left: 0;
  transform: none;
}

.tier-rail__ticks span.is-end {
  right: 0;
  transform: none;
}

.tier-detail {
  padding-top: 12px;
  border-top: 1px solid var(--ui-line-faint, var(--ui-line-soft, #eef0f4));
}

.tier-detail__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}

.tier-detail__name {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--ui-ink, #18202b);
  font-size: var(--plume-size-control-font, 0.875rem);
  font-weight: 600;
  line-height: 1.4;
}

.tier-detail__dot {
  display: block;
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 999px;
  background: var(--ui-accent, #0891b2);
}

.tier-detail__dot.is-low {
  opacity: 0.35;
}

.tier-detail__dot.is-mid {
  opacity: 0.6;
}

.tier-detail__meta {
  overflow: hidden;
  color: var(--ui-ink-mute, #8c95a3);
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 3px);
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tier-detail__sep {
  margin: 0 4px;
  opacity: 0.7;
}

.tier-detail__controls {
  min-width: 0;
}

.tier-detail__controls :deep(.shadcn-settings-row:first-child) {
  padding-top: 0;
}

.tier-detail__controls :deep(.shadcn-settings-row:last-child) {
  padding-bottom: 0;
}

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

@media (max-width: 640px) {
  .tier-timeline__top {
    flex-wrap: wrap;
  }

  .tier-tabs {
    flex-basis: 100%;
  }

  .tier-timeline__reset {
    margin-left: auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tier-tab,
  .tier-seg,
  .tier-handle {
    transition: none;
  }
}
</style>
