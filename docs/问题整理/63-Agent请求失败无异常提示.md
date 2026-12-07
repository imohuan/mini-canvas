# 63 · Agent请求失败无异常提示

- 状态：已完成
- 负责人：Codex
- 完成时间：2026-12-07

## 你的原话

> 第 2 个问题是，当你的 Agent 遇到请求失败的情况时，没有对应的异常处理效果。
>
> 还有，你可以尝试着发送一条信息，可以看到没有任何反应。你不需要刷新页面，先直接尝试。

## 要解决的问题

模型请求失败后，Agent 面板要立刻显示明确的失败提示；发送键恢复可用，刷新后也能看到原因。

## 范围与位置

- 页面：Agent 对话面板发送区和错误条
- 参考代码：`packages/plugins/plugin-agent/src/server/agent/translate.ts:206`、`packages/plugins/plugin-agent/src/service/session/sessions.ts:128`、`packages/plugins/plugin-agent/src/model/sessionModel.ts:376`、`packages/plugins/plugin-agent/src/server/agent/sessionHub.ts:36`
- 相关资源：`images/63-Agent请求失败无提示-现状.png`
- 关联问题：62

## 现在 vs 期望

| | 现在 | 期望 |
| --- | --- | --- |
| 后台事件 | 6 次重试结束后推 `notice: 模型请求失败：…` | 失败事件用明确失败语义或可提升为错误提示 |
| 前端模型 | notice 挂到空助手占位上，没有显示 | 空占位也能显示失败 |
| 错误条 | 只在 `ev.type === 'error'` 时更新 `state.lastError` | 失败原因进入常驻错误条 |

## 问题原因

- 状态：已确认
- 复现步骤：当前模型地址不可达时发送消息；读取当前会话的 SSE 流。
- 证据：Trace 记录 `connect ECONNREFUSED 127.0.0.1:3000` 和 6 次 `request_end.status=retryable`；当前会话 SSE 流最后有 6 条 notice、`done` 和 `run_state:false`；`translate.ts` 对 fatal 转成 `error`，对 retryable 只转成 `notice`；`sessionModel.ts` 的 notice 只挂到空助手占位，不渲染失败样式；`sessions.ts` 只把 `error` 写入 `state.lastError`；HTTP 会话返回 `running:false` 且 `lastError` 为空。
- 根因：重试耗尽仍被当作“通知”而不是“失败”；错误条和空助手占位都没有为这条 notice 提供可见出口。

## 修改方案

- 改哪里：`translate.ts`、`sessions.ts`、`sessionModel.ts`，必要时改 AgentPanel 错误条逻辑。
- 怎么改：重试耗尽时把 `request_end.status=retryable` 翻译成 `error`，或让前端识别已含“模型请求失败”的终态 notice；错误即使没有助手消息也写入 `state.lastError` 和空占位；重试中的提示改用独立样式。
- 为什么这样改：后台不是没有事件，而是失败语义在翻译和前端分流处被降级。
- 风险 / 影响面：要区分“重试中”和“最终失败”，避免每次可恢复失败都打断界面。
- 验证方式：把模型地址指向不可用端口发送；确认发送后立刻出现失败、发送键恢复、刷新后仍可见；再验证可恢复错误的重试提示。

## 验收标准

- [x] 发送后模型连接失败会显示具体原因
- [x] 发送键和运行状态恢复正常
- [x] 刷新后失败原因仍可见
- [x] 重试中的提示不会误报成最终失败

## 不能动

- 不改网络重试和 MCP 连接逻辑本身
- 不因为这次问题顺带更换模型地址配置

## 假设与待确认

- 假设：用户要的是“失败要有可见异常处理”，不要求自动改配置或自动换模型。
- 待确认：最终失败是否需要提供“重试”按钮；当前方案先保证提示可见。

## 执行指令

把重试耗尽的模型请求失败翻译成错误提示，写入错误条和会话状态；保留重试中的独立提示；用不可达地址实测发送和刷新。

## 图片

![现状：Agent 面板无失败提示](images/63-Agent请求失败无提示-现状.png)

图片说明：当前画布界面；Agent 面板没有显示模型连接失败的错误条。

## 执行记录

- 改动文件：`packages/plugins/plugin-agent/src/server/agent/runtime.ts`、`packages/plugins/plugin-agent/src/server/agent/translate.ts`、`packages/plugins/plugin-agent/src/server/agent/runtimeTypes.ts`、`packages/plugins/plugin-agent/src/model/toolFailure.ts`，新增 `runtimeLlmFailure.test.ts`、`translateFailure.test.ts`、`toolFailureMessage.test.ts`。
- 修改内容：读取 SDK run 的结束返回值，把 `llm_failure` 走统一失败翻译并标记 `retry_exhausted`；重试耗尽翻译为 `error`，同时写入常驻 SSE、助手错误占位和 `state.lastError`。`request_end` 的最终失败只翻译一次，重试中的 `retryable` 继续用独立提示，不误报最终失败。前端 `parseToolFailure` 识别“模型请求失败”文案，刷新后仍显示错误占位。
- 验证命令与结果：`pnpm -C packages/plugins/plugin-agent test`，111 个测试文件 / 848 个用例全部通过；`pnpm -C packages/plugins/plugin-agent typecheck` 通过。Chrome 真实页面用不可达模型地址复验：发送“复验失败提示 5288”后用户气泡立刻出现，重试耗尽后新增单条错误占位并含“重试已耗尽”；输入文字后发送键恢复可用，刷新后两条失败记录和 4 条用户消息都仍在且没有重复。
- 完成时间：2026-12-07
