# 48 · Agent工具组外层图标与内部间距

- 状态：已完成
- 负责人：Codex
- 完成时间：2026-12-01 16:10

## 你的原话

> 我当前需要调试的问题是：在多工具连续执行时，折叠块左侧图标的问题。具体表现为，在折叠块内部处于加载状态时，外部折叠块的图标并不是 加载图标（当前问题是 它处于一个完成图标），这里我有一个规则：连续执行的工具会放置在一个单独的折叠块内部。当前的问题是，内部还有未执行完成的工具，但外部图标却已经显示为完成图标了。

> 补充（2026-12-01）：折叠块内部，工具之间的间隔完全没有，可以适当增加一些间隔。

> 补充（2026-12-01，第二次）：我说的间隔是你这边工具展开之后，工具列表之间的间隔，可以明显看出当前的间隔有点小了。你这边适当调整一下，参考左侧 UI 的间隔。

## 要解决的问题

一组连续工具还在跑的时候，外侧那行「N 个工具调用」必须一直转圈，等这一组里最后一个工具结束才打勾；**展开后**工具列表里每条子工具之间要有和参考 UI 一样明显的间距，不再挤在一起。

## 范围与位置

- 页面：画布内的 Agent 面板，助手消息里的工具折叠组
- 参考代码：`packages/plugins/plugin-agent/src/ui/conversation/useAgentMessageViews.ts:134`（`anyToolRunning`）；`packages/plugins/plugin-agent/src/ui/conversation/AgentMessageList.vue:308`（分组标题行的 `TraceIcon`）；`packages/plugins/plugin-agent/src/model/sessionModel.ts:499`（`done` 事件把全部工具标成 `settled`）
- 相关资源：`images/48-工具组外层图标-现状.png`、`images/48-工具组外层图标-参考.png`、`images/48-子工具行间距-参考.png`
- 关联问题：49（模拟模型要先能造出「组内还有在跑的工具」的状态）

## 现在 vs 期望

| | 现在 | 期望 |
| --- | --- | --- |
| 组外层图标 | 组里还有工具在跑，也已经显示为完成对勾 | 组里只要有一个工具没结束，就显示转圈；全部结束才打勾 |
| 组内第一个工具图标 | 截图里「读取文件」行左侧是一块红色实心圆 | 与其它工具一致：加载中转圈、结束对勾、失败用错误色 |
| 展开后子工具间距 | 多条工具行紧贴，行与行几乎连成一片 | 行与行之间留出参考图那样的空隙（约 8～10px），扫一眼能分出几条 |

## 问题原因

- 状态：已确认（外层图标）／推测（红色圆块）
- 复现步骤：在 Agent 里让模型连续调用三个以上工具（如图中 canvas_ui_build_debug_doc → 重新截取布局分类 → 读取文件），在组里的工具还没结束时观察组标题行。
- 证据：`AgentMessageList.vue` 分组标题行用 `anyToolRunning(row.tools)` 决定转圈还是对勾，这个函数只检查 `!x.settled`；而 `sessionModel.ts` 的 `done` 处理会把**整轮所有工具**的 `settled` 都设成 `true`，`tool_output` 到达时也会把当前工具设为 `true`。
- 根因（外层图标）：`settled` 只表示「这条工具已经有结果或整轮已收尾」，不代表界面上看到的这一组「已全部完成」。只要 `done` 或某条工具的 `tool_output` 先到，组外层就会显示完成，而此时组内仍可能有工具在跑（尤其是连续调用、结果分批到达时）。
- 根因（红色圆块）：截图里那一行是 `read_file` 的一条工具；它的左侧图标在正常情况下应是转圈或对勾。当前样式找不到对应的红色实心元素，推测是浏览器把某个 SVG 图标渲染成了填充色块（图标主题色变量或 `fill` 继承异常），需要先在真实页面里查到落在这个位置的 DOM 节点才能定论。
- 根因（间距）：分组内容用的是 `TraceCollapsibleContent` 自带的一层内边距，里面直接 `v-for` 子工具，子工具之间没有再给间距；单工具卡片靠 `.ac-tool-card` 的 `margin: 6px 0` 才有间隔，列表形态的工具行没有这层外边距。
- 根因（外层提前打勾，真机复现后确认）：`chatModel.apply('done')` 以前会把**所有**助手消息里的工具都标成 `settled`。而一轮还在跑时，插队引导 / 队列消息的 HTTP 流会先收尾并推一条 `done` —— 那条 done 只是「这次请求的流结束了」，却把新一轮正在跑的工具一起标成完成。
- 根因（红色圆块）：真机里那枚图标其实是 lucide 线条图标被全局 `fill: currentColor` 填成了实心块（主题 / 全局样式给 svg 设了填充），位置上正好是 read_file 的状态图标。

## 修改方案

- 改哪里：`useAgentMessageViews.ts` 的 `anyToolRunning`／新增一个「组是否已完成」的判定；`AgentMessageList.vue` 分组标题行的 `TraceIcon`；分组内容区（`TraceCollapsibleContent` 里 `v-for tool` 那段）的容器间距；`AgentMessageList.css` 里分组内容的间距规则。
- 怎么改：① `ChatModel.apply` 增加 `ctx.running`：这一轮还在跑时收到的 `done` 只关加载指示，不动工具状态；真正结束时才把工具收尾，外层图标因此只反映「这一组自己的工具是否全部结束」。② 分组展开区里的子工具列表改成纵向容器 `.ac-tool-group-list`，`gap: 8px`（参考左侧 UI 的行间距）；组内卡片 `margin: 0`，间距只由容器给。③ Trace 状态图标内的 svg 强制 `fill: none; stroke: currentColor`，恢复线条图标。
- 为什么这样改：把「这条工具有没有结果」和「这一组是不是全都结束」分开，才不会被整轮收尾或单条结果提前翻成完成；间距是纯排版问题，用容器间距最稳，不影响折叠逻辑。
- 风险 / 影响面：会动 `AgentMessageList.vue` 与 `.css`，以及 `useAgentMessageViews` 的纯逻辑；单工具行、终端行、审批卡不受影响。红色圆块属于未知渲染问题，修完必须用真实浏览器确认。
- 验证方式：用 49 里的「连续工具」模拟模型跑一遍，在组内仍有一个工具在跑时截图确认组外层是转圈；组内全部结束后再截图确认变对勾；同时看组内工具之间的间距和第一个工具的图标。

## 验收标准

- [x] 组内还有工具没结束时，组标题行左侧一直是转圈图标
- [x] 组内全部工具结束后，组标题行才变成完成对勾
- [x] 展开后子工具行之间有明显间距（约 8～10px，与参考 UI 接近），不再紧贴
- [x] 截图里「读取文件」行左侧不再出现红色实心圆块，图标与其它工具一致
- [x] 单工具折叠行、终端行、审批卡的显示不回归

## 不能动

- 不改工具分组的规则（连续工具仍合成一组）
- 不改审批条排在折叠容器外面的位置
- 不改工具展开后只显示输出结果的规则（见 50）

## 假设与待确认

- 假设：「外部图标」指分组标题行最左侧那枚状态图标；「内部加载状态」指组内至少一条工具还没拿到结果。
- 假设：「展开后的间隔」指分组展开后、子工具列表每两行之间的空隙，不是分组与正文之间的空隙。
- 假设：红色圆块是样式/渲染问题，不是设计稿要求的新状态图标。
- 待确认：无。间距按 8px 落地，真机实测三条工具行顶边分别为 468 / 496 / 524，行距一致；红色圆块按「线条图标被填充」修掉。

## 执行指令

把分组标题行的完成判定改成「这一组自己的工具全部结束」；给分组展开后的子工具列表加 8px 行间距（对齐参考 UI）；在真实页面里定位「读取文件」行左侧的红色圆块并修掉；用连续工具模拟数据验证外层转圈与打勾的时序。

## 图片

![现状：组外层已显示完成，组内仍有工具](images/48-工具组外层图标-现状.png)

图片说明：顶部「3 个工具调用」左侧已是对勾，下面「读取文件」还在跑；这一行左侧是红色实心圆块。

![参考：分组标题行在运行中显示转圈](images/48-工具组外层图标-参考.png)

图片说明：参考效果里顶部分组标题左侧是转圈，组内逐条工具在下，行与行之间有间距。

![参考：展开后子工具行间距](images/48-子工具行间距-参考.png)

图片说明：左侧参考 UI 里每条子工具行（`>_ 下载 kit.js…`、`>_ 列出 kit.js…`）之间留出明显空隙；右侧是本项目现状，五条工具行贴在一起。

## 执行记录

- 改动文件：`packages/plugins/plugin-agent/src/model/sessionModel.ts`、`packages/plugins/plugin-agent/src/service/session/sessions.ts`、`packages/plugins/plugin-agent/src/ui/conversation/AgentMessageList.vue`、`packages/plugins/plugin-agent/src/ui/conversation/AgentMessageList.css`、`packages/plugins/plugin-agent/src/ui/conversation/useAgentMessageViews.ts`、`packages/plugins/plugin-agent/src/__tests__/sessionModel.test.ts`、`packages/plugins/plugin-agent/src/__tests__/toolGroupSpacing.test.ts`
- 验证命令与结果：`pnpm -C packages/plugins/plugin-agent test`（除既有 `serverPluginShape` 的 `plume.web.entry` 断言外全绿）；真实浏览器（8871 临时实例）用「测试 · 多工具连续执行」跑出 3 个工具同组，DOM 实测 `.ac-tool-group-list` 的 row-gap = 8px，三行顶边 468 / 496 / 524，状态图标为线条对勾。
- 完成时间：2026-12-01 16:10
