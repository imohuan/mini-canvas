/**
 * nodeUiShortcuts —— 可视化节点的快捷键判定（纯函数，零 Vue / 零 DOM，Node 可单测）。
 *
 * 用户口径（2026-11-27）：选中可视化节点时
 *   · `j` → 画布聚焦（和 F 键同一套取景 API，四周留白 50px，只框节点内容、不含上下控制栏）
 *   · `k` → 全屏显示节点内容，Esc 退出
 *
 * `j` / `k` 平时不属于画布任何命令，但「选中节点后支持快捷键」这件事必须写清楚归属：
 * 用 `when` 判定「此刻是不是恰好选中一个可视化节点」，不满足就**让位**（见 kernel 的
 * findCommandByKeys）。这样以后别处再注册 j/k 也不会互相抢。
 */

/** 节点快捷键在"同键竞争"里的优先级（比画布的 f=20 / r=30 更靠前，与 3D 节点一致） */
export const UI_SHORTCUT_ORDER = 5

/** 聚焦命令 id（快捷键 j） */
export const UI_FOCUS_COMMAND = 'node-ui:focus'
/** 全屏命令 id（快捷键 k；Esc 退出由浏览器原生全屏接管） */
export const UI_FULLSCREEN_COMMAND = 'node-ui:fullscreen'

/** 聚焦留白：四周各 50 屏幕像素 */
export const UI_FOCUS_PADDING = 50

/**
 * 聚焦参数。
 *
 * 刻意**不避界面条**（includeBars: 'none'）、**不算节点标题条**
 * （includeNodeTopBar: false）—— 用户要求「只聚焦节点内容，不包含上下控制栏」。
 * 在 computeFitTo 里：不给 heightRatio 时按「可用区域适配」算缩放，
 * 于是内容会被放到最大且四周各留 50px。
 */
export function uiFocusFitOptions(): {
  padding: number
  includeBars: 'none'
  includeNodeTopBar: false
} {
  return { padding: UI_FOCUS_PADDING, includeBars: 'none', includeNodeTopBar: false }
}

/**
 * 算出这次快捷键该作用在哪个可视化节点上。
 *
 * 只有「**恰好**选中一个、且它就是这个类型」时才返回 id；否则返回空串（= 不适用）：
 * 没选 / 选了别的类型 / 多选 —— 都不抢键，让位给画布原有绑定。
 */
export function resolveUiCommandTarget(
  selectedIds: readonly string[],
  typeOf: (nodeId: string) => string | undefined,
  uiNodeType: string,
): string {
  if (selectedIds.length !== 1) return ''
  const id = selectedIds[0]
  return typeOf(id) === uiNodeType ? id : ''
}
