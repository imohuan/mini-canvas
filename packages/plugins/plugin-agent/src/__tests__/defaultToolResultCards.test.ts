/**
 * 默认工具的输出结果卡（用户口径 2026-12-01）。
 *
 * 三条硬口径：
 *   ① 做了卡片的工具（命令 / 搜索抓取 / 读文件）展开只显示**输出结果**；
 *   ② 完整输入输出收进卡片右上角按钮（resultOnly = true 由组件负责出按钮）；
 *   ③ 没做卡片的工具（失败的命令、认不出的 MCP 工具）维持原来的输入 + 输出。
 */
import { describe, it, expect } from 'vitest'
import { toolView } from '../model/toolViews'

describe('命令结果卡', () => {
  it('「名称  数值」输出 → 两列小表，只显示结果', () => {
    const v = toolView(
      'exec_command',
      JSON.stringify({ cmd: 'npm run build' }),
      'install    41s\ncompile    38s\nimages     3m 52s',
    )
    expect(v.family).toBe('command')
    expect(v.resultOnly).toBe(true)
    const block = v.blocks[0]
    expect(block.kind).toBe('table')
    if (block.kind === 'table') {
      expect(block.rows.map((r) => r.label)).toEqual(['install', 'compile', 'images'])
      expect(block.rows[2].value).toBe('3m 52s')
    }
  })

  it('普通日志 → 等宽文本，仍只显示结果', () => {
    const v = toolView('exec_command', JSON.stringify({ cmd: 'ls' }), 'a.ts\nb.ts\nc.ts')
    expect(v.family).toBe('command')
    expect(v.resultOnly).toBe(true)
    expect(v.blocks[0].kind).toBe('text')
  })

  it('命令失败 → 不给结果卡（错误信息留在原文里）', () => {
    const v = toolView('exec_command', JSON.stringify({ cmd: 'node x.js' }), 'Error: boom\n    at run (x.js:1:1)')
    expect(v.family).toBe('fallback')
    expect(v.raw).toContain('boom')
  })
})

describe('搜索 / 抓取结果卡', () => {
  it('输出里的链接 → 带标题的来源行', () => {
    const v = toolView(
      'web_search',
      JSON.stringify({ query: 'cache key' }),
      JSON.stringify({ results: [
        { title: 'Image component | nextjs.org', url: 'https://nextjs.org/docs/image' },
        { title: 'Build cache | vercel.com', url: 'https://vercel.com/docs/cache' },
      ] }),
    )
    expect(v.family).toBe('web')
    expect(v.resultOnly).toBe(true)
    expect(v.badge).toBe('2 个')
    const rows = v.blocks[0]
    expect(rows.kind).toBe('rows')
    if (rows.kind === 'rows') {
      expect(rows.items[0].title).toContain('nextjs.org')
      expect(rows.items[0].sub).toContain('https://nextjs.org/docs/image')
    }
  })

  it('没有链接 → 回退默认折叠行（不编来源）', () => {
    const v = toolView('web_search', '{}', 'nothing here')
    expect(v.family).toBe('fallback')
  })
})

describe('读文件结果卡', () => {
  it('文本文件 → 文件内容卡，只显示内容', () => {
    const v = toolView('read_file', JSON.stringify({ file_path: 'D:/x/src/main.ts' }), '     1\texport const a = 1')
    expect(v.family).toBe('file')
    expect(v.resultOnly).toBe(true)
    expect(v.heading).toBe('文件内容')
  })

  it('不存在的文件 → 错误走 fallback', () => {
    const v = toolView(
      'read_file',
      JSON.stringify({ file_path: 'D:/x/gone.txt' }),
      'Error: ENOENT: no such file or directory',
    )
    expect(v.family).toBe('fallback')
  })
})

describe('没做卡片的工具保持原样', () => {
  it('陌生 MCP 工具 → fallback（输入 + 输出原文）', () => {
    const v = toolView('mcp__other__do_something', '{"a":1}', 'some output')
    expect(v.family).toBe('fallback')
    expect(v.resultOnly).toBeFalsy()
    expect(v.raw).toContain('some output')
  })
})
