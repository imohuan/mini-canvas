import { describe, expect, it } from 'vitest'
import { providerSourceLabel } from '../node-bottom-bar/useBottomBarActions'

describe('底栏 provider 来源', () => {
  it('插件自带的平台显示插件名', () => {
    expect(
      providerSourceLabel({
        providerTitle: '火山引擎 · 音频生成',
        providerOrigin: 'plugin',
        providerOwner: { kind: 'plugin', id: 'plugin-a', title: '插件 A' },
      }),
    ).toBe('火山引擎 · 音频生成 · 插件 · 插件 A')
  })

  it('随包自带 / 数据目录说清楚，不再只有一个模型名', () => {
    expect(
      providerSourceLabel({ providerTitle: '火山引擎 · 音频生成', providerOrigin: 'builtin' }),
    ).toBe('火山引擎 · 音频生成 · 随包自带')
    expect(
      providerSourceLabel({ providerTitle: '我的平台', providerOrigin: 'user' }),
    ).toBe('我的平台 · 数据目录')
  })

  it('老宿主没给来源字段时保持空串，界面不显示空标签', () => {
    expect(providerSourceLabel({})).toBe('')
  })
})
