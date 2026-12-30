import { describe, it, expect } from 'vitest'
import { currentTextCanvasId, textStreamPreviewOf } from '../textStreamPreview'

describe('文本节点 task-stream 预览过滤', () => {
  const target = { canvasId: 'canvas-a', nodeId: 'n1' }
  const frame = (over: Record<string, unknown> = {}) => ({
    type: 'task-stream',
    canvasId: 'canvas-a',
    nodeId: 'n1',
    textField: 'text',
    text: '生成中的正文',
    ...over,
  })

  it('命中本画布 / 本节点 / 正文字段的流式帧', () => {
    expect(textStreamPreviewOf(frame(), target)).toBe('生成中的正文')
  })

  it('别的画布上的同名节点不能覆盖本节点预览', () => {
    expect(textStreamPreviewOf(frame({ canvasId: 'canvas-b' }), target)).toBeNull()
  })

  it('别的节点、非正文段、非 task-stream / 非字符串 text 一律忽略', () => {
    expect(textStreamPreviewOf(frame({ nodeId: 'n2' }), target)).toBeNull()
    expect(textStreamPreviewOf(frame({ textField: 'barPrompt' }), target)).toBeNull()
    expect(textStreamPreviewOf(frame({ type: 'kv' }), target)).toBeNull()
    expect(textStreamPreviewOf(frame({ text: 123 }), target)).toBeNull()
    expect(textStreamPreviewOf(null, target)).toBeNull()
  })

  it('当前画布 id：query 优先，其次 hash 路由，否则 default', () => {
    expect(currentTextCanvasId({ search: '?canvas=c1', hash: '#/canvas/c2' })).toBe('c1')
    expect(currentTextCanvasId({ search: '', hash: '#/canvas/c2?x=1' })).toBe('c2')
    expect(currentTextCanvasId({ search: '?canvas=bad/id', hash: '' })).toBe('default')
    expect(currentTextCanvasId(null)).toBe('default')
  })
})
