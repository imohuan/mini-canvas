<script setup lang="ts">
/**
 * 图片 / 视频的「画布显示分档」适配层。
 *
 * 轨道、档位标签、选中高亮、拖动切换点都在 TierTrack / TierPanel 里，
 * 这里只负责两件事：
 * - 读写各自的 settings key（image* / video*）；
 * - 给出这一档的尺寸、清晰度和阈值控件。
 *
 * 图片第一档是「画布显示图」，有 DisplayMaxSide；视频第一档是原生帧，
 * 不额外缩尺寸，所以没有尺寸滑块。
 */
import { computed, ref, watch } from 'vue'
import type { SettingsPanelSource } from '@plume-canvas/canvas-render'
import TierNumberControl from './TierNumberControl.vue'
import TierPanel from './TierPanel.vue'
import type { TierTrackItem } from './TierTrack.vue'
import { tierSectionSpec } from './tierSection'
import {
  clampTierThreshold,
  formatZoom,
  memoryMb,
  tierQualityKey,
  tierRange,
  tierResetValues,
  tierSidePatch,
  tierThresholdKey,
  tierTimelineModel,
  type TierTimelineId,
  type TierTimelineModel,
} from './tierTimeline'
import { useTierSettings } from './useTierSettings'

const props = defineProps<{
  group: string
  settings: SettingsPanelSource
  sectionId: string
}>()

const spec = computed(() => tierSectionSpec(props.sectionId))
const prefix = computed(() => spec.value?.prefix ?? 'image')
const isVideo = computed(() => prefix.value === 'video')

const { tick, snapshot, write, commit } = useTierSettings(props.settings)

const model = computed<TierTimelineModel>(() => {
  void tick.value
  const values = snapshot()
  return tierTimelineModel(prefix.value, (key) => values.get(key), values.get('minZoom'))
})

const selected = ref<TierTimelineId>('high')
const selectedTier = computed(() => model.value.tiers[selected.value])
const selectedRange = computed(() => tierRange(model.value, selected.value))

const sideDraft = ref(0)
const qualityDraft = ref(model.value.quality)
const thresholdDraft = ref(model.value.minZoom)

watch(
  () => selectedTier.value.maxSide,
  (value) => {
    sideDraft.value = value ?? 0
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

function writeSide(value: number): void {
  if (selectedTier.value.maxSide === null) return
  sideDraft.value = value
  const patch = tierSidePatch(prefix.value, selected.value, value)
  for (const [key, next] of Object.entries(patch)) write(key, next)
}

function writeQuality(value: number): void {
  qualityDraft.value = value
  write(tierQualityKey(prefix.value), value)
}

function writeThreshold(value: number, id: TierTimelineId = selected.value): void {
  const key = tierThresholdKey(prefix.value, id)
  if (!key) return
  const next = clampTierThreshold(id, value, model.value)
  if (id === selected.value) thresholdDraft.value = next
  write(key, next)
}

function onMove(id: string, zoom: number): void {
  writeThreshold(zoom, id as TierTimelineId)
}

function selectTier(id: string): void {
  selected.value = id as TierTimelineId
}

function resetDefaults(): void {
  for (const [key, value] of tierResetValues(prefix.value)) write(key, value)
  commit()
  selected.value = 'high'
}

const thresholdEditable = computed(() => selected.value !== 'low')
const thresholdMin = computed(() =>
  selected.value === 'mid' ? model.value.minZoom + 0.01 : model.value.midThreshold + 0.01,
)
const thresholdMax = computed(() =>
  selected.value === 'mid' ? model.value.highThreshold - 0.01 : model.value.maxZoom - 0.05,
)

const items = computed<TierTrackItem[]>(() =>
  model.value.order.map((id) => {
    const tier = model.value.tiers[id]
    return {
      id,
      label: tier.short,
      name: tier.name,
      threshold: tier.threshold,
      detail: tier.maxSide === null ? '原生尺寸' : tier.maxSide + 'px',
    }
  }),
)

const rangeText = computed(
  () => formatZoom(selectedRange.value[0]) + ' – ' + formatZoom(selectedRange.value[1]),
)

const memoryLabel = computed(() => {
  const maxSide = selectedTier.value.maxSide
  if (maxSide === null) return '原生尺寸'
  const mb = memoryMb(maxSide)
  return '≈ ' + mb.toFixed(mb < 10 ? 1 : 0) + ' MB 内存'
})

const sideLabel = computed(() => (isVideo.value ? '最大帧尺寸' : '最大显示边'))
const sideDescription = computed(() =>
  isVideo.value
    ? '只限制画布上生成的预览帧；播放时仍然用原视频。'
    : '只限制画布上的显示尺寸；编辑、裁剪、导出仍然使用原图。',
)
const qualityLabel = computed(() => (isVideo.value ? '帧图清晰度' : '压缩质量'))
const qualityDescription = computed(() =>
  isVideo.value
    ? '数字大更清楚，生成和解码更重；数字小更省。'
    : '数字大更清楚，请求和解码更重；数字小更省，但细节会变软。',
)
</script>

<template>
  <TierPanel
    v-if="spec"
    :items="items"
    :min-zoom="model.minZoom"
    :max-zoom="model.maxZoom"
    :selected="selected"
    :section-id="sectionId"
    :title="selectedTier.name"
    :range-text="rangeText"
    :meta-text="memoryLabel"
    :handles="['mid', 'high']"
    :aria-label="spec.title + '缩放档位'"
    :reset-title="'恢复' + spec.title + '默认值'"
    @select="selectTier"
    @move="onMove"
    @commit="commit"
    @reset="resetDefaults"
  >
    <TierNumberControl
      v-if="selectedTier.maxSide !== null"
      :label="sideLabel"
      :description="sideDescription"
      :model-value="sideDraft"
      :min="64"
      :max="4096"
      :step="16"
      :aria-label="sideLabel"
      @update="writeSide"
      @commit="commit"
    />
    <TierNumberControl
      v-else
      label="最大帧尺寸"
      description="视频的第一档直接用原始画面，不再额外缩放。"
      :model-value="0"
      :min="0"
      :max="1"
      :step="1"
      fixed-text="原生尺寸，不额外缩放"
    />

    <TierNumberControl
      :label="qualityLabel"
      :description="qualityDescription"
      :model-value="qualityDraft"
      :min="1"
      :max="100"
      :step="1"
      :aria-label="qualityLabel"
      @update="writeQuality"
      @commit="commit"
    />

    <TierNumberControl
      label="切换阈值"
      :description="
        thresholdEditable
          ? '画布缩放到这个值时，从这里开始使用本档位。'
          : '低清档从画布最小缩放开始，固定为 ' + formatZoom(model.minZoom) + '，不能单独设切换点。'
      "
      :model-value="thresholdDraft"
      :min="thresholdMin"
      :max="thresholdMax"
      :step="0.01"
      :fixed-text="thresholdEditable ? '' : '固定为 ' + formatZoom(model.minZoom)"
      aria-label="切换阈值"
      @update="writeThreshold"
      @commit="commit"
    />
  </TierPanel>
</template>
