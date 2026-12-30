/**
 * 连线切割的 Alt/滚轮拦截范围守卫：
 * - Alt 只在光标位于画布上时才进入切割模式/拦截按键，不能全局吞掉页面 Alt；
 * - 滚轮只在切割手势或 Alt 悬停画布上时拦截；
 * - 删边走 doc.removeEdges（内部 withRecord），不再声称调用 ctx.history.withRecord。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(path.resolve(HERE, '../edgeCuttingPlugin.ts'), 'utf8')

describe('edge-cutting 拦截范围', () => {
  it('Alt 按在画布外不进入切割模式、不 stopEvent', () => {
    const keydown = SRC.slice(SRC.indexOf('const onKeyDown'), SRC.indexOf('const onKeyUp'))
    expect(keydown).toContain('if (!this.pointerInsideCanvas) return')
    expect(keydown.indexOf('if (!this.pointerInsideCanvas) return')).toBeLessThan(keydown.indexOf('this.stopEvent(event)'))
  })

  it('滚轮只在切割中或 Alt 悬停画布上时拦截', () => {
    expect(SRC).toContain('this.cutting || (this.altDown && this.pointerInsideCanvas)')
  })

  it('pointercancel 会复位切割会话；注释与实现一致（doc.removeEdges 自带 withRecord）', () => {
    expect(SRC).toContain("window.addEventListener('pointercancel', onPointerCancel")
    expect(SRC).toContain('doc.removeEdges 内部用 history.withRecord')
    expect(SRC).not.toMatch(/ctx\.history\.withRecord/)
  })
})
