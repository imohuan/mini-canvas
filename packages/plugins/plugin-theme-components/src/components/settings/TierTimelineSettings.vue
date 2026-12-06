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
const compareOriginal = ref(false)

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
  compareOriginal.value = false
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

const ticks = computed(() =>
  [0.5, 1, 2, 3].filter((tickValue) => tickValue >= model.value.minZoom - 1e-6),
)

function tickClass(tickValue: number): Record<string, boolean> {
  const percent = percentOf(tickValue)
  return { 'is-start': percent < 4, 'is-end': percent > 96 }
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

function onKeyframePointerDown(id: TierTimelineId, event: PointerEvent): void {
  if (id === 'low') {
    selectTier(id)
    return
  }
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
  compareOriginal.value = false
}

const previewBlur = computed(() => {
  if (compareOriginal.value) return 0
  const upscale = Math.max(0, 180 / Math.max(1, sideDraft.value) - 1)
  const sizeBlur = upscale * 0.55
  const qualityBlur = ((95 - qualityDraft.value) / 95) * 0.35
  return Math.min(1.6, sizeBlur + qualityBlur)
})

const previewFilter = computed(
  () => 'blur(' + previewBlur.value.toFixed(2) + 'px) saturate(' + (compareOriginal.value ? 1 : 0.94 + qualityDraft.value / 900) + ')',
)

const memoryLabel = computed(() => {
  const mb = memoryMb(sideDraft.value)
  return '≈ ' + mb.toFixed(mb < 10 ? 1 : 0) + ' MB'
})
</script>

<template>
  <div v-if="spec" class="tier-timeline" :data-tier-section="sectionId">
    <div class="tier-timeline__head">
      <div>
        <p class="tier-timeline__hint">
          拖圆点改切换点，点色块选档位。
        </p>
        <div class="tier-timeline__legend" aria-hidden="true">
          <span class="is-low"><i></i>低清</span>
          <span class="is-mid"><i></i>中清</span>
          <span class="is-high"><i></i>高清</span>
          <span class="is-selected"><i></i>选中区间</span>
        </div>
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

    <div class="tier-timeline__canvas">
      <div class="tier-timeline__ruler">
        <span class="tier-timeline__rail" aria-hidden="true"></span>
        <button
          v-for="id in model.order"
          :key="'kf-' + id"
          type="button"
          class="tier-keyframe"
          :class="['is-' + id, { 'is-selected': selected === id }]"
          :style="keyframeStyle(id)"
          :aria-label="model.tiers[id].name + '切换点 ' + formatZoom(model.tiers[id].threshold)"
          :title="id === 'low' ? '低清固定从最小缩放开始' : '拖动改切换点'"
          @pointerdown="onKeyframePointerDown(id, $event)"
        >
          <i></i>
        </button>
      </div>

      <div
        ref="timelineEl"
        class="tier-timeline__track"
        role="group"
        aria-label="画布缩放档位时间轴"
      >
        <button
          v-for="id in model.order"
          :key="'range-' + id"
          type="button"
          class="tier-range"
          :class="['is-' + id, { 'is-selected': selected === id }]"
          :style="intervalStyle(id)"
          :aria-label="model.tiers[id].name + '生效区间'"
          @pointerdown.stop="selectTier(id)"
        >
          <span>{{ model.tiers[id].short }}</span>
        </button>
      </div>

      <div class="tier-timeline__ticks" aria-hidden="true">
        <span
          v-for="tickValue in ticks"
          :key="tickValue"
          :class="tickClass(tickValue)"
          :style="{ left: percentOf(tickValue) + '%' }"
        >
          {{ tickValue }}×
        </span>
      </div>
    </div>

    <p class="tier-timeline__foot">
      <span>{{ formatZoom(model.minZoom) }} 最小缩放</span>
      <span>关键帧之间就是这一档的生效区间</span>
      <span>{{ formatZoom(model.maxZoom) }} 最大缩放</span>
    </p>

    <div class="tier-detail">
      <div class="tier-detail__head">
        <span class="tier-detail__dot" :class="'is-' + selected"></span>
        <div class="tier-detail__title">
          <strong>{{ selectedTier.name }}</strong>
          <span>
            生效区间 {{ formatZoom(selectedRange[0]) }} – {{ formatZoom(selectedRange[1]) }}
            <template v-if="selected === 'low'">（固定起点）</template>
          </span>
        </div>
        <Button variant="outline" size="sm" @click="compareOriginal = !compareOriginal">
          {{ compareOriginal ? '回到当前档' : '对比原图' }}
        </Button>
      </div>

      <div class="tier-detail__body">
        <div class="tier-preview">
          <div class="tier-preview__art" :style="{ filter: previewFilter }">
            <svg viewBox="0 0 320 180" role="img" aria-label="档位效果示意">
              <rect width="320" height="180" fill="var(--ui-panel-soft)" />
              <circle cx="246" cy="46" r="28" fill="var(--ui-warn)" opacity="0.68" />
              <path d="M0 154 L72 92 L132 132 L204 78 L320 154 Z" fill="var(--ui-accent)" opacity="0.34" />
              <path d="M0 174 L92 122 L170 158 L254 108 L320 148 L320 180 L0 180 Z" fill="var(--ui-ink)" opacity="0.16" />
              <g fill="var(--ui-panel)" opacity="0.5">
                <circle cx="64" cy="48" r="3" />
                <circle cx="92" cy="38" r="2" />
                <circle cx="128" cy="54" r="2.5" />
              </g>
            </svg>
            <span class="tier-preview__badge">
              {{ compareOriginal ? '原图（仅预览）' : sideDraft + ' × ' + sideDraft + ' 上限' }}
            </span>
            <span class="tier-preview__cross">{{ compareOriginal ? 'ORIGINAL' : '画布显示变体' }}</span>
          </div>
          <p class="tier-preview__meta">
            <span>估算解码内存 <strong>{{ memoryLabel }}</strong></span>
            <span>{{ compareOriginal ? '编辑、裁剪、导出使用这一份' : '只影响画布显示' }}</span>
          </p>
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

    <div class="tier-overview" role="group" aria-label="三档总览">
      <button
        v-for="id in model.order"
        :key="'card-' + id"
        type="button"
        class="tier-overview__card"
        :class="['is-' + id, { 'is-selected': selected === id }]"
        @click="selectTier(id)"
      >
        <span class="tier-overview__dot"></span>
        <span class="tier-overview__name">{{ model.tiers[id].name }}</span>
        <span class="tier-overview__side">{{ model.tiers[id].maxSide }}px</span>
        <span class="tier-overview__range">
          {{ formatZoom(tierRange(model, id)[0]) }} – {{ formatZoom(tierRange(model, id)[1]) }}
        </span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.tier-timeline {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 0 14px;
}

.tier-timeline__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.tier-timeline__hint {
  margin: 0 0 6px;
  font-size: var(--ui-text-sm, 11px);
  line-height: 1.55;
  color: var(--ui-ink-dim, #6b7280);
}

.tier-timeline__legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: var(--ui-text-xs, 10px);
  color: var(--ui-ink-mute, #8c95a3);
}

.tier-timeline__legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.tier-timeline__legend i {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--ui-ink-mute, #8c95a3);
}

.tier-timeline__legend .is-low i {
  background: var(--ui-accent, #0891b2);
  opacity: 0.35;
}

.tier-timeline__legend .is-mid i {
  background: var(--ui-accent, #0891b2);
  opacity: 0.6;
}

.tier-timeline__legend .is-high i {
  background: var(--ui-accent, #0891b2);
}

.tier-timeline__legend .is-selected i {
  background: transparent;
  border: 1px solid var(--ui-accent, #0891b2);
}

.tier-timeline__reset {
  flex: none;
  color: var(--ui-ink-dim, #6b7280);
}

.tier-timeline__canvas {
  position: relative;
  padding: 2px 6px 0;
}

.tier-timeline__ruler {
  position: relative;
  height: 22px;
}

.tier-timeline__rail {
  position: absolute;
  top: 17px;
  right: 0;
  left: 0;
  height: 1px;
  background: var(--ui-line, #e2e5ea);
}

.tier-timeline__track {
  position: relative;
  height: 22px;
  margin-top: 7px;
  border-radius: 999px;
  touch-action: none;
}

.tier-range {
  position: absolute;
  top: 0;
  bottom: 0;
  min-width: 2px;
  padding: 0 6px;
  border: 1px solid color-mix(in srgb, var(--ui-accent, #0891b2) 16%, var(--ui-line, #e2e5ea));
  border-radius: 999px;
  overflow: hidden;
  color: var(--ui-ink-dim, #6b7280);
  font-size: var(--ui-text-xs, 10px);
  font-weight: 600;
  line-height: 20px;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--dur-hover, 0.18s) ease, box-shadow var(--dur-hover, 0.18s) ease,
    color var(--dur-hover, 0.18s) ease;
}

.tier-range.is-low {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 12%, var(--ui-panel, #fff));
}

.tier-range.is-mid {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 19%, var(--ui-panel, #fff));
}

.tier-range.is-high {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 26%, var(--ui-panel, #fff));
}

:global(.dark) .tier-range {
  border-color: color-mix(in srgb, var(--ui-accent, #0891b2) 38%, var(--ui-line, #e2e5ea));
}

:global(.dark) .tier-range.is-low {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 20%, var(--ui-panel, #fff));
}

:global(.dark) .tier-range.is-mid {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 27%, var(--ui-panel, #fff));
}

:global(.dark) .tier-range.is-high {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 34%, var(--ui-panel, #fff));
}

.tier-range.is-selected {
  color: var(--ui-ink, #18202b);
  border-color: var(--ui-accent, #0891b2);
  box-shadow: 0 0 0 1px var(--ui-accent-soft, rgb(8 145 178 / 0.12));
}

.tier-keyframe {
  position: absolute;
  top: 9px;
  z-index: 2;
  display: flex;
  width: 20px;
  height: 16px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  background: transparent;
  transform: translateX(-50%);
  cursor: ew-resize;
  touch-action: none;
}

.tier-keyframe i {
  display: block;
  width: 9px;
  height: 9px;
  flex: none;
  border: 2px solid var(--ui-ink-mute, #8c95a3);
  border-radius: 999px;
  background: var(--ui-panel, #fff);
  transition: border-color var(--dur-hover, 0.18s) ease, background var(--dur-hover, 0.18s) ease,
    box-shadow var(--dur-hover, 0.18s) ease, transform var(--dur-hover, 0.18s) ease;
}

.tier-keyframe::before {
  position: absolute;
  top: calc(50% + 5px);
  left: 50%;
  width: 1px;
  height: 7px;
  background: var(--ui-line, #e2e5ea);
  content: '';
  transform: translateX(-50%);
}

.tier-keyframe.is-selected::before {
  background: var(--ui-accent, #0891b2);
}

.tier-keyframe:not(.is-selected):hover i {
  border-color: var(--ui-ink-dim, #6b7280);
  transform: scale(1.15);
}

.tier-keyframe.is-low {
  cursor: pointer;
}

.tier-keyframe.is-low i {
  width: 7px;
  height: 7px;
  border-color: var(--ui-ink-mute, #8c95a3);
  background: var(--ui-ink-mute, #8c95a3);
}

.tier-keyframe.is-selected {
  z-index: 3;
}

.tier-keyframe.is-selected i {
  border-color: var(--ui-accent, #0891b2);
  background: var(--ui-accent, #0891b2);
  box-shadow: 0 0 0 3px var(--ui-accent-soft, rgb(8 145 178 / 0.12));
}

.tier-keyframe:focus-visible {
  outline: 2px solid var(--ui-accent-ring, rgb(8 145 178 / 0.6));
  outline-offset: 1px;
  border-radius: 999px;
}

.tier-timeline__ticks {
  position: relative;
  height: 15px;
  margin-top: 6px;
}

.tier-timeline__ticks span {
  position: absolute;
  top: 0;
  font-size: var(--ui-text-xs, 10px);
  color: var(--ui-ink-mute, #8c95a3);
  font-variant-numeric: tabular-nums;
  transform: translateX(-50%);
}

.tier-timeline__ticks span.is-start {
  transform: none;
}

.tier-timeline__ticks span.is-end {
  transform: translateX(-100%);
}

.tier-timeline__foot {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin: -2px 0 0;
  font-size: var(--ui-text-xs, 10px);
  color: var(--ui-ink-mute, #8c95a3);
}

.tier-detail {
  margin-top: 2px;
  padding-top: 12px;
  border-top: 1px solid var(--ui-line-faint, var(--ui-line-soft, #eef0f4));
}

.tier-detail__head {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.tier-detail__dot {
  width: 10px;
  height: 10px;
  flex: none;
  border-radius: 999px;
  background: var(--ui-accent, #0891b2);
}

.tier-detail__dot.is-low {
  opacity: 0.45;
}

.tier-detail__dot.is-mid {
  opacity: 0.7;
}

.tier-detail__title {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 1px;
}

.tier-detail__title strong {
  font-size: var(--ui-text-label, 12px);
  font-weight: 700;
  color: var(--ui-ink, #18202b);
}

.tier-detail__title span {
  font-size: var(--ui-text-xs, 10px);
  color: var(--ui-ink-mute, #8c95a3);
  font-variant-numeric: tabular-nums;
}

.tier-detail__body {
  display: grid;
  grid-template-columns: 180px minmax(0, 1fr);
  gap: 18px;
  margin-top: 10px;
}

.tier-preview {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 6px;
}

.tier-preview__art {
  position: relative;
  overflow: hidden;
  aspect-ratio: 16 / 9;
  border: 1px solid var(--ui-line, #e2e5ea);
  border-radius: var(--radius-row, 10px);
  background: var(--ui-panel-soft, #fff);
}

.tier-preview__art svg {
  display: block;
  width: 100%;
  height: 100%;
}

.tier-preview__badge,
.tier-preview__cross {
  position: absolute;
  padding: 2px 6px;
  border-radius: 999px;
  font-size: var(--ui-text-xs, 10px);
  line-height: 1.4;
  white-space: nowrap;
}

.tier-preview__badge {
  right: 7px;
  bottom: 7px;
  background: color-mix(in srgb, var(--ui-panel, #fff) 82%, transparent);
  color: var(--ui-ink, #18202b);
  border: 1px solid var(--ui-line-soft, #eef0f4);
}

.tier-preview__cross {
  top: 7px;
  left: 7px;
  color: var(--ui-ink-dim, #6b7280);
  background: color-mix(in srgb, var(--ui-panel, #fff) 72%, transparent);
}

.tier-preview__meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  font-size: var(--ui-text-xs, 10px);
  line-height: 1.45;
  color: var(--ui-ink-mute, #8c95a3);
}

.tier-preview__meta strong {
  color: var(--ui-ink-dim, #6b7280);
  font-weight: 600;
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

.tier-overview {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 2px;
}

.tier-overview__card {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  grid-template-areas:
    'dot name side'
    'dot range range';
  gap: 1px 7px;
  min-width: 0;
  padding: 9px 10px;
  border: 1px solid var(--ui-line, #e2e5ea);
  border-radius: var(--radius-control, 8px);
  background: var(--ui-panel, #fff);
  text-align: left;
  cursor: pointer;
  transition: border-color var(--dur-hover, 0.18s) ease, background var(--dur-hover, 0.18s) ease;
}

.tier-overview__card:hover {
  background: var(--ui-hover-soft, rgb(0 0 0 / 0.035));
}

.tier-overview__card.is-selected {
  border-color: var(--ui-accent, #0891b2);
  box-shadow: 0 0 0 1px var(--ui-accent-line, rgb(8 145 178 / 0.28));
}

.tier-overview__card.is-active .tier-overview__dot {
  box-shadow: 0 0 0 3px var(--ui-accent-soft, rgb(8 145 178 / 0.12));
}

.tier-overview__dot {
  grid-area: dot;
  align-self: center;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--ui-accent, #0891b2);
}

.tier-overview__card.is-low .tier-overview__dot {
  opacity: 0.45;
}

.tier-overview__card.is-mid .tier-overview__dot {
  opacity: 0.7;
}

.tier-overview__name {
  grid-area: name;
  min-width: 0;
  overflow: hidden;
  font-size: var(--ui-text-label, 12px);
  font-weight: 600;
  color: var(--ui-ink, #18202b);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tier-overview__side {
  grid-area: side;
  font-size: var(--ui-text-xs, 10px);
  color: var(--ui-ink-dim, #6b7280);
  font-variant-numeric: tabular-nums;
}

.tier-overview__range {
  grid-area: range;
  overflow: hidden;
  font-size: var(--ui-text-xs, 10px);
  color: var(--ui-ink-mute, #8c95a3);
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 640px) {
  .tier-detail__body {
    grid-template-columns: 1fr;
  }

  .tier-preview {
    max-width: 240px;
  }

  .tier-overview {
    grid-template-columns: 1fr;
  }

  .tier-timeline__foot span:nth-child(2) {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tier-range,
  .tier-overview__card {
    transition: none;
  }
}
</style>
