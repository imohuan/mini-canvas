/**
 * RenderProvider 卸载关闭契约：
 * - 没有 dispose() 时必须兜底 ctx.stop()（否则插件定时器/订阅泄漏）；
 * - dispose 同步抛错 / 异步拒绝都要被接住，且兜底 stop；
 * - 启动失败（error 态）要停掉启动阶段计时器。
 *
 * 组件行为在 .vue `<script setup>` 中，Node 环境无 DOM 挂载；按本包既有测试风格
 * 直接对源码做关键断言。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const source = readFileSync(
  fileURLToPath(new URL('../RenderProvider.vue', import.meta.url)),
  'utf-8',
)
const script = source.slice(0, source.indexOf('</script>'))

describe('RenderProvider 关闭兜底', () => {
  it('onUnmounted 走统一 shutdownResult，不再只调可选 dispose', () => {
    expect(script).toContain('void shutdownResult(value)')
    expect(script).not.toContain('void value.dispose?.()')
    expect(script).toMatch(/typeof result\.dispose !== 'function'/)
    expect(script).toContain('stopContext(result)')
  })

  it('dispose 抛错 / 拒绝被捕获并兜底 stop', () => {
    expect(script).toMatch(/async function shutdownResult/)
    expect(script).toMatch(/try \{\s*await result\.dispose\(\)/)
    expect(script).toMatch(/catch \(err\) \{\s*reportShutdownError\(err\)[\s\S]*stopContext\(result\)/)
  })

  it('启动失败时停掉 phaseTimer', () => {
    expect(script).toMatch(/catch \(e\) \{[\s\S]*clearPhaseTimer\(\)/)
    expect(script).toMatch(/function clearPhaseTimer\(\)/)
  })
})
