/**
 * nodeVisualState —— 节点卡片「外观状态」的**唯一三态契约**（纯逻辑，零 Vue / 零 DOM）。
 *
 * 用户口径 2026-11-09：「节点有三个状态：错误 / 加载中 / 加载成功」，并且要是全局性的。
 * 所以这里把三种状态定死，所有消费方（节点壳、顶部/底部状态栏、加载覆盖层、视频播放拦截）
 * 都问同一个函数，不再各写一份「status 是不是 running」的判定。
 *
 * 数据来源仍是 `node.data.runState.status`（底部状态栏 / 云后台写进去的同一把 key）：
 * - running → 加载中
 * - error   → 错误
 * - 其余（done / idle / 缺失 / 脏值）→ 加载成功（可正常显示与交互）
 *
 * 为什么不直接暴露 raw status：任务有一种「失败但仍可操作」的语义（error），
 * 而壳只关心「卡上有没有盖着东西」。中间加一层三态，壳不必认识 running/done/idle 的区别。
 */

/**
 * 节点卡片的外观状态。
 *
 * 前三种是用户 2026-11-09 定下的全局三态（失败 / 加载中 / 加载成功）。
 * `soft` 是 2026-12-04 新增的第四种：**内容已经能看，只差后台收尾**
 * （本地上传先把文件本身画出来、粘贴先把节点贴出来再补资源）。
 * 它不是额外的插件行为 —— 壳原生就画它（右上角一个小胶囊），
 * 插件只要在 runState 里声明 `soft: true` 即可。
 */
export type NodeVisualState = 'loading' | 'error' | 'ready' | 'soft'

/** 与 nodeRunState 同口径的最小形状 */
export interface NodeVisualStateLike {
  data?: unknown
}

/**
 * 读节点的三态。
 *
 * 缺 data / 缺 runState / 非法值一律 ready（不抛）：渲染层每帧都会问它，
 * 一个坏值不该让整张卡变成「加载中」或「错误」。
 */
export function readNodeVisualState(node: NodeVisualStateLike | undefined | null): NodeVisualState {
  const data = node?.data as Record<string, unknown> | undefined | null
  const runState = data?.runState as { status?: unknown } | undefined | null
  const status = runState?.status
  const soft = (runState as { soft?: unknown } | undefined)?.soft === true
  if (status === 'running') {
    // 轻量加载：仍在跑，但画面已经有东西可看（本地上传 / 粘贴补资源）
    return soft ? 'soft' : 'loading'
  }
  /**
   * soft 的失败也只挂小胶囊：AI 改写这类任务失败时，节点里原有的内容必须照常可看。
   * 把整张卡盖成错误会让用户以为内容被清掉了。
   */
  if (status === 'error') return soft ? 'soft' : 'error'
  return 'ready'
}

/**
 * 卡上是否盖着覆盖层（加载中或错误）—— 壳据此收起 resize 把手、放行覆盖层。
 *
 * `soft` 不算盖住：它只在右上角画一个小胶囊，内容照常可看、可拖、可 resize。
 */
export function isNodeCovered(node: NodeVisualStateLike | undefined | null): boolean {
  const state = readNodeVisualState(node)
  return state === 'loading' || state === 'error'
}
