<script setup lang="ts">
/**
 * PluginCard —— 插件管理页的一张卡片。
 *
 * 页面负责拼数据与动作，这里只画。整卡点击只在 card.primaryAction 存在时生效；
 * 卡片底部的真实按钮始终可单独操作（卸载这类动作不会被整卡点击误触）。
 */
import { computed } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Download,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-vue-next'
import type {
  PluginManagerCardView,
  PluginServerTone,
} from './pluginCardTypes'

const props = defineProps<{
  card: PluginManagerCardView
  /** 只有「已装」页允许出现卸载；市场、可更新、本机页只保留安装/更新。 */
  allowUninstall?: boolean
}>()
const emit = defineEmits<{
  (e: 'action', key: string): void
  (e: 'detail', id: string): void
}>()

const Badge = useUiComponent('Badge')
const Button = useUiComponent('Button')
const Card = useUiComponent('Card')
const CardDescription = useUiComponent('CardDescription')

const clickable = computed(() => Boolean(props.card.primaryAction) && props.card.busy !== true)

const HEAD_ACTION_KINDS = new Set([
  'install',
  'npm-install',
  'npm-update',
  'uninstall',
  'npm-uninstall',
])

function actionKind(key: string): string {
  const sep = key.indexOf(':')
  return sep < 0 ? key : key.slice(0, sep)
}

/** 卸载有两个来源：自带/本地插件用 uninstall，NPM 插件用 npm-uninstall。 */
function isUninstallAction(key: string): boolean {
  const kind = actionKind(key)
  return kind === 'uninstall' || kind === 'npm-uninstall'
}

/** 右上角最多两个按钮：安装 / 更新 / 卸载。重装等低频动作留在详情里。 */
const headActions = computed(() =>
  props.card.actions
    .filter((action) => HEAD_ACTION_KINDS.has(actionKind(action.key)))
    .filter((action) => props.allowUninstall === true || !isUninstallAction(action.key))
    .slice(0, 2),
)

/** 安装状态交给右上角按钮表达；只有处理中、失败这类需要提醒的状态才写字。 */
const QUIET_STATUS = new Set(['已安装', '未安装', '自带', '可更新'])
const showStatus = computed(
  () => Boolean(props.card.status) && !QUIET_STATUS.has(props.card.status),
)

/** 图标位：取名字的首字，中文、英文都行 */
const initial = computed(() => {
  const name = props.card.title.trim().replace(/^[@#\s]+/, '')
  return (name[0] || '?').toUpperCase()
})

function serverVariant(tone: PluginServerTone): 'secondary' | 'destructive' | 'outline' {
  if (tone === 'err') return 'destructive'
  if (tone === 'on') return 'secondary'
  return 'outline'
}

function iconOf(key: string) {
  const kind = actionKind(key)
  if (kind === 'install' || kind === 'npm-install') return Plus
  if (kind === 'reinstall') return RotateCcw
  if (kind === 'uninstall' || kind === 'npm-uninstall') return Trash2
  return Download
}

function statusIcon() {
  if (props.card.busy || props.card.status === '处理中' || props.card.status === '安装中') return Loader2
  if (props.card.tone === 'err' || props.card.tone === 'warn') return AlertTriangle
  if (props.card.tone === 'on') return CheckCircle2
  return Circle
}

function onCardClick(): void {
  if (clickable.value && props.card.primaryAction) {
    emit('action', props.card.primaryAction)
    return
  }
  emit('detail', props.card.id)
}

function onAction(key: string): void {
  if (props.card.busy) return
  emit('action', key)
}
</script>

<template>
  <Card
    size="sm"
    class="pm-card"
    :class="[
      'pm-card--' + card.tone,
      { 'is-clickable': clickable, 'is-busy': card.busy },
    ]"
    :data-plugin-id="card.id"
    :data-plugin-status="card.status"
    :aria-busy="card.busy ? 'true' : undefined"
    :title="clickable ? card.clickHint : '点击查看插件详情'"
    @click="onCardClick"
  >
    <div class="pm-card-row">
      <div class="pm-card-icon" aria-hidden="true">{{ initial }}</div>

      <div class="pm-card-body">
        <div class="pm-card-heading">
          <div class="pm-card-title" :title="card.title">{{ card.title }}</div>
          <span v-if="showStatus" class="pm-status" :class="'pm-status--' + card.tone">
            <component
              :is="statusIcon()"
              :class="{ 'pm-spin': card.busy }"
              :size="12"
              aria-hidden="true"
            />
            {{ card.status }}
          </span>
          <span v-if="card.versionDiff" class="pm-card-meta">
            <span class="pm-ver-old">{{ card.versionDiff.from }}</span>
            <span class="pm-ver-arrow" aria-hidden="true">→</span>
            <span class="pm-ver-new">{{ card.versionDiff.to }}</span>
          </span>
          <span v-else-if="card.meta" class="pm-card-meta" :title="card.meta">{{ card.meta }}</span>
          <Badge
            v-if="card.server"
            :variant="serverVariant(card.server.tone)"
            class="pm-badge pm-badge--server"
            :class="'is-' + card.server.tone"
          >
            {{ card.server.text }}
          </Badge>
        </div>

        <!-- 描述独占一行：用插件自己的 plume.description，不放 npm 包名 -->
        <CardDescription class="pm-card-desc">{{ card.description }}</CardDescription>

        <!-- 更新说明独占一行：目标版本的 plume.changelog；没写时明确显示暂无 -->
        <p v-if="card.versionDiff" class="pm-card-notes">
          <span class="pm-card-notes-label">更新内容</span>
          <span class="pm-card-notes-text">{{ card.updateNotes || '暂无更新说明' }}</span>
        </p>

        <p v-if="card.error" class="pm-card-msg is-error" role="alert">{{ card.error }}</p>
        <p v-else-if="card.warning" class="pm-card-msg is-warn">{{ card.warning }}</p>
        <p v-if="card.note" class="pm-card-msg">{{ card.note }}</p>
        <p v-if="card.footerNote" class="pm-card-msg is-ok">{{ card.footerNote }}</p>
      </div>

      <div v-if="headActions.length" class="pm-card-head-actions">
        <Button
          v-for="action in headActions"
          :key="action.key"
          :variant="action.variant || 'default'"
          size="xs"
          type="button"
          class="pm-card-head-action"
          :disabled="action.disabled || card.busy"
          :title="action.title"
          :aria-label="action.ariaLabel || action.label + '：' + card.title"
          :data-action="action.key"
          :data-icon-only="isUninstallAction(action.key) ? 'true' : undefined"
          :data-variant="action.variant || 'default'"
          @click.stop="onAction(action.key)"
        >
          <Loader2
            v-if="card.busyAction && card.busyAction === action.key"
            class="pm-spin"
            :size="12"
            aria-hidden="true"
          />
          <component v-else :is="iconOf(action.key)" :size="12" aria-hidden="true" />
          <template v-if="!isUninstallAction(action.key)">{{ action.label }}</template>
        </Button>
      </div>
    </div>
  </Card>
</template>

<style scoped>
/* 列表行（用户口径 2026-12-31）：整页统一列表形式，不再做宫格。
   行内依次是：图标 / 标题与版本 / 描述（独占一行）/ 更新内容（独占一行）/ 操作按钮。 */
.pm-card {
  position: relative;
  min-width: 0;
  padding: 0;
  overflow: hidden;
  border-radius: calc(var(--radius, 0.625rem) + 2px);
  border: 1px solid var(--ui-line, rgb(0 0 0 / 0.1));
  background: var(--ui-panel, var(--card, #fff));
  /* 暗色下 --ui-panel 和设置面板同色，单靠描边会糊在一起；提亮 6% 拉开层次。 */
  background: color-mix(in srgb, var(--ui-panel, #fff) 94%, var(--ui-ink, #000) 6%);
  box-shadow: var(--ui-shadow-e1, 0 2px 10px rgb(0 0 0 / 0.06));
  transition:
    border-color 0.18s ease,
    box-shadow 0.18s ease,
    background 0.18s ease;
}

.pm-card.is-clickable { cursor: pointer; }
.pm-card.is-clickable:hover {
  border-color: var(--ui-line-strong, rgb(0 0 0 / 0.14));
  background: color-mix(in srgb, var(--ui-panel, #fff) 89%, var(--ui-ink, #000) 11%);
  box-shadow: var(--ui-shadow-e2, 0 12px 28px rgb(0 0 0 / 0.07));
}
.pm-card.is-busy { cursor: progress; }

.pm-card--err {
  border-color: var(--ui-danger, #ef4444);
}
.pm-card--warn {
  border-color: var(--ui-warn, #b45309);
}

.pm-card-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: start;
  gap: 12px;
  min-width: 0;
  padding: 12px 14px;
}

.pm-card-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--ui-line-soft, rgb(0 0 0 / 0.06));
  border-radius: 9px;
  background: var(--ui-accent-soft, rgb(8 145 178 / 0.12));
  color: var(--ui-accent-hover, #0e7490);
  font-size: 13px;
  font-weight: 750;
  letter-spacing: -0.02em;
}

.pm-card--off .pm-card-icon,
.pm-card--builtin .pm-card-icon {
  background: var(--ui-veil, rgb(0 0 0 / 0.05));
  color: var(--ui-ink-dim, #6b7280);
}

.pm-card--err .pm-card-icon {
  background: var(--ui-danger-soft, rgb(239 68 68 / 0.1));
  color: var(--ui-danger, #ef4444);
}
.pm-card--warn .pm-card-icon {
  background: var(--ui-warn-soft, rgb(245 158 11 / 0.16));
  color: var(--ui-warn, #b45309);
}

.pm-card-body {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

.pm-card-heading {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  align-items: center;
  gap: 8px;
}

.pm-card-title {
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  font-weight: 650;
  line-height: 1.35;
  color: var(--ui-ink, #18202b);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pm-status {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.pm-status--on { color: var(--ui-accent-hover, #0e7490); }
.pm-status--off { color: var(--ui-ink-mute, #8c95a3); }
.pm-status--warn { color: var(--ui-warn, #b45309); }
.pm-status--err { color: var(--ui-danger, #ef4444); }
.pm-status--builtin { color: var(--ui-ink-mute, #8c95a3); }

.pm-card-meta {
  display: inline-flex;
  min-width: 0;
  flex: none;
  align-items: center;
  gap: 4px;
  margin: 0;
  overflow: hidden;
  font-size: 11px;
  color: var(--ui-ink-mute, #8c95a3);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pm-ver-old {
  color: var(--ui-danger, #ef4444);
  text-decoration: line-through;
  text-decoration-thickness: 1px;
}

.pm-ver-arrow {
  margin: 0 2px;
  color: var(--ui-ink-mute, #8c95a3);
  font-weight: 650;
}

.pm-ver-new {
  color: var(--ui-accent-hover, #0e7490);
  font-weight: 650;
}

.pm-card-head-action {
  flex: none;
  height: 28px;
  padding-inline: 10px;
  font-size: 12px;
}

.pm-card-head-action[data-icon-only='true'] {
  padding-inline: 8px;
}

.pm-card-head-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  align-self: start;
}

.pm-card-head-action[data-variant='destructive'] {
  background: transparent;
  color: var(--ui-danger, #ef4444);
  box-shadow: none;
}

.pm-card-head-action[data-variant='destructive']:hover {
  background: var(--ui-danger-soft, rgb(239 68 68 / 0.12));
}

.pm-badge {
  height: 18px;
  padding: 0 6px;
  border-radius: 6px;
  font-size: 10.5px;
  font-weight: 650;
  line-height: 1;
}

/* 描述：独立一行，最多两行；不显示 npm 包名 */
.pm-card-desc {
  display: -webkit-box;
  overflow: hidden;
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--ui-ink-dim, #6b7280);
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow-wrap: anywhere;
}

/* 更新内容：位于描述下方，独占一行；多行说明保留换行 */
.pm-card-notes {
  display: flex;
  min-width: 0;
  align-items: flex-start;
  gap: 6px;
  margin: 1px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--ui-ink-dim, #6b7280);
}

.pm-card-notes-label {
  flex: none;
  padding: 0 6px;
  border-radius: 5px;
  background: var(--ui-accent-soft, rgb(8 145 178 / 0.1));
  color: var(--ui-accent-hover, #0e7490);
  font-size: 10.5px;
  font-weight: 650;
  line-height: 1.55;
}

.pm-card-notes-text {
  min-width: 0;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.pm-badge--server.is-on {
  color: var(--ui-accent-hover, #0e7490) !important;
  background: var(--ui-accent-soft, rgb(8 145 178 / 0.1)) !important;
}

.pm-badge--server.is-warn {
  color: var(--ui-warn, #b45309) !important;
  background: var(--ui-warn-soft, rgb(245 158 11 / 0.14)) !important;
}

.pm-card-msg {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--ui-ink-dim, #6b7280);
}

.pm-card-msg.is-error { color: var(--ui-danger, #ef4444); }
.pm-card-msg.is-warn { color: var(--ui-warn, #b45309); }
.pm-card-msg.is-ok { color: var(--ui-accent-hover, #0e7490); }

.pm-spin { animation: pm-spin 0.9s linear infinite; }
@keyframes pm-spin { to { transform: rotate(360deg); } }

@media (prefers-reduced-motion: reduce) {
  .pm-card,
  .pm-spin {
    animation: none;
    transition: none;
  }
}
</style>
