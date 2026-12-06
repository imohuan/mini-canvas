/**
 * nodeUiFullscreen —— 可视化节点的「页面全屏」开关（铺满网页窗口，不是浏览器原生全屏）。
 *
 * 用户口径（2026-11-27）：「这里的全屏指的是**页面全屏**，而不是浏览器的那个全屏；
 * 浏览器的全屏可以配合页面全屏 + F11 实现」。
 *
 * 所以这里不做 `requestFullscreen`，而是**原地**把 iframe 铺满整个页面；
 * `Esc` 由我们自己退出，用户想连浏览器外壳一起全屏就再按 F11。
 *
 * ## 为什么不搬 DOM（2026-12-04 改成原地放大）
 *
 * 之前是把 iframe 搬进一个 Teleport 浮层，靠 `moveBefore` 保证文档不重载。
 * 但 `moveBefore` 不可用时只能退回 `removeChild + appendChild`，而**这一步会把 iframe
 * 重新加载一遍**（实测：输入内容全丢、页面脚本从头再跑）。
 * 用户看到的就是「全屏里是一份新文档，和卡片里的数据不互通」。
 *
 * 现在改成：iframe 永远待在卡片里的宿主容器内，只改它**自己的内联样式**
 * （fixed + 祖先变换的逆矩阵），祖先的裁剪与层叠由一条 `:has()` 规则统一覆盖。
 * 完全不搬节点，任何浏览器都不会重载文档，
 * 输入、播放、滚动位置在进/出全屏时都原样保留。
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

/**
 * 建一颗沙箱 iframe（**不由 Vue 渲染**）。
 *
 * 为什么自己建：模板里的节点由 Vue 管，搬走再搬回会被它重挂，整个文档重载。
 * 自己建的 DOM 只有我们在动，全屏时改样式不会碰它的文档（用户 2026-11-28 的诉求）。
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

/** 组件里的归位容器（命令派发的事件落在这上面，全屏时它一直在节点内） */
export const UI_HOME_SELECTOR = '.ui-home'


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

/**
 * 全屏时 iframe 与沿途祖先的层级。
 *
 * 必须高过外壳顶栏/底栏（--layer-app-chrome = 700）—— 全屏就是要盖住它们，
 * 只写 `var(--layer-modal)` 不够：祖先若处在更低层叠上下文里，子元素的 z-index 再大也压不上去，
 * 所以祖先也要一起抬。
 */
export const FULLSCREEN_Z_INDEX = 100001

/** 全屏时注入的那条样式规则的 id（只注入一次，退出时整条删掉） */
export const UI_FS_STYLE_ID = 'plume-ui-page-fullscreen-style'

/**
 * 全屏时注入的**唯一一条**样式规则。
 *
 * 为什么用 `:has()`：全屏要同时处理两件事 —— 放开沿途 `overflow: hidden`（否则被卡片裁掉），
 * 以及把祖先抬到外壳顶栏/底栏（--layer-app-chrome=700）之上。逐个祖先写内联样式既啰嗦，
 * 又要在退出时精确回滚（全屏期间别处可能也在写同一层的 style）。
 *
 * 这条规则等价于「给祖先链统一加一层临时样式」：`:has(iframe.ui-frame.is-page-fullscreen)`
 * 自动命中所有包含全屏 iframe 的元素，一次性覆盖；退出时删掉这条规则，一切原样。
 * `z-index` 写在 `position: static` 的祖先上本来就被忽略，所以不需要判断定位方式，
 * 也不需要改 `position`（改它会把画布坐标重置）。
 *
 * ⚠️ 语义是「祖先链 + **后代里也有全屏 iframe 的所有元素**」：规则会命中全屏 iframe 的
 * 兄弟分支（例如画布上其它节点）。这正是下面要额外锁住页面滚动的原因 ——
 * 放开 overflow 后，画布上远处的节点会撑大整页（2026-12-04 真机：全屏出现全局滚动条）。
 * 不要把它当成「只影响祖先」。
 */
export function fullscreenAncestorCss(): string {
  return [
    // 不含 html / body：给它们放开 overflow 会改掉整页滚动行为（虽然退出会还原，但没必要）
    ':where(:has(iframe.ui-frame.is-page-fullscreen):not(html):not(body)) {',
    '  overflow: visible !important;',
    '  z-index: ' + FULLSCREEN_Z_INDEX + ' !important;',
    '}',
    /*
     * ★ 2026-12-04 真机：上面把祖先的 overflow 放开后，画布上**远处的节点**不再被
     * .vue-flow 的 hidden 裁掉，于是整页出现横向/纵向滚动条（全屏时最刺眼）。
     * 全屏期间锁住页面滚动：内容已经固定在视口上，滚动只会露出画布边角。
     */
    'html:has(iframe.ui-frame.is-page-fullscreen),',
    'body:has(iframe.ui-frame.is-page-fullscreen) {',
    '  overflow: hidden !important;',
    '}',
  ].join('\n')
}

/** 注入全屏祖先样式（幂等：已存在就不重复插） */
export function ensureFullscreenStyle(doc: Document = document): void {
  if (!doc || !doc.head || doc.getElementById(UI_FS_STYLE_ID)) return
  const el = doc.createElement('style')
  el.id = UI_FS_STYLE_ID
  el.textContent = fullscreenAncestorCss()
  doc.head.appendChild(el)
}

/** 移除全屏祖先样式（退出时调用；不存在就什么也不做） */
export function removeFullscreenStyle(doc: Document = document): void {
  if (!doc) return
  doc.getElementById(UI_FS_STYLE_ID)?.remove()
}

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
 * 把沿途祖先的变换矩阵连乘，算出 iframe 该用的反向矩阵。
 *
 * 抽成纯函数是为了能单测：DOM 测试环境里 `getComputedStyle` 往往拿不到 transform
 * （happy-dom 返回 'none'），只有直接喂矩阵才能验「连乘 + 求逆」对不对。
 *
 * @returns 反向矩阵；矩阵退化（不可逆）时返回 null
 */
export function inverseOfChain(
  matrices: ReadonlyArray<[number, number, number, number, number, number]>,
): [number, number, number, number, number, number] | null {
  let combined: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0]
  for (const m of matrices) {
    const [a0, a1, a2, a3, a4, a5] = combined
    const [b0, b1, b2, b3, b4, b5] = m
    combined = [
      a0 * b0 + a2 * b1,
      a1 * b0 + a3 * b1,
      a0 * b2 + a2 * b3,
      a1 * b2 + a3 * b3,
      a0 * b4 + a2 * b5 + a4,
      a1 * b4 + a3 * b5 + a5,
    ]
  }
  return invertMatrix(combined)
}

/**
 * 把「围绕任意原点的变换」换成「围绕左上角 (0,0) 的等价变换」。
 *
 * CSS 的 `transform` 默认围绕 `transform-origin` 做：等价于
 *   translate(origin) · M · translate(-origin)
 * 祖先里既有 `transform-origin: 0 0`（画布缩放层、节点位移层），
 * 也有 `transform-origin: center`（卡片）。只算 M 会漏掉后者的原点偏移，
 * 全屏后内容就整体缩小并偏到左上 —— 2026-12-04 真机现象。
 *
 * @param m          该层 computed transform 的矩阵
 * @param origin     computed transform-origin（形如 `150px 90px`）
 * @param width/height 该层盒子尺寸（原点用百分比时换算用）
 */
export function normalizeTransformOrigin(
  m: [number, number, number, number, number, number],
  origin: string,
  width: number,
  height: number,
): [number, number, number, number, number, number] {
  const [ox, oy] = parseOrigin(origin, width, height)
  if (ox === 0 && oy === 0) return m
  /*
   * 结果 = T(origin) · M · T(-origin)
   * 展开后平移分量变成：M 的平移 + (origin - M·origin)
   */
  const [a, b, c, d, e, f] = m
  return [a, b, c, d, e + ox - (a * ox + c * oy), f + oy - (b * ox + d * oy)]
}

/** 解析 computed transform-origin：支持 px / % / 关键字（center / left / top …） */
function parseOrigin(origin: string, width: number, height: number): [number, number] {
  const parts = origin.trim().split(/\s+/)
  const x = parseOriginComponent(parts[0] ?? '0', width, 'x')
  const y = parseOriginComponent(parts[1] ?? '0', height, 'y')
  return [x, y]
}

function parseOriginComponent(token: string, size: number, axis: 'x' | 'y'): number {
  if (token.endsWith('%')) {
    const n = Number(token.slice(0, -1))
    return Number.isFinite(n) ? (size * n) / 100 : 0
  }
  if (token.endsWith('px')) {
    const n = Number(token.slice(0, -2))
    return Number.isFinite(n) ? n : 0
  }
  if (token === 'center') return size / 2
  if (token === 'left' || token === 'top') return 0
  if (token === 'right' || token === 'bottom') return size
  const n = Number(token)
  return Number.isFinite(n) ? n : 0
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

  /*
   * ★ 2026-12-04：矩阵要**连乘整条祖先链**（画布缩放层 + 分组层 + 节点位移层可能各有一段），
   * 只取最近一段会算偏。连乘到 body（不含 body 自己）。
   *
   * ★ 顺序必须是「外层在左、内层在右」：CSS 里祖先的变换先作用于后代，
   * 即 M_总 = M_外 × M_内。这里从 iframe 往上收集，所以最后要**反转**再乘；
   * 反过来乘会让偏移量算错（真机表现：全屏只铺满左半边且有明显错位）。
   *
   * ★ 还要把每层的 `transform-origin` 归一到左上（0,0）：祖先的缩放/平移都围绕它自己的原点做，
   * 例如卡片是 `transform-origin: center`。直接乘原始矩阵会漏掉这段「原点偏移」，
   * 全屏后内容会整体缩小并向上跳（2026-12-04 真机：卡片缩到 62%）。
   * 归一化公式：T(-origin) × M × T(+origin)。
   */
  const chain: Array<[number, number, number, number, number, number]> = []
  let node: HTMLElement | null = iframe.parentElement
  while (node && node !== document.body) {
    const cs = window.getComputedStyle(node)
    const m = parseMatrix(cs.transform)
    if (m) chain.push(normalizeTransformOrigin(m, cs.transformOrigin, node.clientWidth, node.clientHeight))
    node = node.parentElement
  }
  const inverse = inverseOfChain(chain.reverse())
  /*
   * 取不到逆矩阵（老浏览器 / 祖先变换不可解析）时不能用「视口像素 + 无缩放」——
   * 那会在缩小的画布上画出一块比视口更大的内容、还偏在左上角。
   * 这种情况退化成 100vw×100vh + inset:0，至少尺寸和位置是对的。
   */
  const fallbackToViewportUnits = !inverse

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
    width: fallbackToViewportUnits ? '100vw' : window.innerWidth + 'px',
    height: fallbackToViewportUnits ? '100vh' : window.innerHeight + 'px',
    'max-width': 'none',
    'max-height': 'none',
    'transform-origin': '0 0',
    border: '0',
  }
  if (inverse) {
    style.transform =
      'matrix(' + inverse.map((v) => Number(v.toFixed(6))).join(',') + ')'
  }

  return {
    style,
    /*
     * ★ 祖先的裁剪与层叠**不写内联样式**：由注入的一条 `:has()` 规则统一覆盖
     * （见 fullscreenAncestorCss）。退出时只要删掉那条规则就够了 ——
     * 一个祖先元素都不碰，所以也不会有「回滚时把别处写的样式抹掉」的问题。
     */
    restore: () => removeFullscreenStyle(document),
  }
}
