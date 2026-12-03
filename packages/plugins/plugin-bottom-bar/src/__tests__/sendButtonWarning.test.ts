/**
 * 发送按钮的花费文案（用户 2026-12-03）。
 *
 * 用户口径：价格必须写成「约」，不能报精确数字 ——
 * 预估价按定价表算，实际扣费由平台结算，可能有出入。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const src = readFileSync(resolve(__dirname, '../node-bottom-bar/BottomBarActions.vue'), 'utf8')

describe('发送按钮花费文案', () => {
  it('有单独一份带「约」的花费文案，模板不再直接用原始 sendText 显示', () => {
    expect(src).toContain('const sendCostText = computed')
    expect(src).toContain("raw.startsWith('约')")
    expect(src).toContain('nb-send-text">{{ sendCostText }}')
  })

  it('悬停提示里的花费也走这份文案', () => {
    expect(src).toContain('const cost = sendCostText.value')
  })
})

describe('不能发送时的按钮', () => {
  it('按钮带 is-blocked，并把左侧图标换成警告图标', () => {
    expect(src).toContain("'is-blocked': blocked")
    expect(src).toContain('blocked ? iconWarn : iconSend')
  })

  it('独立的警告小图标已移除', () => {
    expect(src).not.toContain('nb-gap-hint')
  })
})
