/**
 * 队列「⋯」菜单改成两行（用户口径 2026-12-01）。
 *
 * 用户原话：「队列菜单中你的这个菜单下拉里面的内容 UI 效果不佳，你可以做成 2 行进行显示，
 * 参考这里的 agent 模式下拉菜单。」
 *
 * 现状问题：两项都是「动作名 + 一行小字说明」，说明带 nowrap + 省略号、菜单又只有 180px，
 * 所以被截成「改完发送，位…」。期望：与创作模式菜单同构（ac-mode-item 两行）、
 * 说明可换行，不再被截断。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const composer = readFileSync(path.resolve(HERE, '../ui/conversation/AgentComposer.vue'), 'utf8')
const css = readFileSync(path.resolve(HERE, '../ui/conversation/agent-composer/part4.css'), 'utf8')

/** 队列菜单那一段（从「编辑消息」到它的 DropdownMenuContent 收尾） */
function queueMenuBlock(): string {
  const at = composer.indexOf('编辑消息')
  const end = composer.indexOf('</DropdownMenuContent>', at)
  return at < 0 || end < 0 ? '' : composer.slice(at, end)
}

describe('队列菜单两行', () => {
  it('两项都套 ac-mode-item（两行结构，与创作模式同构）', () => {
    const block = queueMenuBlock()
    expect(block).toContain('class="ac-mode-item"')
    expect(block).toContain('class="ac-mode-name"')
    expect(block).toContain('class="ac-mode-desc"')
    expect(block).toContain('编辑消息')
    expect(block).toContain('关闭排队')
  })

  it('说明文字不再用会截断的单行 hint，菜单也不再锁 180px', () => {
    const block = queueMenuBlock()
    expect(block).not.toContain('ac-menu-hint')
    expect(block).not.toContain("minWidth: '180px'")
  })

  it('说明允许换行（ac-mode-desc 是 normal + break-word）', () => {
    const rule = /\.ac-mode-desc\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
    expect(rule).toContain('white-space: normal')
    expect(rule).toContain('word-break: break-word')
  })
})
