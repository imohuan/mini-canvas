<script setup lang="ts">
/**
 * PluginDetailPanel —— 插件详情二级面板：渲染 npm 包的 README（markdown）。
 * 交互对齐「平台」页：顶部 ← 返回插件列表。
 * markdown 用 marked 渲染、DOMPurify 过滤 XSS（README 来自 npm，内容不可信）。
 */
import { computed } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { Loader2 } from 'lucide-vue-next'
import { useUiComponent } from '@plume-canvas/canvas-render'
import type { PluginManagerService } from '../../../pluginManagerService'

const props = defineProps<{ s: PluginManagerService['state'] }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const Button = useUiComponent('Button')

/** 卡片元数据（标题/包名/plume 描述）来自 npm 插件目录，展示在 README 之前 */
const meta = computed(() => {
  const pkg = props.s.detailPkg
  if (!pkg) return null
  return { pkg }
})

const html = computed(() => {
  if (!props.s.detailReadme) return ''
  // marked 同步渲染；unsafe 的原始 html 由 DOMPurify 统一过滤
  return DOMPurify.sanitize(marked.parse(props.s.detailReadme, { async: false }) as string)
})
</script>

<template>
  <div class="pmp-detail">
    <Button variant="ghost" type="button" class="pmp-detail-back" @click="emit('close')">
      ← 返回插件列表
    </Button>
    <div v-if="meta" class="pmp-detail-meta">
      <code class="pmp-detail-pkg">{{ meta.pkg }}</code>
    </div>
    <div v-if="s.detailLoading" class="pmp-detail-loading">
      <Loader2 class="spin" :size="16" aria-hidden="true" />
      正在加载 README…
    </div>
    <div v-else-if="s.detailError" class="pmp-detail-error" role="alert">
      {{ s.detailError }}
    </div>
    <div v-else-if="!s.detailReadme" class="pmp-detail-empty">这个包没有 README。</div>
    <article v-else class="pmp-detail-readme" v-html="html" />
  </div>
</template>

<style scoped>
.pmp-detail {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 240px;
}
.pmp-detail-back {
  align-self: flex-start;
}
.pmp-detail-loading,
.pmp-detail-error,
.pmp-detail-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 24px 0;
  color: var(--ink-mute, #888);
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px);
}
.pmp-detail-error {
  color: var(--tone-err, #c44);
}
.pmp-detail-readme {
  /* 整页默认 user-select:none（app.css 桌面式口径），README 是内容文本要能复制（用户 2026-11-21） */
  user-select: text;
  -webkit-user-select: text;
  font-size: var(--plume-size-control-font, 0.875rem);
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.pmp-detail-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pmp-detail-pkg {
  user-select: text;
  -webkit-user-select: text;
  align-self: flex-start;
  padding: 2px 8px;
  border-radius: var(--plume-control-radius, 8px);
  background: var(--thumb-soft, rgba(127, 127, 127, 0.15));
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px);
}
.pmp-detail-plumedesc {
  margin: 0;
  font-size: var(--plume-size-control-font, 0.875rem);
  color: var(--ink, #374151);
}
.pmp-detail-readme :deep(h1),
.pmp-detail-readme :deep(h2),
.pmp-detail-readme :deep(h3) {
  font-size: calc(var(--plume-size-control-font, 0.875rem) + 2px);
  margin: 14px 0 8px;
}
.pmp-detail-readme :deep(p) {
  margin: 8px 0;
}
.pmp-detail-readme :deep(ul),
.pmp-detail-readme :deep(ol) {
  margin: 8px 0;
  padding-left: 20px;
}
/* Tailwind reset 清掉了 list-style，这里必须补回（用户 2026-11-21 实测列表没有符号） */
.pmp-detail-readme :deep(ul) {
  list-style: disc outside;
}
.pmp-detail-readme :deep(ol) {
  list-style: decimal outside;
}
.pmp-detail-readme :deep(li) {
  margin: 3px 0;
}
.pmp-detail-readme :deep(li > ul),
.pmp-detail-readme :deep(li > ol) {
  margin: 3px 0 3px 4px;
}
.pmp-detail-readme :deep(ul ul) {
  list-style: circle outside;
}
.pmp-detail-readme :deep(hr) {
  border: none;
  border-top: 1px solid var(--line, rgba(127, 127, 127, 0.3));
  margin: 14px 0;
}
.pmp-detail-readme :deep(a) {
  color: var(--brand, #4a90d9);
  text-decoration: underline;
  overflow-wrap: anywhere;
}
.pmp-detail-readme :deep(strong) {
  font-weight: 700;
}
.pmp-detail-readme :deep(table) {
  border-collapse: collapse;
  margin: 10px 0;
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px);
}
.pmp-detail-readme :deep(th),
.pmp-detail-readme :deep(td) {
  border: 1px solid var(--line, rgba(127, 127, 127, 0.3));
  padding: 4px 8px;
  text-align: left;
}
.pmp-detail-readme :deep(th) {
  background: var(--thumb-soft, rgba(127, 127, 127, 0.1));
}
.pmp-detail-readme :deep(code) {
  background: var(--thumb-soft, rgba(127, 127, 127, 0.15));
  padding: 1px 5px;
  border-radius: calc(var(--plume-control-radius, 8px) * 0.7);
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px);
}
.pmp-detail-readme :deep(pre) {
  background: var(--thumb-soft, rgba(127, 127, 127, 0.12));
  padding: 10px;
  border-radius: var(--plume-control-radius, 8px);
  overflow-x: auto;
  margin: 10px 0;
}
.pmp-detail-readme :deep(img) {
  max-width: 100%;
  border-radius: var(--plume-control-radius, 8px);
}
.pmp-detail-readme :deep(blockquote) {
  margin: 8px 0;
  padding-left: 12px;
  border-left: 3px solid var(--line, rgba(127, 127, 127, 0.3));
  color: var(--ink-mute, #888);
}
</style>
