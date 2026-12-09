/**
 * HTML 观察卡不参与工具折叠（用户口径 2026-12-09）。
 *
 * render_ui 是给人看的卡片，不是需要展开才能查看详情的普通工具。
 * 源码层钉住：单工具直接渲染；多工具组只折叠普通工具，观察卡放在折叠块外。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const list = readFileSync(path.resolve(HERE, '../ui/conversation/AgentMessageList.vue'), 'utf8')

describe('render_ui 观察卡不放进折叠块', () => {
  it('单个 render_ui 工具直接显示观察卡，不套 TraceCollapsible', () => {
    const start = list.indexOf(
      `<template v-else-if="row.type === 'tools' && row.tools.length === 1 && isRenderUi(row.tools[0])">`,
    )
    expect(start).toBeGreaterThan(-1)
    const end = list.indexOf('</template>', start)
    const branch = list.slice(start, end)
    expect(branch).toContain('<RenderUiCard')
    expect(branch).not.toContain('TraceCollapsible')
  })

  it('多工具组只折叠普通工具，观察卡在折叠容器外单独渲染', () => {
    expect(list).toContain('v-for="tool in foldableTools(row.tools)"')
    expect(list).toContain('v-for="tool in uiCardTools(row.tools)"')
    expect(list).toMatch(/function foldableTools[\s\S]*?!isRenderUi\(tool\)/)
  })
})
