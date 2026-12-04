/**
 * nodeUiShortcuts —— 可视化节点的快捷键判定（纯函数，零 Vue / 零 DOM，Node 可单测）。
 *
 * 用户口径（2026-12-04 调整）：
 *   · `g` → 画布聚焦。**不在这里**：它已改成全局快捷键（对所有节点生效），
 *     注册在 plugin-auto-layout（`auto-layout:focus-content`），与 F / R 并排。
 *     原来的 `j` 已删除，避免同一动作绑两个键。
 *   · `k` → 选中可视化节点时全屏显示节点内容，Esc 退出
 *
 * `k` 平时不属于画布任何命令，但「选中节点后支持快捷键」这件事必须写清楚归属：
 * 用 `when` 判定「此刻是不是恰好选中一个可视化节点」，不满足就**让位**（见 kernel 的
 * findCommandByKeys）。这样以后别处再注册同样的键也不会互相抢。
 */

/** 节点快捷键在"同键竞争"里的优先级（比画布的 f=20 / r=30 更靠前，与 3D 节点一致） */
export const UI_SHORTCUT_ORDER = 5

/** 全屏命令 id（快捷键 k；Esc 由组件自己监听退出，见 UiContent 的 onFullscreenEscape） */
export const UI_FULLSCREEN_COMMAND = 'node-ui:fullscreen'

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
