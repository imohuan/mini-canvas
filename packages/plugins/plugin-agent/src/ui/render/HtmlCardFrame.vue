<script setup lang="ts">
/**
 * HtmlCardFrame —— 把模型给的 HTML 放进 sandbox iframe 里渲染。
 *
 * 只用于 `render_ui` 这种“观察卡”：不写回画布、不提交工具。
 * 允许外网图片 / 第三方脚本；不给 allow-same-origin，所以拿不到宿主 DOM、
 * cookie、localStorage。高度由面板自己上报，外层只负责夹到 maxHeight。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    html: string
    title?: string
    maxHeight?: number
  }>(),
  { title: '', maxHeight: 420 },
)

const frame = ref<HTMLIFrameElement | null>(null)
const measured = ref(120)
const height = computed(() => Math.min(Math.max(measured.value, 40), props.maxHeight))

function post(type: string, extra: Record<string, unknown> = {}): void {
  frame.value?.contentWindow?.postMessage({ type, ...extra }, '*')
}

function onMessage(ev: MessageEvent): void {
  if (ev.source !== frame.value?.contentWindow) return
  const d = ev.data as { type?: unknown; height?: unknown } | null
  if (d?.type !== 'canvas:card:resize') return
  const h = Number(d.height)
  if (Number.isFinite(h) && h > 0) measured.value = h
}

function init(): void {
  post('canvas:card:init', { title: props.title })
}

onMounted(() => {
  window.addEventListener('message', onMessage)
  init()
})
onBeforeUnmount(() => window.removeEventListener('message', onMessage))
watch(() => [props.html, props.title], () => init())

const BRIDGE =
  '<' +
  'scr' +
  'ipt>' +
  `(function () {
  var listeners = []
  var last = null
  window.api = {
    onContext: function (fn) { listeners.push(fn); if (last) fn(last) },
    ready: function () { parent.postMessage({ type: 'canvas:card:ready' }, '*') },
    resize: function (h) { parent.postMessage({ type: 'canvas:card:resize', height: h }, '*') },
    notify: function (message, level) {
      parent.postMessage({ type: 'canvas:card:notify', level: level || 'info', message: String(message) }, '*')
    }
  }
  window.addEventListener('message', function (ev) {
    var d = ev.data || {}
    if (d.type !== 'canvas:card:init' && d.type !== 'canvas:card:update') return
    last = d
    for (var i = 0; i < listeners.length; i++) listeners[i](d)
  })
  function reportHeight() {
    var el = document.body
    if (!el) return
    var h = Math.ceil(el.getBoundingClientRect().height) + 1
    parent.postMessage({ type: 'canvas:card:resize', height: h }, '*')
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

const srcdoc = computed(() => {
  const bodyStyle =
    '<style>html,body{margin:0;padding:0;background:transparent;}body{color:inherit;font:inherit;}</style>'
  const html = props.html || ''
  if (/<html[\s>]/i.test(html)) {
    const head = html.search(/<head[^>]*>/i)
    if (head >= 0) {
      const end = html.indexOf('>', head) + 1
      return html.slice(0, end) + BRIDGE + bodyStyle + html.slice(end)
    }
    return BRIDGE + bodyStyle + html
  }
  return '<!doctype html><html><head><meta charset="utf-8">' + bodyStyle + BRIDGE + '</head><body>' + html + '</body></html>'
})
</script>

<template>
  <iframe
    ref="frame"
    class="ac-html-card-frame"
    :srcdoc="srcdoc"
    :title="title || 'HTML 卡片'"
    :style="{ height: height + 'px' }"
    sandbox="allow-scripts allow-forms"
    referrerpolicy="no-referrer"
  />
</template>

<style scoped>
.ac-html-card-frame {
  display: block;
  width: 100%;
  border: 0;
  background: transparent;
}
</style>
