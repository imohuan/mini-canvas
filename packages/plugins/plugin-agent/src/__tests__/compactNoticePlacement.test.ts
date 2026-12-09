/**
 * 压缩提示必须固定在输入框上方（用户 2026-12-09 截图）。
 *
 * 旧实现把「正在压缩 / 已压缩」画在 AgentMessageList 的滚动内容里，
 * 向上翻历史时提示会跟着滚走。这里是**源码级守卫**（滚动中的真实位置另由真机 Chrome
 * 验证），钉住三点：
 * 1. 提示不在消息流组件里；
 * 2. 提示在消息流与输入区之间（固定布局，不参与滚动）；
 * 3. 压缩中 / 完成两块都还在，aria-live 和关闭按钮没丢。
 */
import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSfcWithStyles } from './readSfcWithStyles'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (name: string): string =>
  readSfcWithStyles(path.resolve(HERE, '../ui/conversation', name))

describe('压缩提示固定在输入框上方', () => {
  const conversation = read('AgentConversation.vue')
  const messageList = read('AgentMessageList.vue')

  it('消息流里不再画压缩提示', () => {
    expect(messageList).not.toContain('ac-compact-note')
    expect(messageList).not.toContain('s.compactNotice')
  })

  it('提示挂在消息流和输入区之间', () => {
    const listAt = conversation.indexOf('<AgentMessageList')
    const slotAt = conversation.indexOf('ac-compact-slot')
    const composerAt = conversation.indexOf('<AgentComposer')
    expect(listAt).toBeGreaterThan(-1)
    expect(slotAt).toBeGreaterThan(listAt)
    expect(composerAt).toBeGreaterThan(slotAt)
  })

  it('压缩中与完成两块都保留，且可关闭、可播报', () => {
    expect(conversation).toContain('s.compacting')
    expect(conversation).toContain('s.compactNotice')
    expect(conversation).toContain('正在压缩上下文…')
    expect(conversation).toContain('aria-live="polite"')
    expect(conversation).toContain('s.compactNotice = \'\'')
  })
})
