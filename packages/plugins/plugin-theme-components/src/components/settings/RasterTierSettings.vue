<script setup lang="ts">
/**
 * 可视化节点分档：画布缩放 ⇄ iframe 渲染倍率。
 *
 * 字段来自 plugin-node-ui 的 uiNodeRaster*：
 * - 三档倍数：Tier1Scale / Tier2Scale / Tier3Scale（1/8 ~ 8 倍）
 * - 两个切换点：Tier3Zoom（进二档）、Tier2Zoom（进一档）
 *
 * 轨道和详情外壳复用 TierPanel；这里只做字段适配。
 */
import { computed, ref } from 'vue'
import type { SettingsPanelSource } from '@plume-canvas/canvas-render'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  componentConfig,
} from '@plume-canvas/ui-kit'
import ShadcnSettingsRow from './ShadcnSettingsRow.vue'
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
const SCALES = [0.125, 0.25, 0.5, 1, 2, 4, 8]
const SCALE_OPTIONS = SCALES.map((value) => ({
  value: String(value),
  label: value >= 1 ? value + ' 倍' : '1/' + Math.round(1 / value) + ' 倍（省性能）',
}))

const { tick, snapshot, write, commit } = useTierSettings(props.settings)

function num(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

const values = computed(() => {
  void tick.value
  return snapshot()
})

const bounds = computed<TierThresholdBounds>(() => {
  const minZoom = clamp(num(values.value.get('minZoom'), 0.2), 0.05, 0.95)
  const highBase = clamp(
    num(values.value.get('uiNodeRasterTier2Zoom'), 0.45),
    minZoom + 0.02,
    MAX_ZOOM - 0.05,
  )
  const mid = clamp(
    num(values.value.get('uiNodeRasterTier3Zoom'), 0.3),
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

function scaleOf(id: TierTimelineId): number {
  const fallback = id === 'low' ? 4 : id === 'mid' ? 2 : 1
  const suffix =
    id === 'low' ? 'Tier3Scale' : id === 'mid' ? 'Tier2Scale' : 'Tier1Scale'
  return num(values.value.get('uiNodeRaster' + suffix), fallback)
}

function scaleKey(id: TierTimelineId): string {
  const suffix =
    id === 'low' ? 'Tier3Scale' : id === 'mid' ? 'Tier2Scale' : 'Tier1Scale'
  return 'uiNodeRaster' + suffix
}

function scaleLabel(value: number): string {
  return value >= 1 ? value + '×' : '1/' + Math.round(1 / value) + '×'
}

const selected = ref<TierTimelineId>('high')

const selectedName = computed(() => {
  if (selected.value === 'low') return '三档 · 最清晰'
  if (selected.value === 'mid') return '二档 · 更清晰'
  return '一档 · 正常'
})

const selectedRange = computed<[number, number]>(() => {
  if (selected.value === 'low') return [bounds.value.minZoom, bounds.value.midThreshold]
  if (selected.value === 'mid') return [bounds.value.midThreshold, bounds.value.highThreshold]
  return [bounds.value.highThreshold, bounds.value.maxZoom]
})

const rangeText = computed(
  () => formatZoom(selectedRange.value[0]) + ' – ' + formatZoom(selectedRange.value[1]),
)

const currentScale = computed(() => scaleOf(selected.value))
const currentScaleLabel = computed(() => scaleLabel(currentScale.value) + ' 渲染')

const items = computed<TierTrackItem[]>(() => [
  {
    id: 'low',
    label: scaleLabel(scaleOf('low')),
    name: '三档',
    threshold: bounds.value.minZoom,
    detail: scaleLabel(scaleOf('low')) + ' 渲染',
  },
  {
    id: 'mid',
    label: scaleLabel(scaleOf('mid')),
    name: '二档',
    threshold: bounds.value.midThreshold,
    detail: scaleLabel(scaleOf('mid')) + ' 渲染',
  },
  {
    id: 'high',
    label: scaleLabel(scaleOf('high')),
    name: '一档',
    threshold: bounds.value.highThreshold,
    detail: scaleLabel(scaleOf('high')) + ' 渲染',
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

const sizeTier = computed(() => componentConfig.size)

function selectTier(id: string): void {
  selected.value = id as TierTimelineId
}

function writeThreshold(value: number): void {
  if (selected.value === 'low') return
  const key =
    selected.value === 'mid' ? 'uiNodeRasterTier3Zoom' : 'uiNodeRasterTier2Zoom'
  write(key, clampTierThreshold(selected.value, value, bounds.value))
}

function onMove(id: string, zoom: number): void {
  selectTier(id)
  writeThreshold(zoom)
}

function writeScale(value: unknown): void {
  write(scaleKey(selected.value), String(value))
}

function resetDefaults(): void {
  write('uiNodeRasterTier1Scale', '1')
  write('uiNodeRasterTier2Zoom', 0.45)
  write('uiNodeRasterTier2Scale', '2')
  write('uiNodeRasterTier3Zoom', 0.3)
  write('uiNodeRasterTier3Scale', '4')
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
    :title="selectedName"
    :range-text="rangeText"
    :meta-text="currentScaleLabel"
    :handles="['mid', 'high']"
    aria-label="可视化节点渲染分档"
    reset-title="恢复可视化节点分档默认值"
    @select="selectTier"
    @move="onMove"
    @commit="commit"
    @reset="resetDefaults"
  >
    <ShadcnSettingsRow
      label="渲染倍率"
      description="画布缩小时按倍数重绘界面。倍数越大越清楚，也越占内存。"
    >
      <Select :model-value="String(currentScale)" @update:model-value="writeScale">
        <SelectTrigger class="raster-scale" :size="sizeTier" aria-label="渲染倍率">
          <SelectValue placeholder="请选择" />
        </SelectTrigger>
        <SelectContent class="settings-floating-layer" position="popper" side="bottom">
          <SelectItem
            v-for="option in SCALE_OPTIONS"
            :key="option.value"
            :value="option.value"
            :size="sizeTier"
          >
            {{ option.label }}
          </SelectItem>
        </SelectContent>
      </Select>
    </ShadcnSettingsRow>

    <TierNumberControl
      label="切换阈值"
      :description="
        thresholdEditable
          ? '画布缩放到这个值时，从这里开始使用本档位。'
          : '三档从画布最小缩放开始，固定为 ' + formatZoom(bounds.minZoom) + '。'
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

<style scoped>
.raster-scale {
  width: 132px;
}
</style>
