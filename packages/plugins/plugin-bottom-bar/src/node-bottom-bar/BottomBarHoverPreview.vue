<script setup lang="ts">
import { useUiComponent } from '@plume-canvas/canvas-render'
import type { RefTile } from '../refTiles'
import { ICON_EXPAND } from './icons'

defineProps<{
  livePreviewTile: RefTile | null
  previewPos: { left: number; top: number; above: boolean }
  previewBox: { width: number; height: number }
  cardImageOf: (tile: { url?: string; kind?: string | null }) => string
  /**
   * 这张卡片当前有什么问题（用户 2026-12-03）：在预览图下方补一行说明，
   * 上面缩略图保持原样。空 = 没问题，不占地方。
   */
  previewIssue?: { level: string; text: string } | undefined
}>()

const emit = defineEmits<{
  enter: []
  leave: []
  mediaReady: [tileKey: string, width: number, height: number]
  openFullscreen: [tile: RefTile]
}>()

const Button = useUiComponent('Button')
</script>

<template>
  <Teleport to="body">
    <div
      v-if="livePreviewTile"
      class="nb-hover-preview"
      :class="{ 'is-below': !previewPos.above }"
      :style="{
        left: previewPos.left + 'px',
        top: previewPos.top + 'px',
        width: previewBox.width + 'px',
        /*
         * 高度不写死（用户 2026-12-03）：写死之后只要媒体比盒子矮一点点，
         * 上下就会露出背景色，看着像黑边框。现在盒子高度由媒体自己撑出来。
         */
        transform: previewPos.above ? 'translateY(-100%)' : undefined,
      }"
      @pointerenter="emit('enter')"
      @pointerleave="emit('leave')"
    >
      <!--
        缩略图单独包一层（用户 2026-12-03）：全屏按钮要贴在**图**的右下角，
        不能掉进下面的说明条里。说明条高度会随文案变化，所以按钮必须相对图定位。
      -->
      <div class="nb-hover-preview-frame">
      <video
        v-if="livePreviewTile.kind === 'video' && livePreviewTile.url"
        class="nb-hover-preview-media"
        data-media="video"
        :src="livePreviewTile.url"
        @loadedmetadata="(ev: Event) => emit('mediaReady', livePreviewTile!.key, (ev.target as HTMLVideoElement).videoWidth, (ev.target as HTMLVideoElement).videoHeight)"
        autoplay
        muted
        loop
        playsinline
      />
      <img
        v-else-if="cardImageOf(livePreviewTile)"
        class="nb-hover-preview-media"
        data-media="image"
        :src="cardImageOf(livePreviewTile)"
        :alt="livePreviewTile.label"
        @load="(ev: Event) => emit('mediaReady', livePreviewTile!.key, (ev.target as HTMLImageElement).naturalWidth, (ev.target as HTMLImageElement).naturalHeight)"
      />
      <span v-else class="nb-hover-preview-empty">（无预览）</span>
      <!--
        全屏按钮（用户 2026-11-07）：secondary + icon-xs + rounded-full。
        底栏只负责摆到右下角；形状/底色/悬停一律交给组件库。
        放在缩略图容器里 —— 说明条在容器外，按钮就不会被文字挤走。
      -->
      <Button variant="secondary" size="icon-xs"
        class="nb-hover-preview-open rounded-full"
        type="button"
        :aria-label="'全屏预览 ' + livePreviewTile.label"
        :title="'全屏预览 ' + livePreviewTile.label"
        @click.stop="emit('openFullscreen', livePreviewTile)"
      >
        <span aria-hidden="true" v-html="ICON_EXPAND" />
      </Button>
      </div>
      <!--
        问题说明（用户 2026-12-03）：贴在缩略图下方，不遮图、不改变预览方向。
        error = 发不出去（红）；warn = 这类连多了（琥珀）。
      -->
      <p
        v-if="previewIssue"
        class="nb-hover-preview-issue"
        :class="{ 'is-warn': previewIssue.level === 'warn' }"
      >
        <!-- 图标用内联 SVG（用户 2026-12-03）：不用打出来的符号，也不用 CSS 画 -->
        <svg
          class="nb-hover-preview-issue-icon"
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
        {{ previewIssue.text }}
      </p>
    </div>
  </Teleport>
</template>
