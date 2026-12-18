import { describe, it, expect } from 'vitest'
import { diffGraph } from '../graphDiff'

/**
 * 本地删除 data 键必须显式传达（dataUnset）—— 服务端浅合并删不掉键，
 * 缺这个表达时「恢复整幅画面」这类清字段操作落盘后字段还在（2026-10-29 视频裁剪实测）。
 */
describe('diffGraph: data 键删除的表达', () => {
  it('本地删掉的 data 键进 dataUnset', () => {
    const base = [{ id: '2', type: 'video', position: { x: 0, y: 0 }, data: { label: 'v', cropRect: { x: 1, y: 2, width: 3, height: 4 } } }]
    const mine = [{ id: '2', type: 'video', position: { x: 0, y: 0 }, data: { label: 'v' } }]
    const ops = diffGraph(base, mine)
    expect(ops.update).toHaveLength(1)
    const entry = ops.update[0] as { dataUnset?: string[] }
    expect(entry.dataUnset).toEqual(['cropRect'])
  })

  it('新增的键与改值不产生 dataUnset；键没变也不产生', () => {
    const base = [{ id: '2', type: 'video', position: { x: 0, y: 0 }, data: { label: 'v', a: 1 } }]
    const mine = [{ id: '2', type: 'video', position: { x: 1, y: 0 }, data: { label: 'v2', a: 2, b: 3 } }]
    const ops = diffGraph(base, mine)
    expect(ops.update).toHaveLength(1)
    expect((ops.update[0] as { dataUnset?: string[] }).dataUnset).toBeUndefined()
  })

  it('键序不同但内容相同不误判（键删除判据不吃假信号）', () => {
    const base = [{ id: '2', type: 'video', position: { x: 0, y: 0 }, data: { a: 1, label: 'v' } }]
    const mine = [{ id: '2', type: 'video', position: { x: 0, y: 0 }, data: { label: 'v', a: 1 } }]
    const ops = diffGraph(base, mine)
    expect(ops.update).toHaveLength(0)
  })
})

describe('diffGraph: 更新只带真正改过的字段', () => {
  it('只改了输入提示词时，不把其它未改 data 字段也发回去覆盖云端', () => {
    const base = [
      {
        id: '1',
        type: 'text',
        position: { x: 0, y: 0 },
        data: { label: '文本 1', barPrompt: 'old', text: '云端刚写入的正文' },
      },
    ]
    const mine = [
      {
        id: '1',
        type: 'text',
        position: { x: 0, y: 0 },
        data: { label: '文本 1', barPrompt: 'new', text: '云端刚写入的正文' },
      },
    ]

    const ops = diffGraph(base, mine)
    expect(ops.update).toHaveLength(1)
    const update = ops.update[0] as {
      id: string
      data?: Record<string, unknown>
      position?: unknown
    }
    expect(update.id).toBe('1')
    expect(update.data).toEqual({ barPrompt: 'new' })
    expect(update.position).toBeUndefined()
  })

  it('只移动节点时，不带 data 字段', () => {
    const base = [
      {
        id: '1',
        type: 'image',
        position: { x: 0, y: 0 },
        data: { label: '图片 1', barPrompt: 'old' },
      },
    ]
    const mine = [
      {
        id: '1',
        type: 'image',
        position: { x: 80, y: 40 },
        data: { label: '图片 1', barPrompt: 'old' },
      },
    ]

    const ops = diffGraph(base, mine)
    expect(ops.update).toEqual([{ id: '1', position: { x: 80, y: 40 } }])
  })

  it('只有无法表达的字段删除时，不退回整包更新', () => {
    const base = [
      {
        id: '1',
        type: 'text',
        position: { x: 0, y: 0 },
        data: { label: '文本 1' },
        legacy: 'old',
      },
    ]
    const mine = [
      {
        id: '1',
        type: 'text',
        position: { x: 0, y: 0 },
        data: { label: '文本 1' },
      },
    ]

    expect(diffGraph(base, mine).update).toEqual([])
  })

  it('连线只改端点时，只发端点字段', () => {
    const base = [
      {
        id: 'e1',
        source: 'a',
        target: 'b',
        type: 'custom',
        data: { label: 'keep' },
      },
    ]
    const mine = [
      {
        id: 'e1',
        source: 'a',
        target: 'c',
        type: 'custom',
        data: { label: 'keep' },
      },
    ]

    expect(diffGraph(base, mine).update).toEqual([{ id: 'e1', target: 'c' }])
  })
})
