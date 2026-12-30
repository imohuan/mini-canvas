import { computed, ref } from 'vue'

/**
 * 小地图显隐的唯一事实源：命令、设置同步与浮层都读写这一份。
 * 没有 settings 服务时命令切换也能直接改变浮层显隐；settings 只是可选的持久化层。
 */
export const miniMapVisible = ref(true)

export function setMiniMapVisible(value: boolean): void {
  miniMapVisible.value = value
}

/** 切换显隐并返回新值（命令与浮层共用的唯一动作） */
export function toggleMiniMapVisible(): boolean {
  miniMapVisible.value = !miniMapVisible.value
  return miniMapVisible.value
}

/** 供同包组件读取的响应式显隐（只读视图） */
export function useMiniMapVisible(): { readonly value: boolean } {
  return computed(() => miniMapVisible.value)
}
