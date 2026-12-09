/**
 * 分组展开后的子工具间距（用户口径 2026-12-01）。
 *
 * 用户原话：「我说的间隔是工具展开之后，工具列表之间的间隔，可以明显看出当前的间隔有点小了，
 * 参考左侧 UI 的间隔。」
 *
 * 组件是 .vue，纯逻辑测不到样式，所以在源码层钉住两件事：
 *   ① 分组内容里的子工具列表包进同一个容器（间距统一给，不靠每项自己的 margin）；
 *   ② 那个容器有明确的纵向 gap（≥ 8px）。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const list = readFileSync(path.resolve(HERE, '../ui/conversation/AgentMessageList.vue'), 'utf8')
const css = readFileSync(path.resolve(HERE, '../ui/conversation/AgentMessageList.css'), 'utf8')

describe('分组子工具间距', () => {
  it('分组的子工具列表包进 ac-tool-group-list 容器', () => {
    expect(list).toContain('class="ac-tool-group-list"')
    // 容器必须包住整个 v-for（开始在下标之前、结束在 v-for 之后）
    const start = list.indexOf('class="ac-tool-group-list"')
    const loop = list.indexOf('v-for="tool in foldableTools(row.tools)"')
    expect(loop).toBeGreaterThan(start)
  })

  it('容器给纵向 gap ≥ 8px，子项不再各自叠加 margin', () => {
    const rule = /\.ac-tool-group-list\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
    expect(rule).toContain('flex-direction: column')
    const gap = /gap:\s*(\d+)px/.exec(rule)
    expect(gap).toBeTruthy()
    expect(Number(gap![1])).toBeGreaterThanOrEqual(8)
    // 组内卡片的 margin 归零（避免 6px + 6px 叠出不一致的间距）
    expect(css).toMatch(/\.ac-tool-group-list\s*>\s*\.ac-tool-card\s*\{[^}]*margin:\s*0/)
  })

  it('组内子工具有一级缩进（用户口径 2026-12-01：层级照 Chain of Thought）', () => {
    // 子工具外包一层 ac-tool-group-item，负责缩进；不再自己画第二条竖线
    expect(list).toContain('class="ac-tool-group-item"')
    const rule = /\.ac-tool-group-item\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
    expect(rule).toMatch(/padding-left:\s*[1-9]\d*px/)
    expect(rule).not.toContain('border-left')
  })
})
