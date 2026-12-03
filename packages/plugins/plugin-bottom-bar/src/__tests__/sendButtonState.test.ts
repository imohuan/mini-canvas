/**
 * 发送按钮什么时候变红、花费怎么写「约」（用户 2026-12-03）。
 *
 * 之前这两个行为只能靠「读 .vue 源码里有没有某行字」来守，改实现就误报，
 * 也测不出真正要紧的分界：**数量超上限只提醒，不能把按钮变红**。
 */
import { describe, expect, it } from 'vitest'
import { approxCostText, isSendBlocked } from '../node-bottom-bar/sendButtonState'

describe('isSendBlocked', () => {
  it('模型不收已连素材（error）→ 变红', () => {
    expect(isSendBlocked({ blockingHint: '当前模型不支持音频输入，移除后才能发送' })).toBe(true)
  })

  it('引用失效 → 变红', () => {
    expect(isSendBlocked({ invalidHint: '有 1 个引用已失效' })).toBe(true)
  })

  it('只有「数量超了」这种提醒时不变红（超一张图还能发）', () => {
    expect(isSendBlocked({})).toBe(false)
  })

  it('都空 → 不变红', () => {
    expect(isSendBlocked({ invalidHint: '', blockingHint: '' })).toBe(false)
  })
})

describe('approxCostText', () => {
  it('普通价格一律加「约」', () => {
    expect(approxCostText('¥0.33')).toBe('约 ¥0.33')
    expect(approxCostText('0.65积分')).toBe('约 0.65积分')
  })

  it('provider 已经写了「约」就不再叠一层', () => {
    expect(approxCostText('约 ¥1.20')).toBe('约 ¥1.20')
  })

  it('没价时的「—」原样返回，不写成「约 —」', () => {
    expect(approxCostText('—')).toBe('—')
  })

  it('空值 → 空串（按钮不显示价格）', () => {
    expect(approxCostText('  ')).toBe('')
    expect(approxCostText(undefined)).toBe('')
  })
})
