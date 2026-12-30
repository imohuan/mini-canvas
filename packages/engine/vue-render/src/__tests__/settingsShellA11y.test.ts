/**
 * SettingsShell 无障碍基础（源码断言，Node 环境无 DOM 挂载）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const source = readFileSync(
  fileURLToPath(new URL('../components/SettingsShell.vue', import.meta.url)),
  'utf-8',
)
const script = source.slice(0, source.indexOf('</script>'))

describe('SettingsShell 无障碍基础', () => {
  it('最小化（悬浮球）时 Esc 不关闭，输入法合成中忽略 Esc', () => {
    expect(script).toMatch(/e\.isComposing/)
    expect(script).toMatch(/props\.closeOnEsc && !minimized\.value/)
  })

  it('打开时聚焦对话框，卸载时归还之前的焦点', () => {
    expect(script).toContain('previousFocus')
    expect(script).toContain("dialogEl.value?.focus({ preventScroll: true })")
    expect(script).toMatch(/previousFocus\.focus\(\)/)
    expect(source).toMatch(/role="dialog"[\s\S]*tabindex="-1"/)
  })

  it('悬浮球支持 Enter 与 Space 展开', () => {
    expect(source).toContain('@keydown.enter.prevent="restoreFromBall"')
    expect(source).toContain('@keydown.space.prevent="restoreFromBall"')
  })
})
