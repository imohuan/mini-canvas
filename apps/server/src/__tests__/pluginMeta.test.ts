import { describe, it, expect } from 'vitest'
import {
  changelogOf,
  normalizeChangelog,
  plumeDescriptionOf,
  plumeTitleOf,
} from '../npm/pluginMeta.js'

describe('pluginMeta —— package.json plume 段读取规则', () => {
  it('plume.changelog 支持版本号 → 字符串 / 字符串数组', () => {
    const map = normalizeChangelog({
      '0.1.24': '修复了一处问题',
      '0.1.25': ['新增 A', '优化 B'],
      '0.1.26': '   ',
    })
    expect(map).toEqual({
      '0.1.24': '修复了一处问题',
      '0.1.25': '新增 A\n优化 B',
    })
  })

  it('plume.changelog 也支持数组写法（version + notes/text）', () => {
    const map = normalizeChangelog([
      { version: '1.0.0', notes: '首个版本' },
      { version: '1.1.0', text: ['支持新能力', '修复缺陷'] },
      { version: '', notes: '缺版本号应忽略' },
    ])
    expect(map).toEqual({
      '1.0.0': '首个版本',
      '1.1.0': '支持新能力\n修复缺陷',
    })
  })

  it('changelogOf 精确取目标版本，兼容 v 前缀；取不到返回 undefined', () => {
    const plume = { changelog: { '0.1.24': '修复 A', 'v0.1.25': '新增 B' } }
    expect(changelogOf(plume, '0.1.24')).toBe('修复 A')
    expect(changelogOf(plume, '0.1.25')).toBe('新增 B')
    expect(changelogOf(plume, '9.9.9')).toBeUndefined()
    expect(changelogOf(undefined, '0.1.24')).toBeUndefined()
  })

  it('兼容 plume.releaseNotes 别名', () => {
    expect(changelogOf({ releaseNotes: { '2.0.0': '大版本更新' } }, '2.0.0')).toBe('大版本更新')
  })

  it('描述优先 plume.description，没写才回落顶层 description', () => {
    expect(plumeDescriptionOf({ description: '插件自己的说明' }, 'npm 顶层说明')).toBe('插件自己的说明')
    expect(plumeDescriptionOf({}, 'npm 顶层说明')).toBe('npm 顶层说明')
    expect(plumeDescriptionOf(undefined, '  ')).toBeUndefined()
  })

  it('标题只读 plume.title，空串不采', () => {
    expect(plumeTitleOf({ title: ' 底部状态栏 ' })).toBe('底部状态栏')
    expect(plumeTitleOf({ title: '' })).toBeUndefined()
    expect(plumeTitleOf(undefined)).toBeUndefined()
  })
})
