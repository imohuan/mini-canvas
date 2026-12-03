/** 悬浮卡片定位（纯函数，可单测） */

export interface ToolCardAnchor {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface ToolCardPositionInput {
  anchor: ToolCardAnchor
  /**
   * 绝对不能盖住的区域（MCP 下拉菜单本身）。
   *
   * 下拉里的工具行在菜单内部：卡片必须落在菜单**外面**。左右都放不下时
   * 就改到菜单上方或下方，绝不夹回菜单上面。
   */
  avoid?: { left: number; top: number; right: number; bottom: number }
  card: { width: number; height: number }
  viewport: { width: number; height: number }
  /** 希望出现在触发元素的哪一侧 */
  side: 'top' | 'left'
  gap?: number
  margin?: number
  /** 卡片自身允许的最大高度（再大也要在内部滚动，不铺满整屏） */
  maxHeight?: number
}

export interface ToolCardPosition {
  left: number
  top: number
  maxHeight: number
  side: 'top' | 'bottom' | 'left' | 'right'
}

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), Math.max(min, max))

/** 详情卡默认上限：描述再长也不许长到整块屏幕，超出在卡内滚 */
const DEFAULT_CARD_MAX_HEIGHT = 480

/**
 * 算卡片的 fixed 坐标，并处理三件必须做的事：
 *   ① 空间不够就翻到另一侧（下拉在屏幕右侧时不能继续往右长）；
 *   ② 水平 / 垂直都夹在视口内（窗口很窄时也不能露出屏幕）；
 *   ③ 卡片太高时给 maxHeight，让内容内部滚动，而不是顶出屏幕。
 */
export function computeToolCardPosition(input: ToolCardPositionInput): ToolCardPosition {
  const gap = input.gap ?? 10
  const margin = input.margin ?? 12
  const vw = input.viewport.width
  const vh = input.viewport.height
  const maxHeight = Math.max(120, Math.min(input.maxHeight ?? DEFAULT_CARD_MAX_HEIGHT, vh - margin * 2))
  const width = Math.min(input.card.width, vw - margin * 2)
  const height = Math.min(input.card.height, maxHeight)

  if (input.side === 'left') {
    const box = input.avoid ?? input.anchor
    const roomLeft = box.left - margin - gap
    const roomRight = vw - margin - gap - box.right
    const fitsLeft = width <= roomLeft
    const fitsRight = width <= roomRight
    if (fitsLeft || fitsRight) {
      const useLeft = fitsLeft && (!fitsRight || roomLeft >= roomRight)
      const top = clamp(input.anchor.top, margin, Math.max(margin, vh - margin - height))
      /** 卡片从这一行往下还能占多少：超过就内部滚，不顶出窗口底边 */
      const roomBelow = vh - margin - top
      const fitHeight = Math.min(maxHeight, Math.max(120, roomBelow))
      return {
        left: useLeft ? box.left - gap - width : box.right + gap,
        top,
        maxHeight: fitHeight,
        side: useLeft ? 'left' : 'right',
      }
    }
    /**
     * 左右都不够宽：改到菜单上方 / 下方，水平居中于菜单。
     * 这里仍然不与菜单竖直区间重叠。
     */
    const spaceAbove = box.top - margin - gap
    const spaceBelow = vh - margin - gap - box.bottom
    const useBelow = height > spaceAbove && spaceBelow > spaceAbove
    const limit = Math.max(120, useBelow ? spaceBelow : spaceAbove)
    const fitHeight = Math.min(maxHeight, limit)
    return {
      left: clamp(box.left + (box.right - box.left) / 2 - width / 2, margin, Math.max(margin, vw - margin - width)),
      top: useBelow ? box.bottom + gap : Math.max(margin, box.top - gap - fitHeight),
      maxHeight: fitHeight,
      side: useBelow ? 'bottom' : 'top',
    }
  }

  const spaceAbove = input.anchor.top - margin - gap
  const spaceBelow = vh - margin - input.anchor.bottom - gap
  const useBottom = height > spaceAbove && spaceBelow > spaceAbove
  /** 只占选中的那一侧：上方放不下就缩到上方可用高度，而不是压到标签上 */
  const sideRoom = Math.max(120, useBottom ? spaceBelow : spaceAbove)
  const fitMax = Math.min(maxHeight, sideRoom)
  /** 实际占位 = 内容高度与上限取小；卡片太高时靠 maxHeight 在内部滚 */
  const fitHeight = Math.min(height, fitMax)
  const top = useBottom ? input.anchor.bottom + gap : input.anchor.top - gap - fitHeight
  return {
    left: clamp(input.anchor.left + input.anchor.width / 2 - width / 2, margin, vw - margin - width),
    top: clamp(top, margin, vh - margin - fitHeight),
    maxHeight: fitMax,
    side: useBottom ? 'bottom' : 'top',
  }
}
