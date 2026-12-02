/**
 * 参数区内联下拉：**按内容宽，最小 80、最大 220**。
 *
 * 用户 2026-11-09 定稿口径：「我这边只需要它满足最小宽度，最大宽度限制一下，
 * 而不是这种固定的宽度」。场景是动作的唯一参数是下拉，会铺到底栏那一行。
 *
 * 走过的弯路（别再回去）：
 * 1. 只给内联那格撑到 148px —— 模型那格按内容到了 183px，还是一大一小；
 * 2. 两格 flex: 1 1 0 平分 —— 确实等宽，但两个下拉都撑到 220px，
 *    值很短时右边空一大片（用户截图：「扩展到全屏干啥」）。
 *
 * 现在的做法：这一格 flex: none（不抢剩余空间，值短就窄）+ 下限 80 + 上限 220。
 * 模型下拉那格（.nb-field--action）不设下限、只留 220 上限；触发器最小 85px、宽度随内容。
 */
import { describe, expect, it } from 'vitest'
import { readBottomBarCss } from './readBottomBarCss'

const CSS = readBottomBarCss().replace(/\/\*[\s\S]*?\*\//g, '')

function blockOf(selector: string): string {
  const at = CSS.indexOf(selector + ' {')
  if (at < 0) throw new Error('找不到样式块：' + selector)
  const open = CSS.indexOf('{', at)
  const close = CSS.indexOf('}', open)
  return CSS.slice(open + 1, close)
}

describe('参数区内联下拉：按内容宽而不是固定宽', () => {
  it('这一格不参与 flex 分配（值短就该窄）', () => {
    const body = blockOf('.nb-field--params:has(.tpg-inline)')
    expect(body).toMatch(/flex:\s*none/)
    expect(body, '不该再写 flex: 1 1 0（那会把两格拉满）').not.toMatch(/flex:\s*1 1 0/)
  })

  it('下限 80、上限按变量给（默认 260，长名字才省略）', () => {
    const body = blockOf('.nb-field--params:has(.tpg-inline)')
    expect(body).toMatch(/min-width:\s*80px/)
    // 用户 2026-12-02：按钮随内容自适应，到上限才省略；默认上限 260
    expect(body).toMatch(/max-width:\s*var\(--nb-param-max,\s*260px\)/)
  })

  /**
   * 模型下拉那格：**不设下限**，宽度交给触发器内容（用户 2026-11-10）。
   *
   * 以前这里写死 148px，和触发器自己的 min-width 打架：短模型名时外壳比按钮宽一截，
   * 长模型名时又把按钮压窄，看起来就是「文字挤在一起」。触发器的最小宽度定为 85px。
   */
  it('模型下拉那格只留上限，不设下限', () => {
    const body = blockOf('.nb-field--action')
    expect(body).toMatch(/min-width:\s*0/)
    // 宽度交给触发器自己（按内容自适应），格子本身不再写死上限
    expect(body).toMatch(/max-width:\s*100%/)
    expect(body).not.toMatch(/min-width:\s*148px/)
  })

  it('模型触发器按内容自适应，最小 85px', () => {
    const body = blockOf('.nb-model-trigger')
    expect(body).toMatch(/min-width:\s*85px/)
    expect(body).toMatch(/width:\s*auto/)
    expect(body).toMatch(/max-width:\s*var\(--nb-model-max,\s*260px\)/)
  })

  /* 触发器填满那一格：格子宽度已由 max-content + 80/220 定死，触发器缩会窄出一圈 */
  it('触发器填满那一格', () => {
    const body = blockOf(".nb-field--params .tpg-inline [data-slot='select-trigger']")
    expect(body).toMatch(/width:\s*100%/)
  })

  it('.tpg-inline 自己的下限也是 80（与这一格对齐）', () => {
    expect(blockOf('.nb-field--params .tpg-inline')).toMatch(/min-width:\s*80px/)
  })

  it('摘要按钮那一格不受影响（仍按内容收缩）', () => {
    expect(blockOf('.nb-field--params')).toMatch(/flex:\s*0 1 auto/)
  })

  /**
   * 用户 2026-12-02 口径：参数下拉**宽度自适应**，值短就窄、值长才宽。
   *
   * 不要写 width: 100%（那会把「参数」两个字的按钮拉成一大格空白）；
   * 也不要给文字加 flex: 1（同样会把短值推离图标）。
   */
  it('参数触发器按内容宽自适应，不被拉满整格', () => {
    const body = blockOf('.nb-field--params .tpg-trigger')
    expect(body).toMatch(/width:\s*auto/)
    expect(body).not.toMatch(/width:\s*100%/)
    expect(CSS).not.toMatch(/\.nb-field--params \.tpg-trigger \.tpg-text\s*\{[^}]*flex:\s*1 1 auto/)
  })
})

