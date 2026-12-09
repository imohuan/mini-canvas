<script setup lang="ts">
/**
 * iframe 里的 <plume-tool-param-group>。
 *
 * 这里只画摘要按钮；真正的参数面板由宿主在主页面弹出，避免被 iframe 宽度裁剪。
 * 用户在宿主改了值后，宿主沿同一条桥回写到审批 values。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { ToolParamDef } from '@plume-canvas/kernel'

interface CardContext {
  params?: unknown
  values?: unknown
}

interface AnchorRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

interface CardApi {
  onContext?: (fn: (ctx: CardContext) => void) => void
  setValues?: (values: Record<string, unknown>) => void
  openParams?: (rect: AnchorRect) => void
  closeParams?: () => void
  ready?: () => void
  resize?: (height: number) => void
}

const props = withDefaults(
  defineProps<{
    params?: ToolParamDef[]
    values?: Record<string, unknown>
    disabled?: boolean
    idPrefix?: string
  }>(),
  { params: () => [], values: () => ({}), disabled: false, idPrefix: 'a2ui-html' },
)

const trigger = ref<HTMLButtonElement | null>(null)
const currentParams = ref<ToolParamDef[]>([...props.params])
const currentValues = ref<Record<string, unknown>>({ ...props.values })

function labelOf(p: ToolParamDef): string {
  const value = currentValues.value[p.key]
  if (value === undefined || value === null || value === '') return ''
  const option = p.options?.find((item) => item.value === value)
  return option ? option.label : String(value)
}

const summary = computed(() => {
  const rows = currentParams.value
  if (!rows.length) return ''
  const changed: string[] = []
  for (const p of rows) {
    const value = currentValues.value[p.key]
    if (value === undefined || value === null || value === '') continue
    if (p.default !== undefined && String(p.default) === String(value)) continue
    const label = labelOf(p)
    if (!label) continue
    const hasOptions = (p.options?.length ?? 0) > 0
    const name = (p.label ?? '').trim()
    changed.push(!hasOptions && name ? name + ' ' + label : label)
  }
  if (changed.length === 0) return '参数'
  if (changed.length <= 2) return changed.join(' · ')
  return changed.slice(0, 2).join(' · ') + ' +' + (changed.length - 2)
})

function applyContext(ctx: CardContext): void {
  if (Array.isArray(ctx.params)) currentParams.value = ctx.params as ToolParamDef[]
  if (ctx.values && typeof ctx.values === 'object' && !Array.isArray(ctx.values)) {
    currentValues.value = { ...(ctx.values as Record<string, unknown>) }
  }
}

function api(): CardApi | undefined {
  return (window as Window & { api?: CardApi }).api
}

function openParams(): void {
  const el = trigger.value
  if (!el || props.disabled || !currentParams.value.length) return
  const r = el.getBoundingClientRect()
  api()?.openParams?.({
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  })
}

function closeParams(): void {
  api()?.closeParams?.()
}

onMounted(() => {
  const bridge = api()
  bridge?.onContext?.(applyContext)
  bridge?.ready?.()
  window.addEventListener('scroll', closeParams, true)
  window.addEventListener('resize', closeParams)
  requestAnimationFrame(() => {
    bridge?.resize?.(Math.ceil(document.body.getBoundingClientRect().height) + 1)
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', closeParams, true)
  window.removeEventListener('resize', closeParams)
})
</script>

<template>
  <div v-if="currentParams.length" class="plume-a2ui-params">
    <button
      ref="trigger"
      type="button"
      class="plume-a2ui-trigger"
      aria-haspopup="dialog"
      :aria-label="summary || '参数'"
      :disabled="disabled"
      @click="openParams"
    >
      <span class="plume-a2ui-glyph" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="6" width="18" height="12" rx="2" />
        </svg>
      </span>
      <span class="plume-a2ui-text">{{ summary || '参数' }}</span>
      <span class="plume-a2ui-arrow" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </span>
    </button>
  </div>
</template>

<style scoped>
.plume-a2ui-params {
  width: min(420px, 100%);
  color: var(--ui-ink, #18202b);
}
.plume-a2ui-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  max-width: 100%;
  padding: 4px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ui-ink, #18202b);
  font-size: 13px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
}
.plume-a2ui-trigger:hover:not(:disabled) {
  background: var(--ui-hover, rgb(0 0 0 / 0.06));
}
.plume-a2ui-trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.plume-a2ui-trigger:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--ui-accent, #0891b2) 60%, transparent);
  outline-offset: 1px;
}
.plume-a2ui-glyph,
.plume-a2ui-arrow {
  display: inline-flex;
  flex: none;
  width: 16px;
  height: 16px;
}
.plume-a2ui-glyph {
  color: var(--ui-ink-dim, #6b7280);
}
.plume-a2ui-arrow {
  color: var(--ui-ink-mute, #8c95a3);
}
.plume-a2ui-glyph svg,
.plume-a2ui-arrow svg {
  width: 100%;
  height: 100%;
}
.plume-a2ui-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
