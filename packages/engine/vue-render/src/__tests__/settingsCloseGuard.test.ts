/**
 * 设置面板的关闭入口（用户口径 2026-12-11）。
 *
 * 用户原话：「很多时候修改着修改着不小心点到外面，设置界面就关闭了，这样会很麻烦」
 * 「我希望把它做成点击遮罩无法关闭，只有点击 ESC 快捷键或者点击设置界面右上角的按钮，才能关闭」
 *
 * 所以：点遮罩**不关**（默认），✕ 与 Esc 照常关。
 * 这两条断言盯着这个前提，别再被改回「点外面就关」。
 *
 * 只读源码断言：外壳是 .vue，里面的行为全在模板与几个函数上，
 * 没有可单测的纯函数；这里钉住「默认值 + 两条通道各走各的开关」。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const shell = readFileSync(
  fileURLToPath(new URL('../components/SettingsShell.vue', import.meta.url)),
  'utf-8',
)

/** 取出 <script setup> 那一段：模板与样式里的同名文案不算 */
const script = shell.slice(0, shell.indexOf('</script>'))

describe('设置面板：点遮罩不关，Esc / ✕ 才关', () => {
  it('点遮罩默认不关闭（closeOnMask 默认 false）', () => {
    expect(script).toMatch(/closeOnMask:\s*false/)
    expect(script, '点遮罩仍然直接关面板').toMatch(
      /function onMaskClick\(\)[\s\S]{0,80}if \(props\.closeOnMask\) close\(\)/,
    )
  })

  it('Esc 默认仍能关闭，且不再受遮罩开关牵连', () => {
    expect(script).toMatch(/closeOnEsc:\s*true/)
    const esc = /function onKeydown\(([\s\S]{0,160}?)\n\}/.exec(script)?.[1] ?? ''
    expect(esc, '找不到 onKeydown').not.toBe('')
    expect(esc, 'Esc 必须在').toContain("e.key === 'Escape'")
    expect(esc, 'Esc 还要看 closeOnMask（两者又被绑回一起）').toContain('props.closeOnEsc')
    expect(esc).not.toContain('closeOnMask')
  })

  it('右上角 ✕ 一直能关（不受任何开关影响）', () => {
    expect(shell).toMatch(/aria-label="关闭"[^>]*@click="close"/)
  })
})
