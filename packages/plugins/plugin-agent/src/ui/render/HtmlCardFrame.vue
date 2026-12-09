<script setup lang="ts">
/**
 * HtmlCardFrame —— 把模型给的 HTML 放进 sandbox iframe 里渲染。
 *
 * 只用于 `render_ui` 这种“观察卡”：不写回画布、不提交工具。
 * 允许外网图片 / 第三方脚本；不给 allow-same-origin，所以拿不到宿主 DOM、
 * cookie、localStorage。高度由面板自己上报，外层只负责夹到 maxHeight。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import A2UI_RUNTIME from 'virtual:a2ui-runtime'
import { paramsOverlayPosition, type ParamsOverlayRect } from './paramsOverlay.js'

const props = withDefaults(
  defineProps<{
    html: string
    title?: string
    maxHeight?: number
    values?: Record<string, unknown>
    params?: Array<Record<string, unknown>>
  }>(),
  { title: '', maxHeight: 420, values: () => ({}), params: () => [] },
)
const emit = defineEmits<{
  ready: []
  'set-values': [values: Record<string, unknown>]
  notify: [payload: { level: string; message: string }]
}>()

/** 每个实例一条随机令牌：只有带令牌的消息才认，防止 iframe 导航后的外网页冒充。 */
const nonce = 'a2ui-' + Math.random().toString(36).slice(2) + Date.now().toString(36)
/** 只有 srcdoc 换文档时的那次 load 才重新 init；用户点链接导航不重发 values。 */
let pendingLoad = true
const frame = ref<HTMLIFrameElement | null>(null)
const measured = ref(120)
const height = computed(() => Math.min(Math.max(measured.value, 40), props.maxHeight))
const ToolParamGroupPanel = useUiComponent('toolParamGroupPanel')
/** 老版本主题没有 Panel 时退回已有的参数组，至少不会弹出空白浮层。 */
const ToolParamGroupFallback = useUiComponent('toolParamGroup')
const overlayOpen = ref(false)
const overlayValues = ref<Record<string, unknown>>({})
const overlayStyle = ref<Record<string, string | number>>({})

function post(type: string, extra: Record<string, unknown> = {}): void {
  frame.value?.contentWindow?.postMessage({ type, token: nonce, ...extra }, '*')
}

function onMessage(ev: MessageEvent): void {
  if (ev.source !== frame.value?.contentWindow) return
  const d = ev.data as {
    type?: unknown
    height?: unknown
    values?: unknown
    rect?: unknown
    level?: unknown
    message?: unknown
    token?: unknown
  } | null
  if (d?.token !== nonce) return
  if (d?.type === 'canvas:card:ready') {
    emit('ready')
    return
  }
  if (d?.type === 'canvas:card:resize') {
    const h = Number(d.height)
    if (Number.isFinite(h) && h > 0) measured.value = h
    return
  }
  if (d?.type === 'canvas:card:set-values' && d.values && typeof d.values === 'object' && !Array.isArray(d.values)) {
    emit('set-values', { ...(d.values as Record<string, unknown>) })
    return
  }
  if (d?.type === 'canvas:card:open-params') {
    openHostOverlay(d.rect)
    return
  }
  if (d?.type === 'canvas:card:close-params') {
    closeHostOverlay()
    return
  }
  if (d?.type === 'canvas:card:notify') {
    emit('notify', { level: String(d.level ?? 'info'), message: String(d.message ?? '') })
  }
}

function isRect(value: unknown): value is ParamsOverlayRect {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const r = value as Record<string, unknown>
  return ['left', 'top', 'right', 'bottom', 'width', 'height'].every((key) => Number.isFinite(Number(r[key])))
}

function openHostOverlay(raw: unknown): void {
  if (!isRect(raw) || !props.params.length) return
  const rect = frame.value?.getBoundingClientRect()
  if (!rect) return
  const pos = paramsOverlayPosition(
    { left: rect.left, top: rect.top },
    {
      left: Number(raw.left),
      top: Number(raw.top),
      right: Number(raw.right),
      bottom: Number(raw.bottom),
      width: Number(raw.width),
      height: Number(raw.height),
    },
    { width: window.innerWidth, height: window.innerHeight },
  )
  overlayValues.value = { ...props.values }
  overlayStyle.value = {
    left: pos.left + 'px',
    top: pos.top + 'px',
    width: pos.width + 'px',
    maxHeight: pos.maxHeight + 'px',
    '--tpg-max-height': pos.maxHeight + 'px',
  }
  overlayOpen.value = true
  // capture：先于外层设置弹窗/审批卡拿到 Esc，避免“关浮层”顺带把整个弹窗关掉。
  window.addEventListener('keydown', onOverlayKeydown, true)
  window.addEventListener('resize', closeHostOverlay)
  window.addEventListener('scroll', closeHostOverlay)
}

function closeHostOverlay(): void {
  if (!overlayOpen.value) return
  overlayOpen.value = false
  window.removeEventListener('keydown', onOverlayKeydown, true)
  window.removeEventListener('resize', closeHostOverlay)
  window.removeEventListener('scroll', closeHostOverlay)
}

function onOverlayKeydown(ev: KeyboardEvent): void {
  if (ev.key !== 'Escape') return
  ev.preventDefault()
  ev.stopImmediatePropagation()
  closeHostOverlay()
}

function onOverlayChange(key: string, value: string | number | boolean): void {
  overlayValues.value = { ...overlayValues.value, [key]: value }
  emit('set-values', { [key]: value })
}

function init(): void {
  post('canvas:card:init', {
    title: props.title,
    values: JSON.parse(JSON.stringify(props.values ?? {})),
    params: JSON.parse(JSON.stringify(props.params ?? [])),
  })
}

function onFrameLoad(): void {
  closeHostOverlay()
  // 后续 load 是卡片自己导航（点链接 / location 跳转）：不能再把 values 发给新文档。
  if (!pendingLoad) return
  pendingLoad = false
  init()
}

onMounted(() => {
  window.addEventListener('message', onMessage)
  init()
})
onBeforeUnmount(() => {
  window.removeEventListener('message', onMessage)
  closeHostOverlay()
})
watch(
  () => props.html,
  () => {
    pendingLoad = true
    closeHostOverlay()
  },
)
watch(
  () => [props.title, props.params],
  () => init(),
  { deep: true },
)
watch(
  () => props.values,
  () => {
    if (overlayOpen.value) overlayValues.value = { ...props.values }
    init()
  },
  { deep: true },
)

const BRIDGE =
  '<' +
  'scr' +
  'ipt>' +
  `(function () {
  var TOKEN = ${JSON.stringify(nonce)}
  var listeners = []
  var last = null
  function send(message) {
    message.token = TOKEN
    parent.postMessage(message, '*')
  }
  window.api = {
    onContext: function (fn) { listeners.push(fn); if (last) fn(last) },
    ready: function () { send({ type: 'canvas:card:ready' }) },
    setValues: function (values) { send({ type: 'canvas:card:set-values', values: values }) },
    openParams: function (rect) { send({ type: 'canvas:card:open-params', rect: rect }) },
    closeParams: function () { send({ type: 'canvas:card:close-params' }) },
    resize: function (h) { send({ type: 'canvas:card:resize', height: h }) },
    notify: function (message, level) {
      send({ type: 'canvas:card:notify', level: level || 'info', message: String(message) })
    }
  }
  window.addEventListener('message', function (ev) {
    var d = ev.data || {}
    if (d.token !== TOKEN) return
    if (d.type !== 'canvas:card:init' && d.type !== 'canvas:card:update') return
    last = d
    for (var i = 0; i < listeners.length; i++) listeners[i](d)
  })
  function reportHeight() {
    var el = document.body
    if (!el) return
    var h = Math.ceil(el.getBoundingClientRect().height) + 1
    send({ type: 'canvas:card:resize', height: h })
  }
  function start() {
    if (!document.body) return
    if (window.ResizeObserver) new ResizeObserver(reportHeight).observe(document.body)
    reportHeight()
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
  window.addEventListener('load', reportHeight)
  setTimeout(reportHeight, 60)
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(reportHeight)
})()` +
  '</scr' +
  'ipt>'

const RUNTIME =
  '<' +
  'scr' +
  'ipt>' +
  A2UI_RUNTIME.replace(/<\/script/gi, '<\\/script') +
  '</scr' +
  'ipt>'

const srcdoc = computed(() => {
  const bodyStyle =
    '<style>html,body{margin:0;padding:0;background:transparent;}body{color:inherit;font:inherit;}' +
    'plume-tool-param-group{display:block;}</style>'
  const html = props.html || ''
  if (/<html[\s>]/i.test(html)) {
    const head = html.search(/<head[^>]*>/i)
    if (head >= 0) {
      const end = html.indexOf('>', head) + 1
      return html.slice(0, end) + BRIDGE + RUNTIME + bodyStyle + html.slice(end)
    }
    return BRIDGE + RUNTIME + bodyStyle + html
  }
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    bodyStyle +
    BRIDGE +
    RUNTIME +
    '</head><body>' +
    html +
    '</body></html>'
  )
})
</script>

<template>
  <iframe
    ref="frame"
    class="ac-html-card-frame"
    :srcdoc="srcdoc"
    :title="title || 'HTML 卡片'"
    :style="{ height: height + 'px' }"
    sandbox="allow-scripts"
    referrerpolicy="no-referrer"
    @load="onFrameLoad"
  />
  <Teleport to="body">
    <div v-if="overlayOpen" class="ac-html-params-layer" @pointerdown.self="closeHostOverlay">
      <div class="ac-html-params-popover" :style="overlayStyle" @pointerdown.stop>
        <component
          :is="ToolParamGroupPanel || ToolParamGroupFallback"
          :params="(params as never)"
          :values="overlayValues"
          id-prefix="a2ui-host"
          @change="onOverlayChange"
        />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.ac-html-card-frame {
  display: block;
  width: 100%;
  border: 0;
  background: transparent;
}
.ac-html-params-layer {
  position: fixed;
  inset: 0;
  z-index: 10000;
}
.ac-html-params-popover {
  position: fixed;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  padding: 16px 4px 16px 12px;
  gap: 12px;
  overflow: hidden;
  border: 1px solid var(--ui-line, #e2e5ea);
  border-radius: var(--plume-radius, 16px);
  background: var(--ui-overlay-solid, #fff);
  box-shadow: 0 18px 52px rgb(15 23 42 / 0.2);
}
</style>
