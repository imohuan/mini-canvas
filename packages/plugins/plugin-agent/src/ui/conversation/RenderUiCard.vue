<script setup lang="ts">
/**
 * render_ui 的观察卡：默认展开，可折叠；HTML 跑在 HtmlCardFrame 的 sandbox 里。
 */
import { ref } from 'vue'
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-vue-next'
import HtmlCardFrame from '../render/HtmlCardFrame.vue'

withDefaults(
  defineProps<{
    title?: string
    html: string
  }>(),
  { title: '' },
)

const open = ref(true)
</script>

<template>
  <div class="ac-render-ui">
    <button
      type="button"
      class="ac-render-ui-head"
      :aria-expanded="open"
      @click="open = !open"
    >
      <Sparkles :size="14" class="ac-render-ui-icon" aria-hidden="true" />
      <span class="ac-render-ui-title">{{ title || 'UI 观察卡' }}</span>
      <ChevronDown v-if="open" :size="14" class="ac-render-ui-caret" aria-hidden="true" />
      <ChevronRight v-else :size="14" class="ac-render-ui-caret" aria-hidden="true" />
    </button>
    <div v-if="open" class="ac-render-ui-body">
      <p v-if="!html.trim()" class="ac-render-ui-empty">这张卡没有 HTML 内容。</p>
      <HtmlCardFrame v-else :html="html" :title="title" />
    </div>
  </div>
</template>

<style scoped>
.ac-render-ui {
  margin: 6px 0 4px;
  border: 1px solid var(--ui-line, #363636);
  border-radius: 10px;
  background: var(--ui-panel, rgb(255 255 255 / 0.03));
  overflow: hidden;
}

.ac-render-ui-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  background: transparent;
  color: var(--ui-ink, #f7f7f7);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.ac-render-ui-head:hover {
  background: var(--ui-hover-soft, rgb(255 255 255 / 0.04));
}

.ac-render-ui-icon {
  flex: none;
  color: var(--ui-accent, #8ab4f8);
}

.ac-render-ui-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.ac-render-ui-caret {
  flex: none;
  color: var(--ui-ink-dim, #919191);
}

.ac-render-ui-body {
  padding: 0 10px 10px;
}

.ac-render-ui-empty {
  margin: 0;
  padding: 8px 0;
  font-size: 12px;
  color: var(--ui-ink-dim, #919191);
}
</style>
