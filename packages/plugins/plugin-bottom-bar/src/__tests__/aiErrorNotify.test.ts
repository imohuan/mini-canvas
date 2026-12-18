/**
 * AI 按钮的契约（用户 2026-11-20 / 2026-12-18）。
 *
 * 用户口径：失败要弹全局 notify，不要在底栏里排一行错误小字 ——
 * 那行字会把右侧按钮区撑宽、把底栏挤成两行，而且错误消失后布局还回不去。
 * 超时从 2026-12-18 起搬进后台（动作声明 `pollTimeoutMs`），前端只负责提交与显示。
 * 这里钉住源码契约（运行时的 notify 由 ctx 提供，单测不装主题）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL('../node-bottom-bar/' + name, import.meta.url)), 'utf8')

describe('AI 按钮失败的提示通道', () => {
  const logic = read('useBottomBarAiActions.ts')
  const actions = read('BottomBarActions.vue')
  const css = readFileSync(fileURLToPath(new URL('../node-bottom-bar/bottom-bar-cards.css', import.meta.url)), 'utf8')

  /**
   * 失败必须**看得见**（用户 2026-12-12：点了 AI 按钮「没有任何效果」，失败时也不弹东西）。
   *
   * 旧写法只有 `tryGet('notify')?.error(...)` 一条路，而 notify 由主题插件提供 ——
   * 主题组件没装时 `?.` 把失败**静默吞掉**。所以现在要求：notify 拿不到时有降级通道。
   */
  it('失败走 ctx 的 notify.error，并且 notify 缺失时有降级通道', () => {
    expect(logic).toContain("tryGet<NotifyContract>('notify')")
    expect(logic).toContain('notify.error(r.error)')
    // 降级：全局通知不在时，退到画布浮字（跟随鼠标），保证屏幕上有反馈
    expect(logic).toContain("source: 'bottom-bar'")
    expect(logic).toContain('followPointer: true')
    // 不允许回到「只有 ?.error 一条路」的写法
    expect(logic).not.toMatch(/tryGet<NotifyContract>\('notify'\)\?\.error\(/)
  })

  it('执行交给后台：前端只下单，不自己跑流、不在卸载时取消（用户 2026-12-18）', () => {
    expect(logic).toContain('submitAiRewriteJob')
    expect(logic).toContain('AI_REWRITE_ACTION_ID')
    // 旧实现在这里 abort，正是「拖一下节点就变成取消」的根因
    expect(logic).not.toMatch(/abort\(\)/)
    expect(logic).not.toContain('requestAiText')
  })

  /**
   * 超时与重试已经搬到**后台**（动作声明 `pollTimeoutMs` + `aiRetries`）。
   *
   * 这里只钉前端这一侧：下单时要把重试轮数带上去（不带后台就用默认值），
   * 并且不再自己 abort。**不**去读后台源码断言 —— 插件包不该依赖 monorepo 的目录布局
   *（后台那条链由 `apps/server` 自己的测试钉住）。
   */
  it('重试轮数交给后台：前端下单时带上 aiRetries，不自己 abort', () => {
    expect(logic).toContain('retryRounds')
    const submit = readFileSync(fileURLToPath(new URL('../node-bottom-bar/aiRewriteSubmit.ts', import.meta.url)), 'utf8')
    expect(submit).toMatch(/aiRetries/)
    expect(submit).toContain('AI_REWRITE_ACTION_ID')
  })

  it('底栏里没有可见的错误小字（只留 sr-only 播报）', () => {
    expect(actions).not.toContain('class="nb-ai-error"')
    expect(actions).toMatch(/role="alert"/)
    expect(actions).toContain('sr-only')
    // 样式也删掉：留着会让后来又有人把可见元素挂回这个类
    expect(css).not.toMatch(/^\.nb-ai-error\s*\{/m)
  })
})
