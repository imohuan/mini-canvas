import { describe, expect, it } from 'vitest'
import { isRewritePreviewEvent } from '../node-bottom-bar/taskStreamPreview'

const target = { canvasId: 'c1', nodeId: 'n1', actionId: 'agent:rewrite' }

function frame(over: Record<string, unknown> = {}) {
  return {
    type: 'task-stream',
    key: 'task-stream',
    canvasId: 'c1',
    nodeId: 'n1',
    actionId: 'agent:rewrite',
    text: '你好',
    ...over,
  }
}

describe('isRewritePreviewEvent', () => {
  it('命中本节点 rewrite 的 task-stream 帧', () => {
    expect(isRewritePreviewEvent(frame(), target)).toBe(true)
  })

  it('chat 的流不能驱动改写输入框预览（答案不能顶掉提问）', () => {
    expect(isRewritePreviewEvent(frame({ actionId: 'agent:chat' }), target)).toBe(false)
  })

  it('别的画布/节点/非 task-stream 帧一律忽略', () => {
    expect(isRewritePreviewEvent(frame({ canvasId: 'other' }), target)).toBe(false)
    expect(isRewritePreviewEvent(frame({ nodeId: 'other' }), target)).toBe(false)
    expect(isRewritePreviewEvent(frame({ type: 'canvas', key: 'graph' }), target)).toBe(false)
    expect(isRewritePreviewEvent(frame({ text: 123 }), target)).toBe(false)
    expect(isRewritePreviewEvent(null, target)).toBe(false)
  })
})
