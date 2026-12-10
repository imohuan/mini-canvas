/**
 * ask 字段 → 面板控件的归一（用户口径 2026-12-11）。
 *
 * ask 的字段类型是 AI 自由声明的，和面板认识的词表不同；
 * 归一后必须能渲染出对应控件，不能全落回文本框。
 */
import { describe, expect, it } from 'vitest'
import { askFieldsToParams } from '../model/approvalUi.js'

describe('ask 字段归一', () => {
  it('各类型映射到正确的控件', () => {
    const out = askFieldsToParams([
      { key: 'a', label: '文本', type: 'text', default: 'x' },
      { key: 'b', label: '多选', type: 'multiselect', options: ['A', 'B'], default: ['A'] },
      { key: 'c', label: '勾选', type: 'checkbox', default: true },
      { key: 'd', label: '单选按钮', type: 'radio', options: ['高', '低'], default: '高' },
      { key: 'e', label: '滑块', type: 'slider', default: 5, min: 0, max: 10 },
      { key: 'f', label: '日期', type: 'date', default: '2026-01-01' },
      { key: 'g', label: '单选下拉', type: 'select', options: ['A', 'B'], default: 'A' },
    ] as never[])
    const by = (k: string) => out.find((f) => f.key === k)
    expect(by('a')?.type).toBe('string')
    expect(by('b')?.kind).toBe('multiselect')
    expect(by('b')?.default).toEqual(['A'])
    expect(by('c')?.type).toBe('boolean')
    expect(by('d')?.type).toBe('grid')
    expect(by('e')?.type).toBe('number')
    expect(by('e')?.min).toBe(0)
    expect(by('e')?.max).toBe(10)
    expect(by('f')?.type).toBe('string')
    expect(by('f')?.placeholder).toBe('YYYY-MM-DD')
    expect(by('g')?.type).toBe('select')
  })

  it('字符串选项归一成 {label, value}', () => {
    const out = askFieldsToParams([
      { key: 'a', label: '多选', type: 'multiselect', options: ['苹果', '香蕉'] },
    ] as never[])
    expect(out[0]?.options).toEqual([
      { label: '苹果', value: '苹果' },
      { label: '香蕉', value: '香蕉' },
    ])
  })
})
