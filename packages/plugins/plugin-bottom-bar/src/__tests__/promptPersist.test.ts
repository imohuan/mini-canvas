/**
 * promptPersist —— 底栏输入框「内容不丢」的纯逻辑契约。
 *
 * 锁用户明确报的两件事：
 * ① 输入内容在底栏重新挂载后要能恢复（切画布/再点节点/任务跑完再回来，都是重新挂载）；
 * ② 发送之后内容也要留着。
 *
 * 根因（真实浏览器实测）：promptBinding:'none' 的动作（图片生成等）从没把输入写进节点 data，
 * 于是底栏一重挂载，本地 ref 就没了，输入框从空重建 —— 内容「一下就全消失」。
 * 修法：'none' 绑定的输入落 `data.barPrompt`（与 data.barValues 同属「我正在准备的作品」），
 * 挂载时再从它恢复；'text' 绑定仍是 data.text，不重复写。
 */
import { describe, it, expect } from 'vitest'
import { aiTargetFieldOf, initialPromptText, promptPersistFields } from '../promptPersist'

describe('initialPromptText：挂载时从哪里恢复输入框内容', () => {
  it('text 绑定节点（有 data.text）→ 用 data.text', () => {
    expect(initialPromptText({ text: '文本节点的正文' })).toBe('文本节点的正文')
  })

  it("none 绑定节点（没有 data.text，只有 data.barPrompt）→ 用 barPrompt —— 这是用户报的'内容消失'场景", () => {
    expect(initialPromptText({ barPrompt: '我上次写的提示词' })).toBe('我上次写的提示词')
  })

  it('data.text 是空串（text 节点还没写内容）→ 优先它，不串到 barPrompt', () => {
    expect(initialPromptText({ text: '', barPrompt: '旧的东西' })).toBe('')
  })

  it('两个字段都没有 / data 缺失 / 字段不是字符串 → 空串（不抛错）', () => {
    expect(initialPromptText({})).toBe('')
    expect(initialPromptText(undefined)).toBe('')
    expect(initialPromptText(null)).toBe('')
    expect(initialPromptText({ barPrompt: 123 })).toBe('')
  })
})

describe('initialPromptText：对话模式（文本节点 agent:chat，用户 2026-11-10）', () => {
  it('优先 barPrompt，绝不读 data.text（那是模型答案，会顶掉你的问题）', () => {
    expect(initialPromptText({ text: '模型的答案', barPrompt: '我提的问题' }, { preferBarPrompt: true })).toBe('我提的问题')
  })

  it('只有 data.text 时也不拿它当输入（答案不是你的输入）', () => {
    expect(initialPromptText({ text: '模型的答案' }, { preferBarPrompt: true })).toBe('')
  })

  it('数据都是空 / 缺失 → 空串', () => {
    expect(initialPromptText({}, { preferBarPrompt: true })).toBe('')
    expect(initialPromptText(undefined, { preferBarPrompt: true })).toBe('')
  })
})

describe('promptPersistFields：输入要写回哪些 data 字段', () => {
  it("none 绑定 → 写 data.barPrompt（与 barValues 同一次 updateNode 落盘）", () => {
    expect(promptPersistFields('none', '画一只猫')).toEqual({ barPrompt: '画一只猫' })
  })

  it('none 绑定 + 内容清空 → barPrompt 置 undefined（把脏字段清掉，不留空串）', () => {
    expect(promptPersistFields('none', '')).toEqual({ barPrompt: undefined })
  })

  it("text 绑定 → 不在这里写（由 onPromptUpdate 即时写 data.text，避免每键入返库两份）", () => {
    expect(promptPersistFields('text', '正文')).toEqual({})
  })
})

describe('aiTargetFieldOf：AI 结果写进节点的哪个字段（用户 2026-11-16 / 2026-12-18）', () => {
  /**
   * 用户 2026-11-16 的真实 bug：点 AI 按钮后输入框里出现结果，但重新点开节点又变回改写前的内容。
   * canvas.json 里 `barPrompt` 已经是 AI 的新结果，`barPromptDoc` 却还是旧快照；
   * 底栏重挂载时编辑器优先按快照恢复，旧内容把新结果盖回去。
   *
   * 现在这一点由**后台**保证：动作声明 `unset: ['barPromptDoc']`，写正文时同一批删掉快照
   *（见 apps/server 的 agentRewriteTask.test.ts）。这里钉前端的字段判定 —— 下单时要带对。
   */
  it('图片节点（none 绑定）：写 barPrompt', () => {
    expect(aiTargetFieldOf('none')).toBe('barPrompt')
  })

  it('文本节点（text 绑定，非对话）：写 text', () => {
    expect(aiTargetFieldOf('text')).toBe('text')
  })

  /**
   * 对话模式（文本节点 agent:chat）与普通文本节点写法不同：
   * 输入框里的内容是「你的问题」，存在 barPrompt；`data.text` 是模型答案。
   * AI 按钮在这里是改写提问，写错字段就会把答案冲掉（用户 2026-11-10 报过同一处）。
   */
  it('对话模式：只写 barPrompt，绝不碰 data.text（那是模型答案）', () => {
    expect(aiTargetFieldOf('text', { conversation: true })).toBe('barPrompt')
  })
})
