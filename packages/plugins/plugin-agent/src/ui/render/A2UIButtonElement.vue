<script setup lang="ts">
/**
 * iframe 里的 `<plume-button>`：组件库按钮。
 *
 * 模型写法：
 *   <plume-button variant="outline">重置</plume-button>
 *
 * 纯外观件：点击行为由模型自己的脚本接（`addEventListener('click', …)`），
 * 组件不替它做任何提交 —— 确认 / 取消由宿主的审批卡负责。
 *
 * **子节点要自己搬进去**（实测 2026-12-10）：
 * 自定义元素在 `shadowRoot: false` 下，Vue **不会**把宿主的原始子节点投影进
 * 组件的 `<slot>`。写 `<slot />` 也一样 —— 文字最后留在宿主元素里，
 * 排在渲染出来的按钮**外面**（截图里「重置」就飘在按钮右边）。
 *
 * 为什么不能只在 `onMounted` 里搬一次：HTML 解析器是流式的，
 * `connectedCallback` 在**开始标签**解析完就触发，那时子节点还没解析出来
 * （实测 `host._slots` 是空的、子节点稍后才挂到宿主上）。
 * 所以要用 MutationObserver 盯着宿主，子节点一到就搬。
 */
import { getCurrentInstance, onBeforeUnmount, onMounted, onUpdated } from 'vue'
import { useA2UiComponent } from './a2uiUi'

const Button = useA2UiComponent('Button')

withDefaults(
  defineProps<{
    variant?: 'default' | 'outline' | 'ghost' | 'secondary' | 'destructive'
    size?: 'sm' | 'default' | 'lg'
    disabled?: boolean
  }>(),
  { variant: 'default', size: 'sm', disabled: false },
)

/** 宿主的原始子节点存在 VueElement 的私有槽位表里；不在 DOM 时要从那里取。 */
interface HostWithSlots extends HTMLElement {
  _slots?: Record<string, Node[]>
}

/**
 * 宿主元素。**必须在 onMounted 里取一次存下来**（实测 2026-12-10）：
 * `getCurrentInstance()` 只在 setup / 生命周期钩子同步执行期间有值；
 * MutationObserver 的回调是异步触发的，在那里面取到的是 null ——
 * 之前就是栽在这里：搬运函数直接 return，子节点永远留在按钮外面。
 */
let host: HostWithSlots | null = null

/**
 * 把宿主里的子节点搬进组件库按钮本体。
 *
 * 两处都要看：Vue 在 `connectedCallback` 里可能已经把子节点摘进 `_slots`
 * （那它们就不在 DOM 里了），也可能还留在宿主上 —— 两种情况都搬一次。
 * 注释节点是 Vue 自己的锚点、纯空白文本只是缩进 —— 都不搬。
 */
function projectChildren(): void {
  if (!host) return
  const inner = host.querySelector(':scope > [data-slot="button"]')
  if (!inner) return
  const stored = host._slots?.default ?? []
  const loose = Array.from(host.childNodes)
  for (const node of new Set([...stored, ...loose])) {
    if (node === inner) continue
    if (node.nodeType === 8) continue
    if (node.nodeType === 3 && !(node.textContent ?? '').trim()) continue
    if (node.parentNode === inner) continue
    inner.appendChild(node)
  }
}

let observer: MutationObserver | null = null

onUpdated(projectChildren)
onMounted(() => {
  host = (getCurrentInstance()?.ce as HostWithSlots | undefined) ?? null
  projectChildren()
  if (!host || typeof MutationObserver === 'undefined') return
  observer = new MutationObserver(projectChildren)
  // 只盯宿主这一层：子节点搬进按钮后不会再触发，天然收敛，不会死循环
  observer.observe(host, { childList: true })
})
onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  host = null
})
</script>

<template>
  <Button :variant="variant" :size="size" :disabled="disabled" type="button">
  </Button>
</template>
