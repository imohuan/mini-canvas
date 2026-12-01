# 58 · Agent 分支分页器叠在一起与编辑第一条分错支

- 状态：已完成
- 负责人：Codex
- 完成时间：2026-12-01 23:50

## 你的原话

> 我发现你的 Agent 插件在分支显示上存在位置问题：
>
> 1. UI 组件位置错误：如图所示，两个分支的分页 UI 组件都放在一块儿去了。按理说，下面的 3:3 应该放在当前对话的底部，但却被放在了上面。
> 2. 分支归属错误：当两个对话使用的是同一条消息（例如都发送了「123」）时，我编辑第一个「123」，它却被做成了第二个消息的分支，搞错了位置。

## 要解决的问题

① 同一条会话里有两个分支时，两个「< 1 / 2 >」「< 3 / 3 >」分页器挤在同一块回复下面，看起来像一个控件；
应该各自停在被编辑那一轮的回复后面。
② 会话里有两句一样的「123」时，点第一条的「编辑」重发，分支却挂在第二条「123」前面。

## 范围与位置

- 页面：Agent 对话面板，消息流里的内联分支分页器；用户消息 hover 的「编辑」按钮
- 参考代码：
  - 定位：`packages/plugins/plugin-agent/src/model/branchNav.ts` 的 `pagerAnchors`
  - 归属：`packages/plugins/plugin-agent/src/server/agent/sessionStore.ts` 的 `forkFrom`
  - 传参：`packages/plugins/plugin-agent/src/service/session/send.ts`、`src/api/agentApi.ts`、`src/server/routes/agentSessions.ts`
- 相关资源：本问题没有存档图片
- 关联问题：49、57（模拟模型，用来复现多轮分支）

## 现在 vs 期望

| | 现在 | 期望 |
| --- | --- | --- |
| 两个分页器的位置 | 都挤在第 1 轮回复下面 | 一条在第 1 轮回复下、一条在第 2 轮回复下 |
| 编辑第一条「123」 | 分叉点记成 `turn:2`（第 2 条之前） | 分叉点记成 `turn:0`（第 1 条之前） |

## 问题原因

- 状态：已确认（单元测试 + 真实数据 + 浏览器实测）
- 复现步骤：用模拟「路由」模型在一条会话里发两次「123」；编辑第 2 条产生分支；再编辑第 1 条。
- 证据：
  - 定位：`pagerAnchors` 把「分叉点在第 k 条用户消息之前」算成了 `userIdx[k] - 1`，即第 k-1 轮回复之后，整体往前错一轮。真实数据里 `turn:2`（第 2 条之前）被挂到了第 1 轮回复下，于是和第一组 `turn:0` 那组重叠。
  - 归属：`forkFrom` 只按文本从后往前找「最后一条」匹配的用户消息。两条「123」时，编辑第 1 条也会命中第 2 条，分支点变成 `turn:2`。

## 修改方案

- 改哪里：`branchNav.ts`、`sessionStore.ts`、`agentSessions.ts`、`agentApi.ts`、`send.ts`，以及三份测试。
- 怎么改：
  1. `pagerAnchors` 改成挂在**被编辑那一轮**的回复后面：`k + 1 < 用户消息数` 时取 `userIdx[k + 1] - 1`；最后一轮或末尾分叉挂列表末尾；越界仍丢弃。
  2. `forkFrom` 增加可选 `afterTs`：先筛出同文本的用户消息，再取时间最接近的那条；没有 ts 时退回旧的「最后一条匹配」，老数据照样能分支。
  3. 把 `ts` 从界面（`editingTurn.ts`）经 `forkSession`、`/fork` 路由一路传到 store。
- 为什么用「最接近」而不是严格相等：界面记的 ts 与后端落盘 ts 中间隔着一次网络往返，差几毫秒到几百毫秒；同文本的两条消息现实里至少隔几秒，取最近不会错。
- 风险 / 影响面：只影响编辑重发产生的分支与其分页器定位；切模型的末尾分叉仍走原来的路径。
- 验证方式：三组单测（定位、归属、HTTP 透传）+ 真实数据回放 + Chrome 实测。

## 验收标准

- [x] 同一会话的两个分页器分别停在第 1 轮、第 2 轮回复下面，不再重叠
- [x] 编辑第一条「123」时，分叉点记为 `turn:0`，新会话只带空历史
- [x] 编辑第二条「123」时，分叉点仍记为 `turn:2`，新会话带上第 1 轮
- [x] 老会话（回合没有 ts）不传 `afterTs` 时行为不变

## 不能动

- 不改切模型（末尾分叉）接管当前分支的规则
- 不改幽灵分支折叠与「只剩自己一个版本就不画分页器」的规则

## 假设与待确认

- 假设：「下面的 3:3 应该放在当前对话的底部」指它属于第 2 轮（最后一条用户消息）的回复，挂在该轮回复之后。
- 待确认：无。

## 执行指令

把分页器锚点改到被编辑那一轮的回复之后；fork 增加 `afterTs` 精确定位，界面把被编辑消息的 ts 一起传下去。

## 图片

本问题没有存档图片（用户提供了两张截图，见对话记录）。

## 执行记录

- 改动文件：`packages/plugins/plugin-agent/src/model/branchNav.ts`、`src/server/agent/sessionStore.ts`、`src/server/routes/agentSessions.ts`、`src/api/agentApi.ts`、`src/service/session/send.ts`；测试 `src/__tests__/branchNav.test.ts`、`branchAnchorTail.test.ts`、`apps/server/src/__tests__/agentBranch.test.ts`
- 验证命令与结果：`plugin-agent` 全量 770 项（`serverPluginShape` 并发超时，单跑通过）；`plugin-agent typecheck` 通过；`apps/server` 指定三份测试 21 项全通过；Chrome 实测（5288）两个分页器分别落位、编辑第一条记成 `turn:0`；临时后台（8873）HTTP 实测 `afterTs=1000 → turn:0`、`afterTs=3000 → turn:2`。
- 完成时间：2026-12-01 23:50
