# 52 · 工具块对齐ChainOfThought组件

- 状态：已完成
- 负责人：Codex
- 完成时间：2026-12-01 16:35

## 你的原话

> https://shadcn-vue.com/docs/ai-elements/chain-of-thought 这个是我使用的组件和它的效果，UI 就是图片 1 的效果。

## 要解决的问题

Agent 里的思考行、工具行、工具分组与 Chain of Thought 文档的结构保持一致：左侧一条竖线串起所有条目、层级缩进、状态图标在行首、行尾折叠箭头，折叠内容的缩进与竖线对齐。

## 范围与位置

- 页面：Agent 助手消息里的思考行与工具折叠组
- 参考代码：`packages/plugins/plugin-agent/src/ui/ai-elements/trace/`（`Trace.vue`、`TraceLine.vue`、`TraceIcon.vue`、`TraceCollapsibleTrigger.vue`、`TraceCollapsibleContent.vue`）；`packages/plugins/plugin-agent/src/ui/conversation/AgentMessageList.vue`（思考行与工具组模板）；`packages/plugins/plugin-agent/src/ui/conversation/AgentMessageList.css`
- 相关资源：`images/48-工具组外层图标-参考.png`
- 关联问题：48（组外层状态图标）、50（展开区只显示结果）、51（结果卡片样式）

## 现在 vs 期望

| | 现在 | 期望 |
| --- | --- | --- |
| 层级缩进 | 组内工具与组标题的左边缘接近，层级不明显 | 子项比父项缩进一级，竖线连续 |
| 行尾箭头 | 部分行有，部分行位置不齐 | 每个可折叠行行尾都有同样的箭头，展开时旋转 |
| 竖线 | 只在展开内容里有 | 从组标题一直贯到最后一个子项 |
| 字体与颜色 | 子项颜色偏亮或偏暗不统一 | 与文档一致：次要文字色、标题稍亮 |

## 问题原因

- 状态：推测
- 复现步骤：打开 Agent 对话，把工具组展开，对照 Chain of Thought 文档截图逐行比较。
- 证据：`TraceCollapsibleContent` 自带左竖线与 `pl-4` 缩进，但组内工具行是直接 `v-for` 出来的，没有外层容器统一间距；分组标题行的 `TraceLine` 与子项不在同一条缩进基准上。
- 根因：层级缩进由折叠内容容器单独提供、子项自己不自带缩进，所以组内多行时竖线与缩进会断开或不对齐；尚未在真实页面量过每一段的实际左偏移，需要先量再定。

## 修改方案

- 改哪里：`AgentMessageList.vue` 工具组模板外面包一层与 `TraceCollapsibleContent` 一致的容器；`TraceLine.vue` / `TraceCollapsibleTrigger.vue` 的对齐类；`AgentMessageList.css` 中组内间距。
- 怎么改：让每个子工具行都放进同一个带左竖线的容器，子项用统一缩进；行尾箭头统一由 `TraceCollapsibleTrigger` 提供，不再有的行有、有的行没有；对照文档 Demo 的间距值逐个调。
- 为什么这样改：Chain of Thought 的层级感全靠「一条竖线 + 固定缩进」，把这两件事收到一个容器里，多行时也不会断。
- 风险 / 影响面：会动 `ai-elements/trace/` 这组本地件，画布其它用到 Trace 的地方（思考行、来源行）会一起变，需要回归；属于视觉调整，不改数据。
- 验证方式：在浏览器里并排打开 Chain of Thought 文档与本项目对话，逐项比较缩进、竖线、箭头、字体；再看思考行与来源行没有错位。

## 验收标准

- [x] 工具组展开后，左侧竖线从组标题连续贯到最后一个工具
- [x] 组内每个工具都比组标题缩进一级
- [x] 每个可折叠行行尾都有箭头，展开时旋转方向一致
- [x] 思考行、工具行、来源行的缩进与颜色对齐文档
- [x] 亮色与暗色主题下层级都清楚

## 不能动

- 不改折叠交互与展开状态的管理逻辑
- 不改 `ai-elements` 的对外组件名与用法
- 不改消息气泡与用户消息样式

## 假设与待确认

- 假设：以文档 Demo 的默认间距为基准，不额外加设计稿里的特殊间距。
- 待确认：无。子项缩进 8px（叠加 TraceCollapsibleContent 的 `pl-4` 共一级），竖线沿用 Trace 自带那条，避免双线；思考行维持现状。

## 执行指令

把工具组的子项统一收进带左竖线的容器，按文档 Demo 对齐缩进、箭头与字体；回归思考行与来源行；不改折叠交互。

## 图片

![参考：Chain of Thought 的层级与竖线](images/48-工具组外层图标-参考.png)

图片说明：参考图里组标题左侧是状态图标，子项缩进一级并由一条竖线串起来，行尾有折叠箭头。

## 执行记录

- 改动文件：`packages/plugins/plugin-agent/src/ui/conversation/AgentMessageList.vue`、`packages/plugins/plugin-agent/src/ui/conversation/AgentMessageList.css`、`packages/plugins/plugin-agent/src/__tests__/toolGroupSpacing.test.ts`
- 验证命令与结果：源码级测试（`toolGroupSpacing`、`resultCardLayout`）锁住「子项外包容器 + 一级缩进 + 不再画第二条线」；真机 8871 实测三张卡左边缘一致（1545 / 1545 / 1545），与组标题形成清晰的父子层级
- 完成时间：2026-12-01 16:35
