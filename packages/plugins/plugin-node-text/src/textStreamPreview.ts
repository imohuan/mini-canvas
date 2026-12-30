/**
 * 文本节点的 task-stream 预览过滤（纯函数，供 TextContent 与单测共用）。
 *
 * 同一个 nodeId 在不同画布上可能重名：只比 nodeId 会让别的画布的流式文本覆盖本画布节点。
 * canvasId 取法与底栏 / cloud-client 一致：`?canvas=` 优先，其次 hash 路由 `#/canvas/<id>`，
 * 都没有则回落到 default。
 */
export interface TaskStreamLikeEvent {
  type?: unknown
  canvasId?: unknown
  nodeId?: unknown
  textField?: unknown
  text?: unknown
}

/** 当前画布 id（与底栏 / cloud-client 同一条规则） */
export function currentTextCanvasId(
  loc?: { search?: string; hash?: string } | null,
): string {
  const source = loc ?? (typeof window !== 'undefined' ? window.location : null)
  if (!source) return 'default'
  try {
    const fromQuery = new URLSearchParams(source.search ?? '').get('canvas')
    if (fromQuery && /^[A-Za-z0-9_-]{1,64}$/.test(fromQuery)) return fromQuery
    const m = /\/canvas\/([A-Za-z0-9_-]{1,64})/.exec(source.hash ?? '')
    if (m) return m[1]!
  } catch {
    /* 异常环境 → 默认画布 */
  }
  return 'default'
}

/**
 * 事件是否属于本节点的正文流式预览；命中返回 text（可能是空串），不匹配返回 null。
 * 只认 `textField === 'text'`：改写提问（barPrompt）不能顶掉正文答案。
 */
export function textStreamPreviewOf(
  event: TaskStreamLikeEvent | null | undefined,
  target: { canvasId: string; nodeId: string },
): string | null {
  if (!event || event.type !== 'task-stream') return null
  if (event.canvasId !== target.canvasId) return null
  if (event.nodeId !== target.nodeId) return null
  if (event.textField !== 'text') return null
  return typeof event.text === 'string' ? event.text : null
}
