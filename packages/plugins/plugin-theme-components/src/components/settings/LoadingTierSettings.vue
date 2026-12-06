<script setup lang="ts">
/**
 * 节点加载态分档：画布缩放 ⇄ 加载动画的版式。
 *
 * 只有两个阈值，字段来自 plugin-theme-canvas 的 nodeLoading*：
 * - nodeLoadingTier3Zoom：低于它进第三档「极简」
 * - nodeLoadingTier2Zoom：低于它进第二档「精简」，高于它用「完整」
 *
 * 加载态不生成图片 / 视频，只换 DOM 和字号，所以没有尺寸、质量这些项。
 */
import { computed, ref } from 'vue'
import type { SettingsPanelSource } from '@plume-canvas/canvas-render'
import TierNumberControl from './TierNumberControl.vue'
import TierPanel from './TierPanel.vue'
import type { TierTrackItem } from './TierTrack.vue'
import {
  clampTierThreshold,
  formatZoom,
  type TierThresholdBounds,
  type TierTimelineId,
} from './tierTimeline'
import { useTierSettings } from './useTierSettings'

const props = defineProps<{
  group: string
  settings: SettingsPanelSource
  sectionId: string
}>()

const MAX_ZOOM = 3
const DEFAULT_MID = 0.35
const DEFAULT_HIGH = 0.6

const { tick, snapshot, write, commit } = useTierSettings(props.settings)

function num(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

const bounds = computed<TierThresholdBounds>(() => {
  void tick.value
  const values = snapshot()
  const minZoom = clamp(num(values.get('minZoom'), 0.2), 0.05, 0.95)
  const highBase = clamp(
    num(values.get('nodeLoadingTier2Zoom'), DEFAULT_HIGH),
    minZoom + 0.02,
    MAX_ZOOM - 0.05,
  )
  const mid = clamp(
    num(values.get('nodeLoadingTier3Zoom'), DEFAULT_MID),
    minZoom + 0.01,
    highBase - 0.01,
  )
  return {
    minZoom,
    maxZoom: MAX_ZOOM,
    midThreshold: mid,
    highThreshold: Math.max(highBase, mid + 0.01),
  }
})

const selected = ref<TierTimelineId>('high')

const names: Record<TierTimelineId, string> = {
  low: '极简',
  mid: '精简',
  high: '完整',
}

const descriptions: Record<TierTimelineId, string> = {
  low: '只留中心数字或光圈，不写状态词与阶段文案。',
  mid: '去掉耗时胶囊，进度数字小一号，保留状态词与文案。',
  high: '完整版式：状态词、耗时、大百分比、阶段文案和取消按钮都在。',
}

const selectedRange = computed<[number, number]>(() => {
  if (selected.value === 'low') return [bounds.value.minZoom, bounds.value.midThreshold]
  if (selected.value === 'mid') return [bounds.value.midThreshold, bounds.value.highThreshold]
  return [bounds.value.highThreshold, bounds.value.maxZoom]
})

const rangeText = computed(
  () => formatZoom(selectedRange.value[0]) + ' – ' + formatZoom(selectedRange.value[1]),
)

const items = computed<TierTrackItem[]>(() => [
  {
    id: 'low',
    label: names.low,
    name: names.low,
    threshold: bounds.value.minZoom,
    detail: descriptions.low,
  },
  {
    id: 'mid',
    label: names.mid,
    name: names.mid,
    threshold: bounds.value.midThreshold,
    detail: descriptions.mid,
  },
  {
    id: 'high',
    label: names.high,
    name: names.high,
    threshold: bounds.value.highThreshold,
    detail: descriptions.high,
  },
])

const thresholdEditable = computed(() => selected.value !== 'low')
const thresholdMin = computed(() =>
  selected.value === 'mid'
    ? bounds.value.minZoom + 0.01
    : bounds.value.midThreshold + 0.01,
)
const thresholdMax = computed(() =>
  selected.value === 'mid'
    ? bounds.value.highThreshold - 0.01
    : bounds.value.maxZoom - 0.05,
)
const thresholdDraft = computed(() =>
  selected.value === 'low'
    ? bounds.value.minZoom
    : selected.value === 'mid'
      ? bounds.value.midThreshold
      : bounds.value.highThreshold,
)

function selectTier(id: string): void {
  selected.value = id as TierTimelineId
}

function writeThreshold(value: number): void {
  if (selected.value === 'low') return
  const key =
    selected.value === 'mid' ? 'nodeLoadingTier3Zoom' : 'nodeLoadingTier2Zoom'
  write(key, clampTierThreshold(selected.value, value, bounds.value))
}

function onMove(id: string, zoom: number): void {
  selectTier(id)
  writeThreshold(zoom)
}

function resetDefaults(): void {
  write('nodeLoadingTier2Zoom', DEFAULT_HIGH)
  write('nodeLoadingTier3Zoom', DEFAULT_MID)
  commit()
  selected.value = 'high'
}
</script>

<template>
  <TierPanel
    :items="items"
    :min-zoom="bounds.minZoom"
    :max-zoom="bounds.maxZoom"
    :selected="selected"
    :section-id="sectionId"
    :title="names[selected]"
    :range-text="rangeText"
    :note-text="descriptions[selected]"
    :handles="['mid', 'high']"
    aria-label="节点加载态分档"
    reset-title="恢复加载态分档默认值"
    @select="selectTier"
    @move="onMove"
    @commit="commit"
    @reset="resetDefaults"
  >
    <TierNumberControl
      label="切换阈值"
      :description="
        thresholdEditable
          ? '画布缩放到这个值时，从这里开始使用本档位。'
          : '极简档从画布最小缩放开始，固定为 ' + formatZoom(bounds.minZoom) + '。'
      "
      :model-value="thresholdDraft"
      :min="thresholdMin"
      :max="thresholdMax"
      :step="0.01"
      :fixed-text="thresholdEditable ? '' : '固定为 ' + formatZoom(bounds.minZoom)"
      aria-label="切换阈值"
      @update="writeThreshold"
      @commit="commit"
    />
  </TierPanel>
</template>
