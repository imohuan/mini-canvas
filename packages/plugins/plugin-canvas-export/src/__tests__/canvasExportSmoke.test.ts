/**
 * canvas-export smoke：装配导出命令插件不抛、命令已注册（P1-15 补每包 smoke）。
 */
import { describe, it, expect } from 'vitest'
import { Context } from '@plume-canvas/canvas-data'
import { Selection } from '@plume-canvas/canvas-data'
import { CommandRegistry } from '@plume-canvas/kernel'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { canvasExportPlugin } from '../canvasExportPlugin'

function boot() {
  const ctx = new Context()
  ctx.inject('selection', new Selection())
  ctx.inject('command', new CommandRegistry())
  ctx.plugin(canvasExportPlugin)
  return ctx
}

describe('canvas-export 装配 smoke', () => {
  it('插件可装配启动；canvas-export:full / :selected 命令已注册（浏览器外不装 DOM 也安全）', async () => {
    const ctx = boot()
    await ctx.start()
    const cmd = ctx.get<{ has(id: string): boolean }>('command')
    expect(cmd.has('canvas-export:full')).toBe(true)
    expect(cmd.has('canvas-export:selected')).toBe(true)
    ctx.stop()
  })
})

/**
 * 导出失败必须**看得见**（用户 2026-12-12「点了没反应，失败也不弹任何提示」同类问题）。
 *
 * 旧实现这些分支只 `console.warn` / `console.error` 就 return：用户点「导出画布」
 * → 遮罩消失 → 没有图、也没有任何提示，只能打开控制台才知道原因。
 * 这里钉住源码结构：每个"放弃导出"的分支都要经过 tellExportFailed。
 */
describe('导出失败必须给用户可见的提示', () => {
  const src = readFileSync(
    fileURLToPath(new URL('../canvasExportPlugin.ts', import.meta.url)),
    'utf-8',
  )

  it('有统一的失败提示出口，且 notify 缺失时有画布浮字兜底', () => {
    expect(src).toContain('function tellExportFailed')
    expect(src).toContain("ctx.tryGet<{ error?(m: string): unknown }>('notify')")
    expect(src).toContain("source: 'canvas-export'")
    expect(src).toContain('followPointer: true')
  })

  it('放弃导出的分支不再只写 console 就 return', () => {
    // 这些文案原来都是 console.warn(...) + return，现在必须走 tellExportFailed
    for (const text of [
      '没有选中节点',
      '未找到画布元素',
      '选中节点不在画布上',
      '导出范围为空',
      '内容过大',
      '超过上限',
      '无法创建导出画布',
      '超出上限',
      '不可见或尺寸为 0',
    ]) {
      expect(src, text + ' 应当走 tellExportFailed').not.toMatch(
        new RegExp("console\\.warn\\([^)]*" + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      )
    }
    expect(src).toContain("tellExportFailed('画布当前不可见或尺寸为 0")
  })

  it('并发导出有重入锁，finally 只还原本次真正改过的状态', () => {
    expect(src).toContain('let exportInFlight = false')
    expect(src).toMatch(/if \(exportInFlight\) return/)
    expect(src).toContain('let viewportTouched = false')
    expect(src).toContain('if (viewportTouched) vp.setViewport(saved)')
    expect(src).toContain('restoreTitleColors?.()')
  })

  it('整体失败（catch）与缺块都走同一个出口', () => {
    expect(src).toMatch(/catch \(err\)[\s\S]{0,200}tellExportFailed/)
    expect(src).toMatch(/failedTiles > 0[\s\S]{0,200}tellExportFailed/)
  })
})
