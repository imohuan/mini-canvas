/**
 * 档位切换显示源的唯一裁决器。
 *
 * 修复 64 号问题：不再先清空当前图。上一档图或变体地址一直挂着，
 * 新地址加载成功才切换；失败才回退原图，避免跨阈值时闪白。
 */

export type DisplaySourceState = 'ready' | 'loading' | 'failed'

/**
 * 新变体加载完成前保留上一个已成功加载的显示地址。
 * `loaded` 只放真正触发过 load 的变体地址；失败时由组件回退原图。
 */
export function resolveDisplaySource(input: {
  original: string
  next: string
  loaded: string
  state: DisplaySourceState
  tierImage: string
}): string {
  if (input.state === 'failed') return input.original
  if (input.next && input.loaded === input.next) return input.next
  return input.loaded || input.tierImage || input.original
}
