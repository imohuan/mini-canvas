/**
 * 结果卡的排版契约（用户口径 2026-12-01）。
 *
 * 组件是 .vue，纯逻辑测不到样式，所以在源码层钉住：
 *   ① 两列小表用等宽字体、左名称右数值；
 *   ② 纯文本结果保留换行；
 *   ③ 结果卡的完整输入输出按钮在标题行**最右侧**（tvc-title 之后）；
 *   ④ 整张卡**只有一层滚动**（.tvc-scroll），表 / 文本 / 详情 / pre 都不再自己滚。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const body = readFileSync(path.resolve(HERE, '../ui/render/ToolViewBody.vue'), 'utf8')

describe('结果卡排版', () => {
  it('两列小表：grid 两列 + 等宽字体（自身不滚，交给外层）', () => {
    expect(body).toContain('tvc-table')
    const row = /\.tvc-table-row\s*\{([\s\S]*?)\}/.exec(body)?.[1] ?? ''
    expect(row).toContain('grid-template-columns')
    expect(row).toContain('ui-monospace')
    const table = /\.tvc-table\s*\{([\s\S]*?)\}/.exec(body)?.[1] ?? ''
    expect(table).not.toContain('overflow: auto')
  })

  it('纯文本结果：保留换行（自身不滚，交给外层）', () => {
    const text = /\.tvc-text\s*\{([\s\S]*?)\}/.exec(body)?.[1] ?? ''
    expect(text).toContain('white-space: pre-wrap')
    expect(text).not.toContain('overflow: auto')
  })

  it('整张卡只有一层滚动（用户口径 2026-12-01：同卡多层滚动条）', () => {
    const scroll = /\.tvc-scroll\s*\{([\s\S]*?)\}/.exec(body)?.[1] ?? ''
    expect(scroll).toContain('overflow-y: auto')
    expect(scroll).toContain('max-height')
    // 详情与原文块都不许再自己滚
    const details = /\.tvc-details\s*\{([\s\S]*?)\}/.exec(body)?.[1] ?? ''
    expect(details).not.toContain('overflow-y: auto')
    const pre = /\.tvc-pre, \.tvb-pre\s*\{([\s\S]*?)\}/.exec(body)?.[1] ?? ''
    expect(pre).not.toContain('overflow: auto')
    // fallback 也是一层：输入输出两段共用 .tvb-scroll
    const tvb = /\.tvb-scroll\s*\{([\s\S]*?)\}/.exec(body)?.[1] ?? ''
    expect(tvb).toContain('overflow: auto')
    // 表格 / 文本块也不能自己滚，否则又会长出第二条
    expect(/\.tvc-table\s*\{([\s\S]*?)\}/.exec(body)?.[1] ?? '').not.toContain('overflow')
    expect(/\.tvc-text\s*\{([\s\S]*?)\}/.exec(body)?.[1] ?? '').not.toContain('overflow')
    // 结构上：详情必须住在 .tvc-scroll 里（同一层滚）
    const tpl = body.slice(body.indexOf('<template>'), body.indexOf('</style>'))
    const scrollOpen = tpl.indexOf('class="tvc-scroll"')
    const detailsAt = tpl.indexOf('class="tvc-details"')
    expect(scrollOpen).toBeGreaterThan(0)
    expect(detailsAt).toBeGreaterThan(scrollOpen)
  })

  it('完整输入输出按钮在标题行最右侧（tvc-title 之后、tvc-badge 之后）', () => {
    const tpl = body.slice(body.indexOf('<template>'), body.indexOf('</style>'))
    const titleAt = tpl.indexOf('tvc-title')
    const badgeAt = tpl.indexOf('tvc-badge')
    const btnAt = tpl.indexOf('tvc-head-toggle')
    expect(titleAt).toBeGreaterThanOrEqual(0)
    expect(btnAt).toBeGreaterThan(titleAt)
    if (badgeAt >= 0) expect(btnAt).toBeGreaterThan(badgeAt)
    expect(tpl).toContain('查看完整输入输出')
  })
})
