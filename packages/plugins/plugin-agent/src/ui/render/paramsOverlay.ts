export interface ParamsOverlayRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface ParamsOverlayPosition {
  left: number
  top: number
  width: number
  maxHeight: number
  placement: 'below' | 'above'
}

/**
 * 把 iframe 里的按钮位置换算成宿主浮层的位置。
 *
 * iframe 自己不能画出比卡片更宽的下拉；宿主按这个结果在主页面弹参数面板，
 * 同时处理左右夹取、下方空间不足时向上翻。
 */
export function paramsOverlayPosition(
  frame: { left: number; top: number },
  inner: ParamsOverlayRect,
  viewport: { width: number; height: number },
): ParamsOverlayPosition {
  const margin = 12
  const gap = 4
  const wanted = 340
  const width = Math.max(220, Math.min(wanted, viewport.width - margin * 2))
  const left = Math.min(
    Math.max(margin, frame.left + inner.left),
    Math.max(margin, viewport.width - width - margin),
  )
  const below = frame.top + inner.bottom + gap
  const above = frame.top + inner.top - gap
  const spaceBelow = viewport.height - below - margin
  const spaceAbove = above - margin
  const openUp = spaceBelow < 220 && spaceAbove > spaceBelow
  const maxHeight = Math.max(160, Math.min(420, openUp ? spaceAbove : spaceBelow))
  const top = openUp
    ? Math.max(margin, above - maxHeight)
    : Math.min(below, Math.max(margin, viewport.height - maxHeight - margin))
  return { left, top, width, maxHeight, placement: openUp ? 'above' : 'below' }
}
