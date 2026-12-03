<script setup lang="ts">
import { useUiComponent } from '@plume-canvas/canvas-render'
import { VueDraggable } from 'vue-draggable-plus'
import { formatVideoDuration, videoOverLimit, type RefTile } from '../refTiles'

defineProps<{
  refTiles: RefTile[]
  loadingTiles: Record<string, boolean>
  brokenTiles: Record<string, boolean>
  dragging: boolean
  ctrlDragging: boolean
  slotsDropHot: boolean
  cardImageOf: (tile: { url?: string; kind?: string | null }) => string
  cardTooltip: (tile: RefTile) => string
  slotErrorOf: (tile: { key: string }) => string
  /**
   * 每张卡片的「为什么不能用」（用户 2026-12-03）。
   *
   * error = 模型不吃这种素材，发不出去；warn = 这类连多了，多出来的用不上。
   * 卡片上据此换颜色与角标，hover 时在预览框下方给出整句说明。
   */
  tileIssueMap?: Map<string, { level: string; text: string }>
}>()

const emit = defineEmits<{
  dragEnd: [payload: Event]
  reorder: [next?: Array<{ key?: string }>]
  dragStart: []
  clickCapture: [ev: MouseEvent]
  keydown: [ev: KeyboardEvent]
  previewEnter: [tile: RefTile, rect: DOMRect]
  previewLeave: []
  cardClick: [tile: RefTile]
  cardDblClick: [tile: RefTile]
  slotDragOver: [ev: DragEvent]
  slotDragLeave: [ev: DragEvent]
  slotDrop: [ev: DragEvent]
  clearBroken: [key: string]
  markBroken: [key: string]
  audioPlay: [tile: RefTile]
  atPointerDown: [tile: RefTile]
  atClick: [tile: RefTile]
  removePointerDown: [tile: RefTile]
}>()

const Button = useUiComponent('Button')
const Tooltip = useUiComponent('Tooltip')
const TooltipContent = useUiComponent('TooltipContent')
const TooltipProvider = useUiComponent('TooltipProvider')
const TooltipTrigger = useUiComponent('TooltipTrigger')
</script>

<template>
  <VueDraggable
    v-if="refTiles.length > 0"
    class="nb-cards"
    :class="{ 'is-drop-hot': slotsDropHot }"
    :model-value="refTiles"
    :animation="180"
    ghost-class="nb-card--ghost"
    chosen-class="nb-card--chosen"
    drag-class="nb-card--drag"
    :force-fallback="true"
    filter=".nb-remove"
    :prevent-on-filter="false"
    @end="(payload: Event) => emit('dragEnd', payload)"
    @update:model-value="(next: RefTile[]) => emit('reorder', next.map((t) => ({ key: t.key })))"
    @start="emit('dragStart')"
    @click.capture="(ev: MouseEvent) => emit('clickCapture', ev)"
    @keydown="(ev: KeyboardEvent) => emit('keydown', ev)"
  >
    <div
      v-for="tile in refTiles"
      :key="tile.key"
      :data-tile-key="tile.key"
      :data-tile-name="tile.label"
      tabindex="0"
      class="nb-card"
      :class="{
        'is-pending': tile.pending,
        'is-invalid': tile.invalid,
        'is-unsupported': tileIssueMap?.get(tile.key)?.level === 'error',
        'is-over-limit': tileIssueMap?.get(tile.key)?.level === 'warn',
      }"
      :style="tile.pending ? 'cursor: pointer' : ''"
      :aria-label="cardTooltip(tile)"
      @pointerenter="(ev: PointerEvent) => emit('previewEnter', tile, (ev.currentTarget as HTMLElement).getBoundingClientRect())"
      @pointerleave="emit('previewLeave')"
      @click.stop="tile.pending ? emit('cardClick', tile) : undefined"
      @dblclick.stop.prevent="emit('cardDblClick', tile)"
      @dragover.stop.prevent="emit('slotDragOver', $event)"
      @dragleave.stop="emit('slotDragLeave', $event)"
      @drop.stop.prevent="emit('slotDrop', $event)"
    >
      <TooltipProvider :delay-duration="220" :disabled="dragging || ctrlDragging">
        <Tooltip>
          <TooltipTrigger as-child>
            <span class="nb-card-clip">
              <img
                v-if="cardImageOf(tile) && !tile.pending"
                class="nb-card-img"
                :src="cardImageOf(tile)"
                :alt="tile.label"
                draggable="false"
                :data-broken="brokenTiles[tile.key] ? '1' : undefined"
                @load="emit('clearBroken', tile.key)"
                @error="emit('markBroken', tile.key)"
              />
              <span
                v-if="!tile.pending && tile.kind === 'video' && !loadingTiles[tile.key]"
                class="nb-card-play"
                aria-hidden="true"
              >
                <svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M8 5.5v13l11-6.5z" /></svg>
              </span>
              <span
                v-if="!tile.pending && cardImageOf(tile) && loadingTiles[tile.key]"
                class="nb-card-media-state"
                :class="{ 'is-broken': brokenTiles[tile.key] }"
                aria-hidden="true"
              >
                <span class="nb-card-media-spinner" v-if="!brokenTiles[tile.key]" />
                <span v-else class="nb-card-media-lost">!</span>
              </span>
              <span v-else-if="tile.pending" class="nb-card-pending">
                <span class="nb-card-placeholder" data-kind="resource" aria-hidden="true" />
                <span class="nb-card-plus" aria-hidden="true">+</span>
              </span>
              <!--
                视频 / 音频没有缩略图时，中间统一显示**播放**图标（用户 2026-11-06）；
                文本仍用自己的类型图标。
              -->
              <span
                v-else-if="tile.kind === 'video' || tile.kind === 'audio'"
                class="nb-card-fallback nb-card-fallback--play"
                :data-kind="tile.kind"
                aria-hidden="true"
              >
                <svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M8 5.5v13l11-6.5z" /></svg>
              </span>
              <span
                v-else-if="tile.kind === 'text'"
                class="nb-card-fallback"
                data-kind="text"
                aria-hidden="true"
              />
              <span
                v-if="!tile.pending && tile.kind === 'video' && formatVideoDuration(tile.duration)"
                class="nb-card-duration"
                :class="{ 'is-over': videoOverLimit(tile.duration) }"
                aria-hidden="true"
              >{{ formatVideoDuration(tile.duration) }}</span>
              <span class="nb-card-index">{{ tile.index }}</span>
            </span>
            <span v-if="!tile.pending && !tile.invalid" class="nb-card-actions" aria-hidden="false">
              <Button variant="ghost" size="icon-xs"
                v-if="tile.kind === 'audio'"
                class="nb-card-act nb-card-play-act"
                type="button"
                :aria-label="'播放音频 ' + tile.label"
                @pointerdown.stop
                @click.stop="emit('audioPlay', tile)"
              >
                <svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M8 5.5v13l11-6.5z" /></svg>
              </Button>
              <Button variant="ghost" size="icon-xs"
                class="nb-card-act nb-card-at"
                type="button"
                :aria-label="'插入标签 @' + tile.label"
                @pointerdown.stop="emit('atPointerDown', tile)"
                @click.stop="emit('atClick', tile)"
              >@</Button>
            </span>
            <span v-if="slotErrorOf(tile)" class="nb-slot-error">{{ slotErrorOf(tile) }}</span>
            <!--
              模型不收这种素材（用户 2026-12-03）：
              右上角一颗红色感叹号；鼠标停到卡片上时变成本来的关闭（移除）按钮。
              两个按钮叠在同一条 CSS 格子里，hover 只换可见的那一个，位置不跳。
            -->
            <span
              v-if="tileIssueMap?.get(tile.key)"
              class="nb-card-warn"
              :class="{ 'is-warn': tileIssueMap?.get(tile.key)?.level === 'warn' }"
              role="img"
              :aria-label="tileIssueMap?.get(tile.key)?.text"
            >
              <!--
                图标与预览条下方那颗保持一致（用户 2026-12-03）：
                圆圈 + 竖杠 + 圆点。以前只有竖杠和点，落在圆底里像一根线。
              -->
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.4"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9.2" />
                <line x1="12" y1="7.4" x2="12" y2="13" />
                <circle cx="12" cy="16.4" r="1" fill="currentColor" stroke="none" />
              </svg>
            </span>
            <Button variant="ghost" size="icon-xs"
              v-if="!tile.pending"
              class="nb-card-hit"
              type="button"
              :aria-label="'聚焦节点 ' + tile.label + '（双击）'"
            />
            <Button variant="ghost" size="icon-sm"
              v-if="!tile.pending"
              class="nb-remove"
              type="button"
              :aria-label="'移除素材 ' + tile.label + '（断开连线）'"
              title="移除素材（断开连线）"
              @pointerdown.stop.prevent="emit('removePointerDown', tile)"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{{ cardTooltip(tile) }}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  </VueDraggable>
</template>
