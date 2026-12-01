/**
 * nodeUiFullscreen —— 可视化节点的「页面全屏」开关（铺满网页窗口，不是浏览器原生全屏）。
 *
 * 用户口径（2026-11-27）：「这里的全屏指的是**页面全屏**，而不是浏览器的那个全屏；
 * 浏览器的全屏可以配合页面全屏 + F11 实现」。
 *
 * 所以这里不做 `requestFullscreen`，而是把节点内容搬进一个 Teleport 到 body 的浮层，
 * 盖住整个页面；`Esc` 由我们自己退出，用户想连浏览器外壳一起全屏就再按 F11。
 *
 * ## 为什么命令用「元素上的自定义事件」通知组件
 *
 * 命令写在插件模块里，组件是已经挂载的实例。做成「命令改模块里的变量 → 组件 watch」时，
 * **插件热重载会换掉模块实例**：命令在新的那份里，组件还在监听旧的 —— 按 `k` 静默失效
 * （2026-11-27 真机：`j` 有用、`k` 完全没反应）。
 *
 * 事件挂在 DOM 元素上，不经过任何模块级状态，热重载多少次都还能送到组件。
 */

/** 命令 → 组件：请求切换页面全屏（在节点元素上派发） */
export const UI_TOGGLE_FULLSCREEN_EVENT = 'plume-ui:toggle-fullscreen'

/** iframe 在全屏时的样式（内联，优先级高于页面样式） */
export const FULLSCREEN_FRAME_STYLE = [
  'position:fixed',
  'inset:0',
  'width:100vw',
  'height:100vh',
  'max-width:none',
  'max-height:none',
  'border:0',
  'margin:0',
  'z-index:100001',
].join(';')

/**
 * 建一颗沙箱 iframe（**不由 Vue 渲染**）。
 *
 * 为什么自己建：模板里的节点由 Vue 管，搬走再搬回会被它重挂，整个文档重载。
 * 自己建的 DOM 只有我们在动，`moveBefore` 搬来搬去文档都不重载（用户 2026-11-28 的诉求）。
 */
export function createUiFrame(doc: Document = document): HTMLIFrameElement {
  const frame = doc.createElement('iframe')
  frame.className = 'ui-frame'
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.setAttribute('loading', 'lazy')
  return frame
}

/**
 * 驼峰样式键 → 真正的 CSS 属性名（`transformOrigin` → `transform-origin`）。
 *
 * ★ 必须转：`style.setProperty('transformOrigin', ...)` 不报错也不生效，值被**静默丢弃**。
 * 2026-11-28 的「缩小画布后内容偏到卡片右下角」就是这条丢了 `transform-origin`：
 * 浏览器退回默认的 50% 50%，200% 的盒子再 scale(0.5) 就从宿主中心开始画。
 * 已经是连字符的原样返回（`max-width` 这类本来就合法）。
 */
function toCssProperty(key: string): string {
  if (!key) return key
  if (key.startsWith('--')) return key
  return key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
}

/** 把「清晰度倍数」样式写到 iframe 上（null = 清空） */
export function applyFrameStyle(frame: HTMLIFrameElement | null, style: Record<string, string> | undefined | null): void {
  if (!frame) return
  frame.style.cssText = ''
  if (!style) return
  for (const [k, v] of Object.entries(style)) frame.style.setProperty(toCssProperty(k), v)
}

/** 组件里的常驻锚点（全屏搬运时它留在节点内） */
export const UI_HOME_SELECTOR = '.ui-home'

/**
 * 把一个元素搬到新父级。
 *
 * **能用 `moveBefore` 就一定用它**：`appendChild` 搬 iframe 会让它重新加载文档
 * （正在输入/播放的东西全丢）；`moveBefore` 是「保持状态的原子移动」，iframe 原地活着。
 * 老浏览器没有这个 API 时才退回 `appendChild` —— 节点数据仍在，桥接会在页面 ready 时把
 * 参数与上游重新推一遍，界面能自己恢复。
 */
export function moveNodeInto(node: HTMLElement | null, target: HTMLElement | null): void {
  if (!node || !target || node.parentElement === target) return
  // 用运行时探测而不是扩展 HTMLElement：老 TS lib 里没有 moveBefore，扩展会打架
  const movable = target as unknown as { moveBefore?: (n: Node, before: Node | null) => void }
  if (typeof movable.moveBefore === 'function') {
    try {
      movable.moveBefore.call(target, node, null)
      // moveBefore 失败时**不一定抛错**，也可能只是没动：确认真的搬过去了再返回，
      // 否则全屏会"什么都没发生"（2026-11-27 排查时最容易漏的一种失败）
      if (node.parentElement === target) return
    } catch {
      // 走到下面的兜底：这次搬不动，宁可让全屏只是「内容放大」也不要重载文档
    }
  }
  /*
   * 走到这里说明 moveBefore 不可用 / 没搬成。
   *
   * `removeChild + appendChild` 会让 iframe **重新加载文档**（实测 contentWindow 变了）。
   * 所以退而求其次：**保留文档**优先 —— 这种老浏览器上宁可让全屏只是“内容放大”，
   * 也不要把用户正在输入/播放的东西清空。
   */
  node.parentElement?.removeChild(node)
  target.appendChild(node)
}


/**
 * 请求某个可视化节点切换页面全屏。
 *
 * @param queryNodeEl 渲染层的 `view.queryNodeEl`（按节点 id 取 DOM）
 * @returns 是否找到了节点元素（找到才派事件）
 */
export function requestNodeFullscreenToggle(
  queryNodeEl: ((nodeId: string) => HTMLElement | null) | undefined,
  nodeId: string,
): boolean {
  if (!nodeId) return false
  const host = queryNodeEl?.(nodeId) ?? null
  if (!host) return false
  /*
   * ★ 必须派到**组件自己监听的那个元素**上。
   *
   * `view.queryNodeEl` 给的是 VueFlow 的**节点外层元素**，而组件监听的是它里面的
   * `.ui-home`。DOM 事件只向上冒泡、不会往下传，所以派在外层 = 组件永远收不到 ——
   * 表现就是「按 k 一点反应都没有」（2026-11-28 真机）。
   */
  const mine = typeof host.querySelector === 'function' ? host.querySelector<HTMLElement>(UI_HOME_SELECTOR) : null
  const target = mine ?? host
  target.dispatchEvent(new CustomEvent(UI_TOGGLE_FULLSCREEN_EVENT, { bubbles: true }))
  return true
}

/** 全屏时临时清掉祖先裁剪的标记类（只动 overflow，绝不动 transform） */
export const UI_FS_UNCLIP_CLASS = 'plume-ui-fs-unclip'

/** 把 computed transform 字符串解析成 6 元组；解析不了返回 null */
export function parseMatrix(transform: string): [number, number, number, number, number, number] | null {
  const m = /matrix\(([^)]+)\)/.exec(transform)
  if (!m) return null
  const n = m[1].split(',').map((v) => Number(v.trim()))
  if (n.length !== 6 || n.some((v) => !Number.isFinite(v))) return null
  return [n[0], n[1], n[2], n[3], n[4], n[5]]
}

/** 2D 矩阵求逆；退化（行列式≈0）返回 null */
export function invertMatrix(
  m: [number, number, number, number, number, number],
): [number, number, number, number, number, number] | null {
  const [a, b, c, d, e, f] = m
  const det = a * d - b * c
  if (Math.abs(det) < 1e-9) return null
  const ia = d / det
  const ib = -b / det
  const ic = -c / det
  const id = a / det
  return [ia, ib, ic, id, (c * f - d * e) / det, (b * e - a * f) / det]
}

export interface FullscreenLayoutHooks {
  /** 全屏元素需要用的内联样式（定位 + 反向矩阵）；退出时给 {} */
  style: Record<string, string>
  /** 退出时恢复祖先样式 */
  restore: () => void
}

/**
 * 计算「让 iframe 真正铺满视口」的样式与需要的祖先松绑。
 *
 * 为什么不能只写 `position: fixed; inset: 0`（2026-11-28 真机）：
 * VueFlow 把画布缩放/平移做在 `.vue-flow__transformationpane` 的 transform 上，
 * fixed 元素会以那层为包含块 —— 尺寸和位置都被带着走（量出来 3894px、起点偏移 695px），
 * 叠上祖先的 `overflow: hidden` 就只剩空白。
 *
 * 做法：保持祖先的 transform 原样（动它会把画布坐标重置），改为给全屏元素一个
 * **反向矩阵**：`M_pane × M_inverse = I`，于是它正好落在视口 0,0 处、100vw×100vh；
 * 再把沿途的 `overflow` 临时放开，避免被卡片裁掉。全程不搬 DOM，退出不重建文档。
 */
export function computeFullscreenLayout(iframe: HTMLElement | null): FullscreenLayoutHooks {
  const empty: FullscreenLayoutHooks = { style: {}, restore: () => {} }
  if (!iframe || typeof window === 'undefined') return empty

  // 最近的、真的带 transform 的祖先（就是画布缩放层）
  let pane: HTMLElement | null = iframe.parentElement
  let matrix: [number, number, number, number, number, number] | null = null
  while (pane && pane !== document.body) {
    matrix = parseMatrix(window.getComputedStyle(pane).transform)
    if (matrix) break
    pane = pane.parentElement
  }
  const inverse = matrix ? invertMatrix(matrix) : null

  /*
   * 尺寸不能用 100vw/100vh：vw 会被算进「画布坐标空间」，100vw 在 0.4067 缩放下只有 644px（实测）。
   * 先给「视口像素数」当 flow 尺寸，再靠上面的逆矩阵（含 1/zoom）放大回真实像素：
   *   实际渲染宽 = (innerWidth) × zoom × (1/zoom) = innerWidth ✓
   */
  const style: Record<string, string> = {
    position: 'fixed',
    top: '0',
    left: '0',
    margin: '0',
    width: window.innerWidth + 'px',
    height: window.innerHeight + 'px',
    'max-width': 'none',
    'max-height': 'none',
    'transform-origin': '0 0',
    border: '0',
  }
  if (inverse) {
    style.transform =
      'matrix(' + inverse.map((v) => Number(v.toFixed(6))).join(',') + ')'
  }

  // 清掉沿途裁剪（只动 overflow；transform 一律不碰）
  const saved: Array<{ el: HTMLElement; prev: string }> = []
  let node: HTMLElement | null = iframe.parentElement
  while (node && node !== document.body) {
    const cs = window.getComputedStyle(node)
    if (cs.overflow !== 'visible' || cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
      saved.push({ el: node, prev: node.getAttribute('style') ?? '' })
      node.classList.add(UI_FS_UNCLIP_CLASS)
      node.style.setProperty('overflow', 'visible', 'important')
    }
    node = node.parentElement
  }

  return {
    style,
    restore: () => {
      for (const { el, prev } of saved) {
        el.classList.remove(UI_FS_UNCLIP_CLASS)
        if (prev) el.setAttribute('style', prev)
        else el.removeAttribute('style')
      }
    },
  }
}
