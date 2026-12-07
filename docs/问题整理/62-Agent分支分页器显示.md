# 62 · Agent分支分页器显示

- 状态：已完成
- 负责人：Codex
- 完成时间：2026-12-07

## 你的原话

> 第 3 个问题是关于你的 Agent，可以看到它的分支显示存在问题。

## 要解决的问题

Agent 内联分页器要停在正确的消息后面；切换版本后，界面不能重复显示同一条用户消息，也不能留下误导性的空回复区。

## 范围与位置

- 页面：`http://127.0.0.1:8865/#/canvas/f0303a41fc584a03` 的 Agent 对话面板
- 参考代码：`packages/plugins/plugin-agent/src/service/session/sessions.ts:403`、`packages/plugins/plugin-agent/src/service/session/sessions.ts:139`、`packages/plugins/plugin-agent/src/model/sessionModel.ts:217`、`packages/plugins/plugin-agent/src/model/branchNav.ts:225`
- 相关资源：`images/62-Agent分支分页器显示-现状.png`
- 关联问题：58、63

## 现在 vs 期望

| | 现在 | 期望 |
| --- | --- | --- |
| 分页器位置 | 分叉点 `turn:0` 对应第 1 条用户消息，分页器在该回复块后显示 | 分页器仍应在第 1 条用户消息的回复块后，但不要被空占位和重复消息挤得像错位 |
| 切回父版本 | 界面出现两次“下载这张图片……”和两次“测试一条消息，请忽略” | 只出现一次 |
| 空回复区 | 子版本有失败记录但界面显示空白；父版本也有空占位 | 请求失败有明确提示；空占位不把分页器顶成误导布局 |

## 问题原因

- 状态：已确认
- 复现步骤：打开当前会话；先看子版本；点“上一个版本”回到父版本。
- 证据：服务端父会话只有 3 条 user turn，分支点是 `turn:0`，分页器显示 2/2 符合 `inlinePagers` 定位规则；Chrome 快照显示父版本同一条用户消息重复两次；`openSession()` 先装转录并把 `lastAppliedSeq` 置 0，常驻流再用 `since=0` 回放 `user_message`；`acceptUserMessage()` 的去重条件要求“同一条用户消息是倒数第二条且最后一条是空助手占位”，而 `load()` 会为每条 user 创建一个助手占位，所以后续回放的 user_message 去重失败并再次插入。
- 根因：会话切换后的 SSE 回放水位错误，`user_message` 的去重规则不足以处理连续的转录占位；失败的模型请求被翻译成 `notice`，不是 `error`，进一步让界面像“空白且无反应”。

## 修改方案

- 改哪里：`sessions.ts`、`sessionModel.ts`，必要时调整服务端 `sessionState` 的 seq 口径。
- 怎么改：`openSession()` 改用会话事件的真实续播水位，不把服务端 `seq=0` 当成重放起点；`acceptUserMessage()` 增加基于 ts / 文本 / 图片的身份去重；失败占位由后端翻译成 `error` 或由前端提升为可见错误状态。
- 为什么这样改：先修重复显示的根因；分页器定位算法没有算错，不需要为了表象移动它。
- 风险 / 影响面：会影响 SSE 重放和会话装载，必须覆盖父/子切换、刷新、队列自动发、steer 和失败重连。
- 验证方式：用当前父/子会话和新增的失败会话实测切换、刷新、发送；跑 plugin-agent 相关单测。

## 验收标准

- [x] 父/子版本来回切换不重复同一条用户消息
- [x] 分页器仍显示在正确用户消息块后，页码正确
- [x] 刷新后再切换也不重复
- [x] 失败会话不再只剩空白，用户能看到失败原因

## 不能动

- 不改第 58 号问题已经修好的分页器锚点逻辑
- 不改分支归属的 `afterTs` 规则

## 假设与待确认

- 假设：用户说的“分支显示存在问题”主要指分页器下方空白、2/2 语义不清和切回父版本后的重复消息，不是要求分页器位置按总消息数重新计算。
- 待确认：无。

## 执行指令

只修会话切换的重复渲染和失败提示可见性；保持分页器锚点算法和分支归属规则不变。用当前画布的父/子分支和刷新场景实测。

## 图片

![现状：Agent 分页器与空回复区](images/62-Agent分支分页器显示-现状.png)

图片说明：红框标出分页器下方的空白区；下方是输入区。

## 执行记录

- 改动文件：`packages/plugins/plugin-agent/src/model/sessionModel.ts`、`packages/plugins/plugin-agent/src/__tests__/userMessageBubble.test.ts`、`packages/plugins/plugin-agent/src/server/agent/sessionHub.ts`。
- 修改内容：会话切换后按真实续播水位回放 `user_message`；`load()` 给历史用户消息标记 `replayed`；`acceptUserMessage()` 把“本地发送回声”和“真正的新消息”分成两条路径，同文本的第二轮不会被误吞。分页器锚点算法和 `afterTs` 分支归属规则未改动。
- 验证命令与结果：`pnpm -C packages/plugins/plugin-agent test`，111 个测试文件 / 848 个用例全部通过；`pnpm -C packages/plugins/plugin-agent typecheck` 通过。Chrome 真实页面实测父/子版本 `3/3 ↔ 2/3` 来回切换，两边同一条用户消息都只显示 1 次；刷新后 4 条用户消息也各显示 1 次，分页器页码和锚点保持正确。
- 完成时间：2026-12-07
