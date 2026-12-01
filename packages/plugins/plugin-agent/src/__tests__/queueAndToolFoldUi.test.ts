/**
 * 队列按钮 / 回到底部按钮 / 工具折叠行的 UI 契约（用户口径 2026-12-01）。
 *
 * 三件事：
 *   ① 队列行三个按钮统一圆形、同宽高（前两个不能再是方形大方块）；hover 有圆形底，不许变透明；
 *   ② 「回到底部」改成圆形；
 *   ③ 工具卡片必须**放在折叠行展开区里**（左侧箭头 + 右侧名字），不能常驻平铺成卡片。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const composer = readFileSync(path.resolve(HERE, '../ui/conversation/AgentComposer.vue'), 'utf8')
const part1 = readFileSync(path.resolve(HERE, '../ui/conversation/agent-composer/part1.css'), 'utf8')
const listVue = readFileSync(path.resolve(HERE, '../ui/conversation/AgentMessageList.vue'), 'utf8')
const listCss = readFileSync(path.resolve(HERE, '../ui/conversation/AgentMessageList.css'), 'utf8')

describe('队列行按钮', () => {
  it('三个按钮都用 ac-queue-btn（同一套圆形尺寸）', () => {
    const actions = composer.slice(composer.indexOf('ac-queue-actions'), composer.indexOf('</span>', composer.indexOf('ac-queue-actions')))
    expect((actions.match(/ac-queue-btn/g) ?? []).length).toBeGreaterThanOrEqual(3)
  })

  it('24px 方形 + 全圆角，压过组件库 icon-sm 的 size-8 / rounded-4xl', () => {
    const rule = /\.ac-queue-btn\.ac-queue-btn\s*\{([\s\S]*?)\}/.exec(part1)?.[1] ?? ''
    expect(rule).toMatch(/width:\s*24px/)
    expect(rule).toMatch(/height:\s*24px/)
    // 圆角带 !important：压缩产物会把它并进 border 简写，否则盖不住 rounded-4xl
    expect(rule).toMatch(/border-radius:\s*999px\s*!important/)
  })

  it('hover 有圆形背景（不能透明），危险项用危险底色', () => {
    const hover = /\.ac-queue-btn:hover[^{]*\{([\s\S]*?)\}/.exec(part1)?.[1] ?? ''
    expect(hover).toContain('background:')
    expect(hover).not.toMatch(/background:\s*transparent/)
    const danger = /\.ac-queue-btn\.is-danger:hover[^{]*\{([\s\S]*?)\}/.exec(part1)?.[1] ?? ''
    expect(danger).toContain('--ui-danger-veil')
  })

  it('按钮里的图标比圆更小（13px，不贴边）', () => {
    // 用户口径 2026-12-01 截图 3：图标几乎顶到圆的边缘
    const rule = /\.ac-queue-btn\.ac-queue-btn svg\s*\{([\s\S]*?)\}/.exec(part1)?.[1] ?? ''
    expect(rule).toMatch(/width:\s*13px/)
    expect(rule).toMatch(/height:\s*13px/)
  })
})

describe('回到底部按钮', () => {
  it('是圆形（border-radius 999px）且尺寸与队列按钮同一档', () => {
    const rule = /\.ac-to-bottom\s*\{([\s\S]*?)\}/.exec(listCss)?.[1] ?? ''
    expect(rule).toContain('border-radius: 999px')
    expect(rule).toMatch(/width:\s*28px/)
    expect(rule).toMatch(/height:\s*28px/)
  })
})

describe('工具折叠行（卡片必须住在展开区里）', () => {
  it('单工具：Trace 折叠行包住卡片，不再有「单工具直接平铺卡片」的分支', () => {
    expect(listVue).not.toContain("row.tools.length === 1 && hasCardView(row.tools[0])")
    expect(listVue).not.toContain("row.tools.length === 1 && isTerminal(row.tools[0])")
    const single = listVue.slice(listVue.indexOf("row.type === 'tools' && row.tools.length === 1"))
    const contentAt = single.indexOf('<TraceCollapsibleContent>')
    const cardAt = single.indexOf('<Card', contentAt)
    expect(contentAt).toBeGreaterThan(0)
    expect(cardAt).toBeGreaterThan(contentAt)
  })

  it('组内每个工具也是折叠行，卡片在展开区里', () => {
    const group = listVue.slice(listVue.indexOf("v-else-if=\"row.type === 'tools'\""))
    expect(group).toContain('class="ac-tool-group-item"')
    const contentAt = group.indexOf('<TraceCollapsibleContent>')
    const cardAt = group.indexOf('<Card', contentAt)
    expect(cardAt).toBeGreaterThan(contentAt)
  })

  it('展开区里的卡片用紧凑头（不重复折叠行已有的标题）', () => {
    expect((listVue.match(/compact-head/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })
})
