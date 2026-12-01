/**
 * 全屏预览必须**自己拿回指针**（2026-12-01 用户实测）。
 *
 * 用户原话：「从生成历史进入图片预览的时候，控制的是历史记录这个弹出框面板，
 * 无法控制图片预览」。
 *
 * 根因：生成历史是模态 Dialog（reka-ui），打开时会把 **body 的 pointer-events 设成 none**，
 * 只有 DialogContent 那一层是 auto。MediaViewer 被 Teleport 到 body 下，pointer-events
 * 会从 body 继承 none —— 预览全屏铺在那，鼠标却一直落在下面的历史面板上。
 *
 * 修法：.mv-root 显式写 pointer-events: auto，把整棵预览树拉回可交互。
 * 这条断言盯着这个前提，别再被「body 锁指针」拖回原样。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const viewer = readFileSync(new URL('../MediaViewer.vue', import.meta.url), 'utf-8')
const style = viewer.slice(viewer.lastIndexOf('<style'))

function ruleOf(selector: string): string {
  const at = style.indexOf(selector + ' {')
  if (at < 0) throw new Error('样式里找不到规则：' + selector)
  const end = style.indexOf('}', at)
  return style.slice(at, end)
}

describe('全屏预览的指针锁', () => {
  it('根层显式 pointer-events: auto（模态弹窗把 body 锁成 none 时仍能操作）', () => {
    const rule = ruleOf('.mv-root')
    expect(rule, '缺少 pointer-events: auto —— body 的 none 会继承下来，鼠标落到下层弹窗').toMatch(
      /pointer-events:\s*auto/,
    )
  })
})
