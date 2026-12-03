import { describe, it, expect } from 'vitest'
import { pluginPackageName, pluginShortName, pluginTitleOf } from '../pluginTitles'

/**
 * 用户口径 2026-12-03：显示名只来自插件自己的 package.json（plume.title），
 * 代码里不维护任何硬编码名字表。
 */

describe('pluginPackageName', () => {
  it('用清单里 package.json 的真实包名（第三方可能不叫 @plume-canvas/<目录名>）', () => {
    expect(pluginPackageName({ id: 'plugin-showcase', pkg: 'plume-canvas-showcase' })).toBe('plume-canvas-showcase')
    expect(pluginPackageName({ id: 'plugin-x', pkg: '@otherscope/plugin-x' })).toBe('@otherscope/plugin-x')
  })

  it('老后台没有 pkg 字段时才按自带件约定拼 @plume-canvas/', () => {
    expect(pluginPackageName({ id: 'plugin-node-image' })).toBe('@plume-canvas/plugin-node-image')
    expect(pluginPackageName(undefined, 'plugin-node-image')).toBe('@plume-canvas/plugin-node-image')
  })
})

describe('pluginShortName', () => {
  it('包名 / 清单 id / 目录名归一成同一个短名', () => {
    expect(pluginShortName('@plume-canvas/plugin-node-image')).toBe('plugin-node-image')
    expect(pluginShortName('plume-canvas__plugin-node-image')).toBe('plugin-node-image')
    expect(pluginShortName('plugin-node-image')).toBe('plugin-node-image')
  })
})

describe('pluginTitleOf', () => {
  it('用条目自带的 title（来源是 package.json 的 plume.title）', () => {
    expect(pluginTitleOf('@plume-canvas/plugin-node-image', { pkg: '@plume-canvas/plugin-node-image', title: '图片节点' })).toBe(
      '图片节点',
    )
  })

  it('多个来源按传入顺序取第一个命中的 title', () => {
    expect(
      pluginTitleOf(
        '@plume-canvas/plugin-node-video',
        { id: 'plugin-node-video', title: '视频节点' },
        { pkg: '@plume-canvas/plugin-node-video', title: '后来的名字' },
      ),
    ).toBe('视频节点')
  })

  it('来源 id 写法不同也能对上（包名 vs 清单 id）', () => {
    expect(pluginTitleOf('@plume-canvas/plugin-node-image', { id: 'plume-canvas__plugin-node-image', title: '图片节点' })).toBe(
      '图片节点',
    )
  })

  it('任何来源都没有 title 时退回短包名，不编造中文名，也不带 @scope', () => {
    const name = pluginTitleOf('@plume-canvas/plugin-unknown-thing')
    expect(name).toBe('plugin-unknown-thing')
    expect(name).not.toContain('@plume-canvas/')
  })

  it('命中的条目 title 为空时不挡后面的来源', () => {
    expect(
      pluginTitleOf(
        '@plume-canvas/plugin-node-audio',
        { pkg: '@plume-canvas/plugin-node-audio', title: '   ' },
        { id: 'plugin-node-audio', title: '音频节点' },
      ),
    ).toBe('音频节点')
  })
})
