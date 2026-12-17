<script setup lang="ts">
/**
 * TierTrack —— 设置页里的「画布缩放分档」轨道。
 *
 * 一条轨道解决四件事，四个分档页共用：
 * - 档位标签直接写在色块里，点色块就是选档；
 * - 当前档的整段用实色强调，其他段按远近做浅色层次；
 * - 只有中间 / 右侧两个切换点能拖，低档从画布最小缩放开始，没有左手柄；
 * - 拖动手柄只改阈值，不改选择状态和别的字段。
 *
 * 这是纯展示件：不读 settings，不认 image / video / uiNode / loading 的字段名。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { formatZoom, percentToZoom, zoomToPercent } from './tierTimeline'

export interface TierTrackItem {
  id: string
  /** 色块里显示的字，必须短：低清 / 中清 / 高清 */
  label: string
  /** 无障碍名称与详情标题 */
  name: string
  /** 这一档开始生效的缩放值 */
  threshold: number
  /** 无障碍补充：尺寸或倍率 */
  detail?: string
}

const props = withDefaults(
  defineProps<{
    items: TierTrackItem[]
    minZoom: number
    maxZoom: number
    selected: string
    /** 哪些档位的起点有手柄；第一档通常没有 */
    handles?: string[]
    ariaLabel?: string
  }>(),
  {
    handles: () => [],
    ariaLabel: '画布缩放档位',
  },
)

const emit = defineEmits<{
  (e: 'select', id: string): void
  (e: 'move', id: string, zoom: number): void
  (e: 'commit'): void
}>()

const railEl = ref<HTMLElement | null>(null)
const drag = ref<{ id: string; pointerId: number } | null>(null)

const ranges = computed(() =>
  props.items.map((item, index) => {
    const start = index === 0 ? props.minZoom : item.threshold
    const end =
      index === props.items.length - 1 ? props.maxZoom : props.items[index + 1].threshold
    return { id: item.id, start, end }
  }),
)

function percentOf(zoom: number): number {
  return zoomToPercent(zoom, props.minZoom, props.maxZoom)
}

function intervalStyle(id: string): Record<string, string> {
  const range = ranges.value.find((item) => item.id === id)
  if (!range) return { left: '0%', width: '0%' }
  return {
    left: percentOf(range.start) + '%',
    width: Math.max(0, percentOf(range.end) - percentOf(range.start)) + '%',
  }
}

function keyframeStyle(id: string): Record<string, string> {
  const item = props.items.find((entry) => entry.id === id)
  return { left: percentOf(item?.threshold ?? props.maxZoom) + '%' }
}

function zoomFromEvent(event: PointerEvent): number {
  const el = railEl.value
  if (!el) return props.maxZoom
  const rect = el.getBoundingClientRect()
  const percent = rect.width > 0 ? ((event.clientX - rect.left) / rect.width) * 100 : 0
  return percentToZoom(percent, props.minZoom, props.maxZoom)
}

function startDrag(id: string, event: PointerEvent): void {
  event.preventDefault()
  event.stopPropagation()
  drag.value = { id, pointerId: event.pointerId }
  ;(event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId)
  emit('select', id)
}

function onPointerMove(event: PointerEvent): void {
  const current = drag.value
  if (!current || event.pointerId !== current.pointerId) return
  emit('move', current.id, zoomFromEvent(event))
}

function endDrag(event?: PointerEvent): void {
  if (!drag.value) return
  if (event && event.pointerId !== drag.value.pointerId) return
  drag.value = null
  emit('commit')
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

function nudge(id: string, delta: number): void {
  const item = props.items.find((entry) => entry.id === id)
  if (!item) return
  emit('move', id, Math.round((item.threshold + delta) * 100) / 100)
  emit('commit')
}

const ticks = computed(() =>
  [0.5, 1, 2].filter(
    (value) => value > props.minZoom + 0.02 && value < props.maxZoom - 0.02,
  ),
)

function ariaOf(item: TierTrackItem): string {
  const range = ranges.value.find((entry) => entry.id === item.id)
  const rangeText = range
    ? formatZoom(range.start) + ' 到 ' + formatZoom(range.end)
    : ''
  const detail = item.detail ? item.detail + '，' : ''
  return item.name + '，' + detail + rangeText
}
</script>

<template>
  <div class="tier-track">
    <div
      ref="railEl"
      class="tier-track__rail"
      role="group"
      :aria-label="ariaLabel"
    >
      <div class="tier-track__fill">
        <button
          v-for="item in items"
          :key="'seg-' + item.id"
          type="button"
          class="tier-seg"
          :class="['is-' + item.id, { 'is-selected': selected === item.id }]"
          :style="intervalStyle(item.id)"
          :aria-label="ariaOf(item)"
          :aria-pressed="selected === item.id"
          @click="emit('select', item.id)"
        >
          <span class="tier-seg__name">{{ item.label }}</span>
        </button>
      </div>
      <button
        v-for="id in handles"
        :key="'handle-' + id"
        type="button"
        class="tier-handle"
        :class="[
          'is-' + id,
          {
            'is-selected': selected === id,
            'is-dragging': drag?.id === id,
          },
        ]"
        :style="keyframeStyle(id)"
        :aria-label="
          (items.find((item) => item.id === id)?.name || id) +
          '切换点 ' +
          formatZoom(items.find((item) => item.id === id)?.threshold || minZoom)
        "
        title="拖动或按左右键调整"
        @pointerdown="startDrag(id, $event)"
        @keydown.left.prevent="nudge(id, -0.01)"
        @keydown.right.prevent="nudge(id, 0.01)"
      >
        <i></i>
      </button>
    </div>
    <div class="tier-track__ticks" aria-hidden="true">
      <span class="is-start">{{ formatZoom(minZoom) }}</span>
      <span
        v-for="tickValue in ticks"
        :key="tickValue"
        :style="{ left: percentOf(tickValue) + '%' }"
      >
        {{ tickValue }}×
      </span>
      <span class="is-end">{{ formatZoom(maxZoom) }}</span>
    </div>
  </div>
</template>

<style scoped>
.tier-track {
  padding: 0 6px;
}

.tier-track__rail {
  position: relative;
  display: flex;
  height: 32px;
  align-items: center;
  touch-action: none;
}

.tier-track__fill {
  position: absolute;
  top: 50%;
  right: 0;
  left: 0;
  height: 26px;
  overflow: hidden;
  border-radius: 8px;
  background: var(--ui-line-faint, var(--ui-line-soft, #eef0f4));
  transform: translateY(-50%);
}

.tier-seg {
  position: absolute;
  top: 0;
  bottom: 0;
  display: flex;
  min-width: 1px;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 0 8px;
  border: 0;
  color: var(--ui-ink-dim, #6b7280);
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 2px);
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--dur-hover, 0.18s) ease, color var(--dur-hover, 0.18s) ease;
}

.tier-seg__name {
  overflow: hidden;
  text-overflow: ellipsis;
}

.tier-seg.is-low {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 10%, var(--ui-panel, #fff));
}

.tier-seg.is-mid {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 18%, var(--ui-panel, #fff));
}

.tier-seg.is-high {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 26%, var(--ui-panel, #fff));
}

.tier-seg.is-low:hover {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 16%, var(--ui-panel, #fff));
}

.tier-seg.is-mid:hover {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 24%, var(--ui-panel, #fff));
}

.tier-seg.is-high:hover {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 32%, var(--ui-panel, #fff));
}

:global(.dark) .tier-seg.is-low {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 22%, var(--ui-panel, #fff));
}

:global(.dark) .tier-seg.is-mid {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 30%, var(--ui-panel, #fff));
}

:global(.dark) .tier-seg.is-high {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 38%, var(--ui-panel, #fff));
}

:global(.dark) .tier-seg.is-low:hover {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 28%, var(--ui-panel, #fff));
}

:global(.dark) .tier-seg.is-mid:hover {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 36%, var(--ui-panel, #fff));
}

:global(.dark) .tier-seg.is-high:hover {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 44%, var(--ui-panel, #fff));
}

.tier-seg.is-selected {
  background: var(--ui-accent, #0891b2);
  /* 强调色底 → 用「强调色上的文字」(--ui-accent-contrast)，
     不能用反色主按钮的前景色 (--ui-primary-ink)：用户把主按钮色改深、改浅时，
     这一行会跟着变色，而强调色底上的字该由强调色自己决定。 */
  color: var(--ui-accent-contrast, #fff);
}

.tier-seg.is-selected:hover {
  background: var(--ui-accent-hover, var(--ui-accent, #0891b2));
}

.tier-handle {
  position: absolute;
  top: 50%;
  z-index: 3;
  display: flex;
  width: 13px;
  height: 30px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1.5px solid var(--ui-accent, #0891b2);
  border-radius: 7px;
  background: var(--ui-panel, #fff);
  /* 主题色白名单: 投影的半透明黑 —— 投影强度与主题无关，换成主题色在暗色下会变成发光。 */
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.14);
  transform: translate(-50%, -50%);
  cursor: pointer;
  touch-action: none;
  transition: box-shadow var(--dur-hover, 0.18s) ease, background var(--dur-hover, 0.18s) ease;
}

.tier-handle i {
  width: 3px;
  height: 12px;
  border-radius: 999px;
  background: var(--ui-accent, #0891b2);
  opacity: 0.6;
}

.tier-handle:hover {
  /* 主题色白名单: 投影的半透明黑 —— 同上；前面的 var() 是主题色，只有投影部分写死。 */
  box-shadow: 0 0 0 3px var(--ui-accent-soft, rgb(8 145 178 / 0.12)), 0 1px 3px rgb(0 0 0 / 0.14);
}

.tier-handle:active {
  cursor: grabbing;
}

.tier-handle.is-selected i,
.tier-handle.is-dragging i {
  opacity: 1;
}

.tier-handle.is-selected,
.tier-handle.is-dragging {
  /* 主题色白名单: 投影的半透明黑 —— 同上。 */
  box-shadow: 0 0 0 3px var(--ui-accent-soft, rgb(8 145 178 / 0.12)), 0 1px 4px rgb(0 0 0 / 0.18);
}

.tier-handle.is-dragging {
  /* 主题色白名单: 投影的半透明黑 —— 同上。 */
  box-shadow: 0 0 0 4px var(--ui-accent-soft, rgb(8 145 178 / 0.12)), 0 1px 4px rgb(0 0 0 / 0.18);
}

.tier-handle:focus-visible {
  outline: 2px solid var(--ui-accent-ring, rgb(8 145 178 / 0.6));
  outline-offset: 2px;
}

.tier-track__ticks {
  position: relative;
  height: 12px;
  margin-top: 4px;
}

.tier-track__ticks span {
  position: absolute;
  top: 0;
  color: var(--ui-ink-mute, #8c95a3);
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 4px);
  font-variant-numeric: tabular-nums;
  transform: translateX(-50%);
}

.tier-track__ticks span.is-start {
  left: 0;
  transform: none;
}

.tier-track__ticks span.is-end {
  right: 0;
  transform: none;
}

@media (prefers-reduced-motion: reduce) {
  .tier-seg,
  .tier-handle {
    transition: none;
  }
}
</style>
