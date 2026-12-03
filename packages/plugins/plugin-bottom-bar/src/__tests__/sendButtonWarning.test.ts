/**
 * 发送按钮的模板接线（用户 2026-12-03）。
 *
 * 这里只锁「模板有没有真的用上那份状态」—— 花不花「约」、什么时候变红，
 * 都由 sendButtonState 单测覆盖，不再靠读源码里的字符串来守。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const src = readFileSync(resolve(__dirname, '../node-bottom-bar/BottomBarActions.vue'), 'utf8')

describe('发送按钮花费文案', () => {
  it('模板显示的是处理过的那份文案，不是原始 sendLabel', () => {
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
