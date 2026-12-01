/**
 * 助手消息在**一轮流结束**后不能变成空白（真机 2026-12-01 复现）。
 *
 * 现象：多工具场景跑完，助手那条消息高度变成 0；刷新页面又正常。
 * 说明数据在、只是渲染时 `assistantRows` 返回了空数组。
 * 这里用真实的事件序列把「行不能为空」钉住。
 */
import { describe, it, expect } from 'vitest'
import { ChatModel } from '../model/sessionModel'
import { groupTurnBlocks } from '../model/turnBlocks'

describe('一轮结束后助手消息仍有内容', () => {
  it('文字 + 多工具 + 文字：done 之后仍能排出文字与工具组', () => {
    const m = new ChatModel()
    m.send('跑一下')
    m.apply({ type: 'text', text: '收到，开始执行。', final: true })
    m.apply({ type: 'tool_call', id: 't1', name: 'read_file', arguments: '{}' })
    m.apply({ type: 'tool_call', id: 't2', name: 'read_file', arguments: '{}' })
    m.apply({ type: 'tool_output', id: 't1', output: 'a' })
    m.apply({ type: 'tool_output', id: 't2', output: 'b' })
    m.apply({ type: 'text', text: '工具执行完了。', final: true })
    m.apply({ type: 'done' }, { running: false })

    const turn = m.turns.find((t) => t.kind === 'assistant')!
    expect(turn.steps.length).toBeGreaterThan(0)
    const rows = groupTurnBlocks(turn.steps, turn.tools)
    expect(rows.length).toBeGreaterThan(0)
    // 至少一行文字 + 一行工具组
    expect(rows.some((r) => r.type === 'text')).toBe(true)
    expect(rows.some((r) => r.type === 'tools')).toBe(true)
  })

  it('只有工具、没有文字：done 之后仍有一行工具组', () => {
    const m = new ChatModel()
    m.send('跑一下')
    m.apply({ type: 'tool_call', id: 't1', name: 'read_file', arguments: '{}' })
    m.apply({ type: 'tool_output', id: 't1', output: 'a' })
    m.apply({ type: 'done' }, { running: false })
    const turn = m.turns.find((t) => t.kind === 'assistant')!
    expect(groupTurnBlocks(turn.steps, turn.tools).length).toBeGreaterThan(0)
  })

  it('先 done（流收尾）再来工具结果：工具行仍能排出来', () => {
    const m = new ChatModel()
    m.send('跑一下')
    m.apply({ type: 'tool_call', id: 't1', name: 'read_file', arguments: '{}' })
    m.apply({ type: 'done' }, { running: true })
    m.apply({ type: 'tool_output', id: 't1', output: 'a' })
    const turn = m.turns.find((t) => t.kind === 'assistant')!
    expect(groupTurnBlocks(turn.steps, turn.tools).length).toBeGreaterThan(0)
  })

  it('steps 有内容但排不出行时，按 text / tools 兜底，不返回空数组', async () => {
    // 真机 2026-12-01：界面上助手消息突然 0 高（刷新后恢复）。
    // 这里直接把「steps 指不到任何工具」的畸形数据喂给兜底逻辑。
    const { useAgentMessageViews } = await import('../ui/conversation/useAgentMessageViews')
    // 只取纯逻辑部分：bubbleRO / running 传最小桩，不挂 Vue 渲染上下文
    const views = useAgentMessageViews(
      { observe: () => undefined, unobserve: () => undefined } as never,
      { value: false },
    )
    const rows = views.assistantRows({
      id: 't', kind: 'assistant', text: '回答正文', thinking: '', streaming: false,
      steps: [{ type: 'tool', id: 'missing-id' }],
      tools: [{ id: 'real', name: 'read_file', arguments: '{}', output: 'a', settled: true }],
    })
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some((r) => r.type === 'text')).toBe(true)
    expect(rows.some((r) => r.type === 'tools')).toBe(true)
  })

  it('真实事件序列（含每段文字的 delta + final）：done 之后行数稳定非空', () => {
    // 复刻真机 SSE：开场白 delta×4 + final，工具调用 + 输出，收尾 delta×4 + final
    const m = new ChatModel()
    m.send('读一张图')
    for (const d of ['收到，', '开始执行', '「测试 · ', '读取图片」。']) m.apply({ type: 'text', delta: d, partial: true })
    m.apply({ type: 'text', text: '收到，开始执行「测试 · 读取图片」。', final: true })
    m.apply({ type: 'tool_call', id: 'call_1', name: 'read_file', arguments: '{}' })
    m.apply({ type: 'tool_output', id: 'call_1', output: 'image/png, 801 B' })
    for (const d of ['图片读完了：', '卡片里应显示', '缩略图，点开', '能看大图。']) m.apply({ type: 'text', delta: d, partial: true })
    m.apply({ type: 'text', text: '图片读完了：卡片里应显示缩略图，点开能看大图。', final: true })
    m.apply({ type: 'done' }, { running: false })

    const turn = m.turns.find((t) => t.kind === 'assistant')!
    const rows = groupTurnBlocks(turn.steps, turn.tools)
    // 关键：必须有文字行与工具行，而且任一帧都不能为空
    expect(rows.filter((r) => r.type === 'text').length).toBeGreaterThan(0)
    expect(rows.filter((r) => r.type === 'tools').length).toBeGreaterThan(0)
    for (const r of rows) {
      if (r.type === 'text') expect(r.text.length).toBeGreaterThan(0)
      if (r.type === 'tools') expect(r.tools.length).toBeGreaterThan(0)
    }
  })
})
