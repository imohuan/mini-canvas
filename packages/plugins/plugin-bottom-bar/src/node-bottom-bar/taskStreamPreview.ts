/**
 * 判断一条 SSE 事件是否该驱动「AI 改写输入框」的流式预览。
 *
 * 只认 agent:rewrite 的 task-stream：同节点上 agent:chat（发送按钮）也会推
 * task-stream，但那流的是模型答案，绝不能拿去顶掉提问框。
 */
export interface TaskStreamPreviewEvent {
  type?: unknown
  key?: unknown
  canvasId?: unknown
  nodeId?: unknown
  actionId?: unknown
  text?: unknown
}

export function isRewritePreviewEvent(
  event: TaskStreamPreviewEvent | null | undefined,
  target: { canvasId: string; nodeId: string; actionId: string },
): boolean {
  return (
    !!event &&
    event.type === 'task-stream' &&
    event.key === 'task-stream' &&
    event.canvasId === target.canvasId &&
    event.nodeId === target.nodeId &&
    event.actionId === target.actionId &&
    typeof event.text === 'string'
  )
}
