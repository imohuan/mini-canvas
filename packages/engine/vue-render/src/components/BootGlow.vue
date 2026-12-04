<script setup lang="ts">
/**
 * BootGlow —— 「墨光呼吸」加载画面（启动应用 / 打开画布 共用）。
 *
 * 用户 2026-12-04 从几个候选里点选的就是这一版：不要转圈、不要进度条、不要一堆字，
 * 只有一层缓慢呼吸的青紫色柔光 + 字标 + 一条流动细线。启动页与「正在打开画布…」
 * 必须长得一样 —— 打开画布本来就只是同一件事的下半程，两套皮肤会让人以为出了两个系统。
 *
 * 三条实现约束：
 * - 纯 CSS 动画，零图片零 JS 计时器：它要在首屏、内核还没起来时就画出来，
 *   不能依赖任何画布服务或主题插件；
 * - 暗 / 亮两套：html 上的 dark 类跟着切；两个场景本来就是一半暗一半亮；
 * - 尊重减少动态效果：系统开了 reduce-motion 就只留静态柔光与字标。
 */
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    /** 屏幕中央的说明文字，例如「正在启动应用…」「正在打开画布…」 */
    message?: string
    /** 字标下面的小字（默认留空：只有字标，最安静） */
    caption?: string
    /** 慢启动的补充提示；为空时不占位 */
    hint?: string
    /** 尺寸档：cover 用于整页，compact 用于卡片/小容器 */
    size?: 'cover' | 'compact'
  }>(),
  { message: '', caption: 'canvas for ideas', hint: '', size: 'cover' },
)

/** 字标：PLUME 拆开渲染，每个字母各自呼吸 */
const letters = computed(() => ['P', 'L', 'U', 'M', 'E'])
</script>

<template>
  <div class="boot-glow" :class="'is-' + size" role="status" aria-live="polite">
    <div class="bg-glow bg-glow--cyan" aria-hidden="true" />
    <div class="bg-glow bg-glow--violet" aria-hidden="true" />

    <div class="core">
      <div class="word" aria-hidden="true">
        <span v-for="(ch, i) in letters" :key="i" class="word-ch" :style="{ animationDelay: i * 0.18 + 's' }">{{ ch }}</span>
      </div>
      <div v-if="caption" class="caption">{{ caption }}</div>

      <div class="rule" aria-hidden="true"><i /></div>

      <div v-if="message" class="message">{{ message }}</div>
      <div v-if="hint" class="hint">{{ hint }}</div>
    </div>
  </div>
</template>

<style scoped>
.boot-glow {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  min-height: 100vh;
  overflow: hidden;
  /* 暗色：近黑底。亮色由下面的 html:not(.dark) 分支覆盖 */
  background: var(--boot-bg, #0b0d10);
  color: var(--boot-word, #e8edf3);
  font: 13px/1.6 system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif;
  isolation: isolate;
}
.boot-glow.is-compact {
  min-height: 0;
}

/* —— 两层柔光：一青一紫，慢慢呼吸 —— */
.bg-glow {
  position: absolute;
  border-radius: 50%;
  pointer-events: none;
  filter: blur(6px);
  animation: boot-breathe 3.2s ease-in-out infinite;
  z-index: 0;
}
.bg-glow--cyan {
  width: min(560px, 74vmin);
  aspect-ratio: 1;
  background: radial-gradient(circle, var(--boot-cyan-strong, rgb(34 211 238 / 0.22)), var(--boot-cyan-soft, rgb(8 145 178 / 0.08)) 45%, transparent 70%);
}
.bg-glow--violet {
  width: min(400px, 56vmin);
  aspect-ratio: 1;
  background: radial-gradient(circle, var(--boot-violet, rgb(139 92 246 / 0.18)), transparent 70%);
  animation-delay: -1.4s;
}

.core {
  position: relative;
  z-index: 1;
  text-align: center;
  padding: 0 20px;
}

/* —— 字标 —— */
.word {
  display: flex;
  justify-content: center;
  gap: 0.22em;
  padding-left: 0.22em;
  font-size: clamp(22px, 4.2vw, 32px);
  font-weight: 300;
  letter-spacing: 0.06em;
  line-height: 1.2;
  color: var(--boot-word, #e8edf3);
}
.word-ch {
  display: inline-block;
  animation: boot-letter 4.6s ease-in-out infinite;
}

.caption {
  margin-top: 6px;
  font-size: 11px;
  letter-spacing: 0.24em;
  text-transform: uppercase;
  color: var(--boot-caption, #6b7583);
}

/* —— 流动细线 —— */
.rule {
  position: relative;
  width: clamp(160px, 34vw, 230px);
  height: 1px;
  margin: 22px auto 12px;
  overflow: hidden;
  background: var(--boot-rule, rgb(255 255 255 / 0.09));
}
.rule i {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 46%;
  background: linear-gradient(90deg, transparent, var(--boot-rule-lit, #22d3ee), transparent);
  animation: boot-rule 2.1s ease-in-out infinite;
}
.boot-glow.is-compact .rule {
  margin: 14px auto 8px;
}

.message {
  font-size: 12px;
  color: var(--boot-message, #9aa4b2);
}
.hint {
  max-width: 30em;
  margin: 8px auto 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--boot-hint, #5f6875);
  animation: boot-fade 0.6s ease-out both;
}

/* —— 亮色 —— */
:global(html:not(.dark)) .boot-glow {
  --boot-bg: #f3f5f7;
  --boot-word: #101828;
  --boot-caption: #8a94a3;
  --boot-rule: rgb(16 24 40 / 0.09);
  --boot-rule-lit: #0891b2;
  --boot-message: #5b6675;
  --boot-hint: #8a94a3;
  --boot-cyan-strong: rgb(8 145 178 / 0.16);
  --boot-cyan-soft: rgb(8 145 178 / 0.06);
  --boot-violet: rgb(124 58 237 / 0.12);
}

@keyframes boot-breathe {
  0%, 100% { transform: scale(1); opacity: 0.55; }
  50% { transform: scale(1.12); opacity: 0.95; }
}
/* 字标极轻的明暗起伏：让“在动”可见，但不抢注意力 */
@keyframes boot-letter {
  0%, 100% { opacity: 0.72; }
  50% { opacity: 1; }
}
@keyframes boot-rule {
  0% { left: -50%; }
  100% { left: 100%; }
}
@keyframes boot-fade {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}

@media (prefers-reduced-motion: reduce) {
  .bg-glow,
  .word-ch,
  .rule i,
  .hint {
    animation: none;
  }
}
</style>
