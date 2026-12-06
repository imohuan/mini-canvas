<script setup lang="ts">
/**
 * TierPanel —— 分档设置页的共同外壳。
 *
 * 上面一条 TierTrack，下面一块「当前档详情」；详情控件由调用方塞进默认插槽。
 * 四个分档页只换数据，不再各写一遍轨道、标题、区间、恢复默认和分割线。
 */
import { Button } from '@plume-canvas/ui-kit'
import { RotateCcw } from 'lucide-vue-next'
import TierTrack, { type TierTrackItem } from './TierTrack.vue'

withDefaults(
  defineProps<{
    items: TierTrackItem[]
    minZoom: number
    maxZoom: number
    selected: string
    sectionId: string
    title: string
    rangeText: string
    metaText?: string
    /** 档位说明：长句放这里换行，不挤占右上角的区间和按钮 */
    noteText?: string
    handles?: string[]
    ariaLabel?: string
    showReset?: boolean
    resetTitle?: string
  }>(),
  {
    handles: () => [],
    ariaLabel: '画布缩放档位',
    showReset: true,
    resetTitle: '恢复默认值',
    metaText: '',
    noteText: '',
  },
)

const emit = defineEmits<{
  (e: 'select', id: string): void
  (e: 'move', id: string, zoom: number): void
  (e: 'commit'): void
  (e: 'reset'): void
}>()
</script>

<template>
  <div class="tier-panel" :data-tier-section="sectionId">
    <TierTrack
      :items="items"
      :min-zoom="minZoom"
      :max-zoom="maxZoom"
      :selected="selected"
      :handles="handles"
      :aria-label="ariaLabel"
      @select="emit('select', $event)"
      @move="(id, zoom) => emit('move', id, zoom)"
      @commit="emit('commit')"
    />

    <div class="tier-detail">
      <div class="tier-detail__head">
        <strong class="tier-detail__name">
          <i class="tier-detail__dot" :class="'is-' + selected"></i>
          {{ title }}
        </strong>
        <div class="tier-detail__aside">
          <span class="tier-detail__meta">
            {{ rangeText }}
            <template v-if="metaText">
              <span class="tier-detail__sep">·</span>
              {{ metaText }}
            </template>
          </span>
          <Button
            v-if="showReset"
            variant="ghost"
            size="sm"
            class="tier-panel__reset"
            :title="resetTitle"
            @click="emit('reset')"
          >
            <RotateCcw :size="13" />
            恢复默认
          </Button>
        </div>
      </div>

      <p v-if="noteText" class="tier-detail__note">{{ noteText }}</p>

      <div class="tier-detail__controls">
        <slot />
      </div>
    </div>
  </div>
</template>

<style scoped>
.tier-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 0 10px;
}

.tier-panel__reset {
  flex: none;
  color: var(--ui-ink-dim, #6b7280);
}

.tier-detail {
  padding-top: 10px;
  border-top: 1px solid var(--ui-line-faint, var(--ui-line-soft, #eef0f4));
}

.tier-detail__head {
  display: flex;
  align-items: center;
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
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  color: var(--ui-ink-mute, #8c95a3);
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 3px);
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tier-detail__aside {
  display: flex;
  min-width: 0;
  flex: 0 1 auto;
  align-items: center;
  gap: 4px;
}

.tier-detail__sep {
  margin: 0 4px;
  opacity: 0.7;
}

.tier-detail__note {
  margin: 5px 0 0;
  color: var(--ui-ink-dim, #6b7280);
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 2px);
  line-height: 1.5;
  text-align: left;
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
</style>
