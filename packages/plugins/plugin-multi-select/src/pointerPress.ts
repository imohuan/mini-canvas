/**
 * pointerPress —— 全局"指针是否按下"共享状态（模块级，跨组件实例共享）。
 *
 * 为什么必须是**模块级**而不是组件内的 ref（用户连续多轮反馈的 bug 根因）：
 * 多选框组件在拖拽过程中可能重挂载（slot 重渲染 / nodeEpoch 变化等），
 * 组件内的 ref 会随新实例重置为 false —— 用户明明还按着鼠标，批量端口却重新冒出来。
 * 模块级状态 + 一次性绑定的监听不受重挂载影响；同时给 <body> 打一个类名，
 * 让 CSS 也能在"JS 状态万一没跟上"时兜住（双保险）。
 *
 * 兜底复位：pointercancel / 窗口失焦 / 页面隐藏 / 指针移动时按键已全部松开，
 * 以及最后一个使用方卸载，都会把按下态清掉 —— 否则一次丢失的 pointerup 会让
 * 批量端口永远被压制、body 类名残留。
 */
import { ref } from 'vue'

/** 当前是否有指针按下 */
export const pointerDown = ref(false)

/** body 上的类名（CSS 兜底用，不依赖 Vue 响应式） */
export const POINTER_DOWN_CLASS = 'plume-pointer-down'

let bound = false
let bindCount = 0

const onPointerDown = (e: PointerEvent): void => {
  const t = e.target as HTMLElement | null
  if (t && typeof t.closest === 'function' && t.closest('.selection-frame-batch-slot')) return
  pointerDown.value = true
  document.body?.classList?.add(POINTER_DOWN_CLASS)
}

const onPointerUp = (): void => resetPointerPress()
const onPointerCancel = (): void => resetPointerPress()
const onPointerMove = (e: PointerEvent): void => {
  // 手指/鼠标已全部松开（例如 pointerup 在窗口外丢失）→ 复位
  if (pointerDown.value && e.buttons === 0) resetPointerPress()
}
const onWindowBlur = (): void => resetPointerPress()
const onVisibilityChange = (): void => {
  if (document.visibilityState === 'hidden') resetPointerPress()
}

function attach(): void {
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('pointerup', onPointerUp, true)
  document.addEventListener('pointercancel', onPointerCancel, true)
  document.addEventListener('pointermove', onPointerMove, true)
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (typeof window !== 'undefined') window.addEventListener('blur', onWindowBlur)
}

function detach(): void {
  document.removeEventListener('pointerdown', onPointerDown, true)
  document.removeEventListener('pointerup', onPointerUp, true)
  document.removeEventListener('pointercancel', onPointerCancel, true)
  document.removeEventListener('pointermove', onPointerMove, true)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (typeof window !== 'undefined') window.removeEventListener('blur', onWindowBlur)
}

/** 手动复位（组件卸载 / 异常中断时可用） */
export function resetPointerPress(): void {
  pointerDown.value = false
  if (typeof document !== 'undefined') document.body?.classList?.remove(POINTER_DOWN_CLASS)
}

/**
 * 绑定全局按下/抬起监听。幂等：多次调用共享同一组监听（多实例/重挂载安全）。
 * 返回释放函数；最后一个使用方释放时摘掉监听并复位按下态。
 *
 * 例外：按在**多选框自己的批量端口**上（准备拖线）不置位 —— 那一按就是要用它。
 */
export function bindPointerPressWatchers(): () => void {
  if (typeof document === 'undefined') return () => {}
  bindCount += 1
  if (!bound) {
    bound = true
    attach()
  }
  let released = false
  return () => {
    if (released) return
    released = true
    bindCount = Math.max(0, bindCount - 1)
    if (bindCount === 0 && bound) {
      bound = false
      detach()
      resetPointerPress()
    }
  }
}
