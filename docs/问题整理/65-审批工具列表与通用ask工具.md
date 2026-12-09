# 65 · 审批工具列表与通用ask工具

- 状态：已完成
- 负责人：未领取
- 完成时间：2026-12-09

## 你的原话

优化 Agent 插件里的 AUI 时，在这个页面中，我需要你针对某一个工具执行处理：

我会提供一些默认的 MCP，其中有一个 MCP 是执行我的 provider。我希望在执行这个 provider 时能够拦截一下，生成一个 UI，以便我手动确认你这边提供的一些参数。如图片中，这是你的审核模式，我感觉还有点差，我想在这两者之间再添加一个，就是默认的这些指令放行，把这个单独 provider 执行的时候做一个单独的这样的一个处理，就是很多时候，因为我这个 provider 它执行的话都会消耗一些费用，所以说为了保险起见。需要确认一下，但是如果是完全如图片所示，这是你的审核模式，我感觉还有点差。我想在这两者之间再添加一种模式，即默认放行这些指令，但在单独执行 provider 时做单独处理。

因为很多时候执行 provider 会消耗一些费用，所以为了保险起见，需要确认一下。但是如果是完全审核、完全自主授权阶段的话，就不用管，直接执行就行了。

要做出一个审核的 UI，我点击确认，我可以在输入框里面进行搜索，进行输入。这个 UI 的话，其实和你的下拉菜单里面，就是我的底部状态栏插件里面的那个参数下拉一样的效果，这是完全一样，其实这两者的话，另一种程度上是相生相辅的。这个底部状态栏可以做成一个内置的这种插件。所以说这个地方的话，你可以把参数的可视化渲染的逻辑做成一个组件，提供给上下文，你的这个 Agent 里面就可以使用。但是我感觉这样子就可能出现循环引用的这种情况，其实你可以把相关的组件统一放在 Agent 里面因为你的这个模型下拉。组件好像就是你的底部状态栏引用的 Agent 里面的这个组件，它是通过上下文引用的。所以说要么就统一做在一个地方。嗯，第二个就是因为你的这些模型的话，就视频生成啊，这些这些 provider，希望你这边有一需要做出一个审核 UI，点击确认后，可以在输入框内进行搜索和输入。这个 UI 的效果，其实和底部状态栏插件里的参数下拉菜单完全一样，某种程度上两者是相生相辅的，底部状态栏可以做成一个内置插件。

因此，你可以把参数可视化渲染的逻辑做成一个组件提供给上下文，这样 Agent 里面就可以使用。

但我感觉这样可能会出现循环引用的情况，因为模型下拉组件好像就是底部状态栏通过上下文引用的 Agent 里的组件。所以，最好把相关的组件统一放在 Agent 里面，要么就统一做在一个地方。第二点，关于视频生成等 provider 的模型，我有一个建议：希望可以支持默认参数配置，为视频生成时的“完全自动授权”功能做个背书。比如，哪些场景喜欢用什么模型都可以预先写在这里，就不需要每次都跟 AI 说一遍，这样很麻烦。

因为有些时候 UI 操作起来比对话方便很多，所以我可能需要在这个地方（审核模式的前面）添加一个新的下拉菜单按钮。下拉展开后，会显示 provider 支持的所有模型，并按效果进行分类。

这个组件的形式可以和现有的模型下拉菜单一样，包含卡片和分栏（默认设置为分栏形式），选中后可以进入编辑界面。

不过，这个功能加不加，我感觉还有待商榷。其实很多时候，每个时间段的想法都不一样。你可以把这个 provider 的模型做成另外一个样子，比如它有视频、音频和图片几种类型：

首先，你会对它们进行选中。
然后，需要对它们进行一些默认参数的调整。
调整之后，在全自动授权的时候，它就可以参考你的历史操作。

参考你以往的记忆，就相当于是给 AI 一个记忆。下次使用时，如果你没有默认提供，它就会使用里面的相关配置。在默认情况下，里面的全部类型都会被改为自动。

初期版，这是我初期对这个功能的一个要求，还不太明确。

你首先调查并分析我的这个问题，给我一个方案，我们再做下一步的处理。
先不开发任何代码。

> 补充（2026-12-09）：其实我更想把这一类的工具单独抽象出来。
>
> 目前你已经提供了一个默认的审核规则，叫做“需要审批的工具”，但当前只有一个“启动”和“关闭”的选项。如果直接在这里修改，会变得很乱。
>
> 我希望你能把它做成审批规则的形式，添加一个列表来进行维护：
> 1. 默认配置：把“生成权需要确认”的工具写死在列表里。
> 2. 自定义扩展：允许自己添加一些新的工具到列表里，只要是在这个列表里的工具，都进行拦截。
> 3. 拦截展示：拦截卡片依然保持现状，把相关参数渲染出来。但是，你提供的这些 MCP 可能不规范，所以你这边的 UI 可能需要让 Agent 来进行维护，让它根据我底栏的工具渲染组件，动态返回所需的参数。这样以后我也可以使用这个工具来提供其他的交互效果，比如需要确认的操作都可以使用它来执行。
>
> 我突然想到一个非常好的办法：你这边单独做一个叫做“ask”的工具用于询问。这个询问就使用我底栏的参数渲染组件来进行渲染，把它渲染到 UI 里面，这样就相当于实现了一种 A2UI 的效果。这样以后，我使用到任何需要询问的话，并且可以提供选项卡，就会非常方便。他这边只检测你提供的需要审核的列表，能理解吗？

## 要解决的问题

把“哪些工具要先问用户”从二选一开关，改成一份可维护的列表：

- 默认把“生成要花钱”的工具和“通用询问”的工具写进列表；
- 允许用户自己加工具名或通配模式；
- 只要命中列表，就在工具执行前拦截，弹出参数 UI；
- 不在列表里的工具直接放行。

同时提供一个通用的 `ask` MCP 工具：模型想问你任何问题（带选项、带输入框、带开关）时都调用它，UI 用底栏同一套参数组件渲染。这样以后所有“需要用户确认 / 选择”的交互都能复用同一张卡，形成 A2UI。

关键区别：`ask` 是模型**主动**发起的询问，所以即使总开关是“完全自动授权”，`ask` 也必须弹卡；否则模型问了，用户根本看不到。

A2UI 只保留两种渲染方式：**组件模式**（复用现有 Vue 参数组件）和**整块 HTML**（适合颜色页、画廊、分栏卡片）。不再给单个字段做 HTML。

另外增加一个不阻塞的 `render_ui` 工具：它只把 HTML 渲染成观察卡，不要求用户确认，也不影响 Agent 继续执行。

## 范围与位置

- 页面：Agent 输入区的审批入口、Agent 设置里的审批规则列表、Agent 消息流里的拦截卡、底栏参数下拉（只复用，不重写）。
- 参考代码：见下方清单。
  - `packages/plugins/plugin-agent/src/server/agent/approval.ts:12`（`ApprovalRule`）
  - `packages/plugins/plugin-agent/src/server/agent/approval.ts:23`（`ApprovalPolicy` 只有 `enabled + rules`）
  - `packages/plugins/plugin-agent/src/server/agent/approval.ts:69`（`decideTool`）
  - `packages/plugins/plugin-agent/src/server/agent/runtime.ts:449`（`resolveApproval`）
  - `packages/plugins/plugin-agent/src/server/agent/runtime.ts:564`（`approve` 回调）
  - `packages/plugins/plugin-agent/src/server/agent/runtimeTypes.ts:51`（`PendingApproval`）
  - `packages/plugins/plugin-agent/src/server/routes/agentSessions.ts:823`（审批决定路由）
  - `packages/plugins/plugin-agent/src/ui/conversation/useAgentNotify.ts:30`（现有两条 `AUTH_MODES`）
  - `packages/plugins/plugin-agent/src/ui/conversation/AgentComposer.vue:385`（审核模式下拉）
  - `packages/plugins/plugin-agent/src/ui/conversation/AgentConfirmation.vue:1`（现有通用审批卡）
  - `packages/plugins/plugin-agent/src/ui/conversation/AgentMessageList.vue:188`（审批卡落点）
  - `packages/plugins/plugin-agent/src/ui/settings/RulesPage.vue:1`（现有规则列表）
  - `apps/server/src/mcp/server.ts:912`（`generation_actions`）
  - `apps/server/src/mcp/server.ts:1020`（`generation_create`）
  - `apps/server/src/providers/types.ts:140`（`ActionDef.fields`）
  - `apps/server/src/routes/actions.ts:1`（`GET /api/actions`）
  - `packages/plugins/plugin-theme-components/src/index.ts:175`（`toolParamGroup` 注册）
  - `packages/plugins/plugin-theme-components/src/components/ui/ToolParamGroup.vue:18`（参数组件，可直接打进浏览器 runtime）
  - `packages/plugins/plugin-bottom-bar/src/node-bottom-bar/BottomBarActions.vue:382`（底栏用 `toolParamGroup`）
  - `packages/plugins/plugin-bottom-bar/src/node-bottom-bar/HtmlPanelFrame.vue:1`（现有 HTML 面板，抽成 `HtmlSurface`）
  - `packages/plugins/plugin-agent/src/plugin/agentPlugin.ts:59`（`agentModelPicker` / `agentChoicePicker` 注册）
  - `packages/plugins/plugin-agent/src/ui/conversation/McpToolCard.vue:1`（工具卡片，`render_ui` 的落点）
  - `packages/plugins/plugin-agent/src/model/toolViews.ts:1`（工具视图分派）
- 相关资源：用户提供的“审核模式”截图（只用于对话，未落盘）。
- 关联问题：26（审批规则）、30（授权条位置）、59（底栏参数下拉）、20（底栏复用 Agent 模型面板）。

## 现在 vs 期望

| | 现在 | 期望 |
| --- | --- | --- |
| 审批规则 | 只有一个总开关，规则列表藏在设置页 | 一份可维护的列表：内置规则 + 自定义规则，开关、增删、恢复默认都在列表里 |
| 拦截范围 | 开 = 按规则问；关 = 全放行 | 只拦列表里的工具；不在列表里的直接放行；列表里加 `*` 才等于“全部拦截” |
| 拦截卡 | 通用模板：标题、命令、说明、允许 / 拒绝 | A2UI 卡片：按工具动态渲染参数，能搜索、能输入、能改值、能看价格 |
| 通用询问 | 没有 | 新增 `ask` MCP 工具，模型可随时发起带选项的询问 |
| 完全自动授权 | 所有工具都放行 | 普通工具放行，但 `ask` 仍然必须弹卡 |
| 自定义 MCP | 没有参数 UI | 优先用设置页保存的 A2UI；没有就用 MCP `inputSchema` 自动生成；复杂结构退回 JSON 编辑器 |
| A2UI 生成时机 | 没有 A2UI；审批卡临时拼 | 需要 A2UI 的工具在设置页**先生成、预览、验证、保存**，运行时只读已保存的版本，不再在线生成 |
| HTML 渲染 | 底栏 `panelHtml` 能把整个参数区换成 HTML | 只做“整块 HTML”；不做单字段 HTML，单个控件继续用组件模式 |
| 组件复用 | 底栏的 Vue 参数组件只能在宿主里用 | 把 `ToolParamGroup` 等打成浏览器 runtime，用 `defineCustomElement` 注册成自定义元素，HTML 里直接写标签 |
| 只渲染工具 | 没有 | 新增 `render_ui`：普通工具调用，返回 HTML，UI 渲染成观察卡，不阻塞、不确认 |
| 参数错误 | 没有前置拦截 | SDK 不会自动修正字段；A2UI 确认卡在工具执行前让用户改对 |
| 默认参数 | 只有节点自己的 `data.barValues` | 图片 / 视频 / 音频 / 文本可记住默认模型和参数（后续阶段） |
| 策略保存 | `runtime.setPolicy` 只写内存，重启重置 | 规则列表落盘，重启后仍然生效 |

## 问题原因

- 状态：已确认（代码核对）
- 复现步骤：见下。
  1. 打开 Agent 输入区的审核模式下拉，只有一个“接受审核 / 完全自动授权”的二选一。
  2. 到设置里的“审批规则”，能看到规则行，但主入口只有一个总开关。
  3. 让 Agent 调一次 `generation_create`，命中的是通用审批卡，没有参数编辑器。
- 证据（日志 / 截图 / 调用路径）：见下。
  - `ApprovalPolicy` 只有 `{ enabled, rules }`；`ApprovalRule` 只有 `{ id, pattern, ask, label }`，没有“永远询问”和“UI schema”（`approval.ts:12-28`）。
  - `RulesPage.vue` 能增删规则，但输入区主入口仍然是 `AUTH_MODES` 两条，`authMode` 由 `policy.enabled` 直接算出（`useAgentNotify.ts:30-42`）。
  - `PendingApproval` 只有工具名和原始 `arguments` 字符串，没有 `kind`，界面无法区分“命令 / 生成 / 通用询问”（`runtimeTypes.ts:51-68`）。
  - `AgentConfirmation.vue` 只画标题、命令块、说明和两个按钮，没有把 provider 的 `fields` 接进来。
  - `generation_create` 已经有 `actionId / nodeId / prompt / values / canvasId / referenceNodeIds`，`fields` 也已经在 `ActionDef` 里声明（`mcp/server.ts:1020`、`types.ts:140`）。
  - 底栏已经有 `toolParamGroup`，Agent 也有 `ChoicePicker`，两者都通过 UI 注册场按名取，不存在循环 import（`plugin-theme-components/src/index.ts:175`、`agentPlugin.ts:59`）。
  - 没有 `ask` 这个 MCP 工具；也没有“工具名 → UI schema”的解析器。
  - SDK 已经在 `tool_list_ready` 事件里下发 `ToolDefinition[]`（含 `parameters`，也就是 MCP 的 `inputSchema`），但 `runtime.run()` 目前没有缓存它；所以审批卡只能拿到 `arguments`，拿不到工具自己的参数规格。
  - SDK **不会自动修正工具参数**：JSON 解析失败时只返回“arguments are not valid JSON，请重新发一次”的工具错误（`penguin-core/dist/index.js:7523`），模型要自己读错误再重试；系统提示词也写的是“失败后读错误、调整、重试”（`dist/index.js:523`）。schema 不匹配时由 MCP 的 zod 校验返回错误，同样没有自动补字段。
  - 底栏的 HTML 能力是“**整个参数区**”级别：`BarAction.panelHtml`（`packages/engine/canvas-data/src/canvas/barContract.ts:62`）交给 `HtmlPanelFrame.vue`，在 `sandbox="allow-scripts"` 的 iframe 里跑，通过 `window.api` 回写 values。单个参数只有 `component`（Vue 组件）和 `kind`（内置预设），没有 `html` 字符串。
  - `runtime.setPolicy` 只改内存，服务重启就回到默认。
- SDK 的“自动重试”只针对模型流 / 网络（`malformed` / `timeout`），**不针对工具参数**。参数错了就是一条 tool error，模型自己决定要不要重试；所以字段正确性不能交给 SDK，必须靠设置页编译好的 A2UI + 执行前确认。
- 根因：见下。
  1. 审批模型是“总开关 + 规则清单”，但 UI 把总开关当成唯一入口，列表没有成为主概念。
  2. 审批卡是通用模板，没有把工具参数接进来。
  3. 没有“带修改后参数放行”的通道。
  4. 没有通用的 `ask` 工具和 A2UI 渲染协议。
  5. 不能把 `ask` 当成唯一的 schema 来源：`ask` 只是行为约束，模型可以跳过；审批卡必须能从工具自己的 MCP `inputSchema` 独立拿到参数。
- 把握程度：见下。
  - 上面五条是代码事实，把握高。
  - “在审批回调里改 `toolCall.payload.arguments`，SDK 执行时会用改后的值”是**高把握推测**：`penguin-core` 在 `approve` 返回后才解析 `payload.arguments`（`dist/index.js:7920` 与 `dist/index.js:9515`），但这是 SDK 内部实现，必须用测试锁死。

## 修改方案

### 1. 规则模型：列表成为唯一事实

```ts
export interface ApprovalRule {
  id: string
  pattern: string
  ask: boolean
  label?: string
  /** 永远询问：忽略总开关。ask 工具用这个。 */
  alwaysAsk?: boolean
  /** 内置规则：不可删除；除 ask 外可开关。 */
  builtin?: boolean
  /** 来源：manual = 用户在规则页加的；a2ui = 从 A2UI 工具标签自动补的。 */
  source?: 'manual' | 'a2ui'
}

export interface ApprovalPolicy {
  /** 总开关：关 = 不拦普通列表；alwaysAsk 仍然生效。 */
  enabled: boolean
  rules: ApprovalRule[]
}
```

- 默认列表（写在 `DEFAULT_POLICY`）：见下。
  - `ask`：`alwaysAsk: true`、`builtin: true`，永远弹卡，**不可关闭**。
  - `generation_create`：`builtin: true`，生成前确认。
  - `exec_command`、`input_command`、`write_file`、`edit_file`：保留现在的默认规则。
- 内置项不能被删除：`normalizePolicy` 发现 `ask / generation_create` 缺失时要补回来；`generation_create` 被用户关成 `ask: false` 的，保持关闭，不要强行改回 `true`；`ask` 永远保持 `alwaysAsk`。
- `source: 'a2ui'` 的规则由 A2UI 工具标签维护：规则页只读展示“由 A2UI 工具管理”，不要在两处同时编辑同一条。
- `decideTool` 的顺序：见下。
  1. 命中 `alwaysAsk` → `ask`。
  2. 总开关关闭 → `allow`。
  3. 按 `rules` 顺序匹配：命中 `ask=true` → `ask`，`ask=false` → `allow`。
  4. 一条都没命中 → `allow`。
- `decideTool` 除了返回决定，还要把**命中的那条规则**带出来（例如返回 `{ decision, rule? }`）；运行时要靠它把 `label / alwaysAsk` 放进审批事件。A2UI 的 `spec` 不在规则里，按工具名单独查 `config/agent-a2ui`。没有命中规则时 `rule` 为空。
- 规则顺序就是优先级：列表从上到下匹配，第一条命中的说了算。`*` 建议放最后，前面可以放 `ask: false` 的例外工具。
- “全部拦截”不需要单独模式：加一条 `pattern: '*'`、`ask: true` 的规则即可。
- 旧数据迁移：没有 `alwaysAsk / builtin / ui` 的规则按普通规则处理；`DEFAULT_POLICY` 补齐内置项。
- 策略落盘：用 Agent 的 `AgentHostPorts.kv` 存到 `config/agent-policy`，启动读一次，`setPolicy` 写回；写回要排队，避免连点开关时并发覆盖。

### 2. UI：不用再加“第三档模式”

- 输入区的审核入口从“二选一模式”改成“审批规则”摘要：见下。
  - 总开关：开 / 关。
  - 一行摘要：`拦截 3 个工具` + 当前列表里的名字（最多显示 2～3 个，其余折叠）。
  - “管理列表”按钮 → 设置里的规则页。
- 如果还想保留一键切换，就做成三个**预设**，底层仍然是一份列表：见下。
  - 全部放行：`enabled = false`。
  - 只拦列表：`enabled = true`，保留默认列表。
  - 全部拦截：`enabled = true`，加一条 `*` 规则。
- `RulesPage.vue` 分两组：见下。
  - 内置规则：`ask`、`generation_create`、命令 / 写文件；`generation_create` 和命令类可开关，`ask` 只显示“永远询问”锁标记、不能关；都不可删除，可恢复默认。
  - 自定义规则：工具名或通配模式 + 说明；可增删改。
- 规则页只负责“拦不拦”，不编辑 UI；需要 A2UI 的工具去“A2UI 工具”标签里生成和验证。
- 每行显示：图标、名字、pattern、`永远询问` 标记、开关、编辑、删除。
- 顶部显示总开关和“恢复默认”；`ask` 必须标成“内置，必须保留”，避免用户把它删了导致询问没有 UI。

### 3. 新增 `ask` MCP 工具

- 位置：`apps/server/src/mcp/server.ts`，与 `generation_*` 同一组。
- 工具名：`ask`（模型看到的是 `mcp__canvas__ask`）。
- 入参：见下。

  ```ts
  {
    title: string
    description?: string
    fields: ToolParamDef[]
    values?: Record<string, unknown>
    /** 整块 HTML（v1.1 再开；v1 先用 component 模式） */
    html?: string
    submitLabel?: string
    cancelLabel?: string
    layout?: 'form' | 'cards'
  }
  ```

- `fields` 直接使用 `ToolParamDef` 的形状：`key / label / description / type / options / default / min / max / step / unit / columns / placeholder`。
- `fields` 为空时，卡片退化成一个多行文本框，返回 `{ ok: true, values: { text: '...' } }`；纯文字询问也走同一个工具。
- 返回：见下。
  - 确认：`{ ok: true, values: {...} }`
  - 取消：`{ ok: true, cancelled: true }`（用 `cancelled` 区分，不把它标成工具失败）
- `ask` 的 zod schema 要允许 `cancelled?: boolean`，因为取消是卡片写回参数后放行，不是拒绝工具。
- `ask` 的 zod schema 对 `fields` 要宽松：只校验“是数组（可以为空）、每项是对象”，具体 `type` 不认识的交给 UI 兜底成文本框；不要因为模型写错一个控件类型就让整条调用失败。
- `ask` 的 `fields` 是模型在线生成的，所以运行时必须再校验一次：`key` 缺失 / 重复、`type` 不认识、`options` 不是数组，都回落成文本或 JSON，不要让整张卡失败。
- SDK 不会自动修正参数；`ask` 的卡片和审批卡就是最后一道人工确认。模型写错字段时，用户能改；用户不改就执行，风险由用户确认承担。
- 它默认在审批列表里，`alwaysAsk: true`，所以一定被拦截。
- 取消时不要走“拒绝工具”，而是把 `cancelled: true` 写进参数再放行，让 `ask` 工具返回结构化的取消结果；模型能明确知道“用户点了取消”，而不是“工具被拒绝”。
- 工具描述要写清楚：**需要用户确认参数、选择选项、填写信息时，先调用 `ask`，不要在聊天里问完就继续执行。**
- 不需要额外的会话路由：审批回调本来就在正确的会话里；卡片把值写回 `ask` 的参数，`ask` 工具只负责把值返回给模型。

示例：

```json
{
  "title": "确认视频参数",
  "description": "这次会消耗约 ¥0.65",
  "fields": [
    { "key": "actionId", "label": "模型", "type": "select", "options": [{ "label": "Seedance 2.0", "value": "seedance:2.0" }] },
    { "key": "ratio", "label": "比例", "type": "grid", "options": [{ "label": "16:9", "value": "16:9" }, { "label": "9:16", "value": "9:16" }] },
    { "key": "duration", "label": "时长", "type": "number", "min": 3, "max": 10, "step": 1, "unit": "秒" }
  ],
  "values": { "actionId": "seedance:2.0", "ratio": "16:9", "duration": 5 },
  "submitLabel": "确认生成"
}
```

### 3.5 设置页新增“A2UI 工具”标签：先编译，后使用

这是这版最重要的变化：**需要 A2UI 的工具，界面在设置页先生成好；运行时只读已保存的版本，不再临时让模型生成。**

新增一个设置标签（建议名字：`A2UI 工具`，放在“审批规则”旁边），只列需要富 UI 的工具。添加流程必须是“草稿 → 预览 → 验证 → 保存”：

这个标签顶部放一个 **UI 生成模型** 选择器（`provider / modelId`）：默认跟随 Agent 当前模型，也可以单独选一个更会写 HTML 的模型。生成整块 HTML 时就用它，不用每次问。模型选择存在 `config/agent-a2ui` 的 `generatorModel` 里。

1. 从当前 MCP 工具清单里选一个工具，显示名字、说明和 `inputSchema`。
   - 工具清单直接复用现有 MCP 探测接口（`AgentMcpProbe`，`packages/plugins/plugin-agent/src/server/agent/configTypes.ts:82`）：`tools[]` 已经带 `name / fullName / description / parameters`，不需要新写一套扫描。
2. 选择生成方式：
   - `component`：把 `inputSchema` 的简单字段自动转成 `ToolParamDef[]`（确定性的，不经过模型），用现有 Vue 组件渲染；
   - `html`：让模型根据 `inputSchema` 和 A2UI 协议生成一段 HTML（也可以手写 / 粘贴）；
   - 两种都允许，保存时二选一：`component` 或整块 `html`。
3. 在真实渲染器里预览：
   - `fields` 用 `toolParamGroup`；
   - `html` 用 `HtmlSurface`（和底栏同一个 sandbox iframe）。
4. 验证通过才算“生成成功”：
   - `fields`：每个字段有 `key`，`type` 认识或能回落到文本，`options` 是合法数组；
   - `html`：iframe 能加载、没有脚本错误、桥接脚本存在、面板主动调用 `api.ready()`、高度能上报；然后在预览里手动点一次控件，确认 `set-values` / `set-value` 真的能回写。
5. 点“保存”才写入配置；验证失败时只显示原因，**不保存半成品**，工具也不算正式加入。

内置工具不走“新增”流程：

- `generation_create` 显示成“内置动态 A2UI”：字段来自 `/api/actions`，不需要手写，也不能删；
- `ask` 显示成“在线生成”：由模型在运行时给 `fields`，不在这个标签里编译；
- 其它工具才需要走上面的“生成 → 预览 → 验证 → 保存”。

建议的数据结构：

```ts
type A2UISpec =
  | { kind: 'component'; fields: ToolParamDef[] }
  | { kind: 'html'; html: string }

interface A2UIConfig {
  /** 设置页里选的 UI 生成模型；空 = 跟随 Agent 当前模型 */
  generatorModel?: { provider: string; modelId: string }
  tools: A2UIToolRule[]
}

interface A2UIToolRule {
  id: string
  /** 必须是精确工具名，不支持通配：UI 和一份具体的 inputSchema 绑定 */
  toolName: string
  label: string
  spec: A2UISpec
  /** 生成时那份 inputSchema 的哈希；用来判断工具后来有没有改过 */
  schemaHash: string
  /** 生成时的 A2UI 组件运行时版本；运行时 bundle 变了也要重新预览 */
  runtimeVersion: string
  createdAt: number
  updatedAt: number
}
```

存储位置建议单独一份 KV：`config/agent-a2ui`（`A2UIConfig`）。不要和 `config/agent-policy` 混在一起，前者是“界面”，后者是“拦不拦”。

运行时：

- 命中列表 → 读已保存的 `spec` → 渲染；**不调用模型生成 UI**。
- 如果当前工具的 `inputSchema` 哈希和保存时不一致：不要偷偷用旧 UI。卡片显示“这个工具的界面需要重新生成”，并提供 JSON 编辑器兜底和“去设置里重新生成”的入口。
- `ask` 不在这张表里：它是模型在线发起的询问，走实时校验和回落。
- 保存一条 A2UI 记录时，**自动补一条精确工具名的审批规则**（`ask: true`）；否则会出现“界面做好了，但工具没被拦”的空档。删除 A2UI 记录时，询问用户要不要同时删掉这条自动规则。

### 3.6 两种渲染：组件模式 + 整块 HTML

不再给单个字段做 HTML。只有两种：

- **组件模式**：用现有的 Vue 参数组件（`ToolParamGroup` / `ToolParamField` / `kind` 预设）渲染；
- **整块 HTML**：整个参数区 / 卡片是一段 HTML，适合颜色页、画廊、分栏卡片；HTML 里可以复用我们的 Vue 组件运行时。

为什么不做单字段 HTML：

- 一个表单里混很多 iframe，性能差、主题难统一、跨字段联动难写；
- 单字段 HTML 的价值不如“整块 HTML”；
- 单个控件用组件模式已经够了；需要特殊外观就整块换 HTML。

#### 组件模式

- `ToolParamGroup` / `ToolParamField` 只认 `ToolParamDef`，不认 HTML；
- `ToolParamField` 保持 `component → kind → type` 三条路；
- `ActionParam` / `ToolParamDef` **不新增** `html` 字段。
- A2UI 存进 KV 的 `component` spec 必须可 JSON 化：不能带 `ToolParamDef.component`（Vue 句柄）。需要真正的自定义组件时，用整块 HTML + runtime 自定义元素，不要往 spec 里塞 Vue 对象。

#### 整块 HTML + Vue 组件复用

你想要的“把可视化组件做成浏览器 JS 脚本”，可以这样做：

- 新增一个独立构建 `@plume-canvas/a2ui-runtime`（放在 `plugin-theme-components` 的构建里），把 Vue + `ToolParamGroup` + 需要的 UI 组件 + CSS 打成一个 IIFE；
- 用 `defineCustomElement` 注册成 `<plume-tool-param-group>` 等自定义元素；不额外做 `PlumeUI.mount`，HTML 里写标签就够了；
- HTML 里直接写：见下。

  ```html
  <plume-tool-param-group id="params"></plume-tool-param-group>
  <script>
    const el = document.getElementById('params')
    el.params = [...]
    el.values = {...}
    el.addEventListener('change', (e) => {
      api.setValues({ [e.detail.key]: e.detail.value })
    })
  </script>
  ```

- **关键限制**：sandbox iframe 没有 `allow-same-origin` 时是 opaque origin，**不能 import 同源模块**。所以：
  - 安全做法：宿主先把 runtime bundle 取回来，**内联进 iframe 的 `srcdoc`**（`<script>...bundle...</script>`），HTML 只用全局 `PlumeUI` / 自定义元素；
  - 不安全的做法：给 iframe `allow-same-origin` 再 import `/a2ui-runtime.js`。这样 AI 生成的 HTML 能碰同源 cookie / localStorage，不建议。
- bundle 要包含 CSS；否则 Tailwind / 组件样式进不去。体积会上去（Vue + UI kit + CSS），所以只打需要的组件，不要整个应用。
- 如果某个组件依赖 `useUiComponent` 上下文（比如 `ChoicePicker`），要么在 bundle 里提供最小注册表，要么换成一个不依赖上下文的封装。第一版只打 `ToolParamGroup` + 基础控件，够覆盖参数渲染。

#### HtmlSurface

把底栏的 `HtmlPanelFrame.vue` 抽到 `plugin-theme-components`，改成一个通用的 `HtmlSurface.vue`，注册名 `htmlSurface`，底栏和 Agent 都通过 `useUiComponent('htmlSurface')` 取：

```ts
interface HtmlSurfaceProps {
  /** panel = 可编辑参数区；card = 只渲染的观察卡 */
  scope: 'panel' | 'card'
  /** A2UI 用 strict（要求 api.ready）；底栏老 provider 用 legacy，避免破坏已有面板。两者都允许外网资源。 */
  security?: 'strict' | 'legacy'
  html: string
  /** 宿主注入的 PlumeUI runtime bundle 文本；不传就只跑纯 HTML */
  runtime?: string
  values?: Record<string, unknown>
  params?: ToolParamDef[]
  disabled?: boolean
  theme?: Record<string, string>
  maxHeight?: number
}
```

它负责三件事：拼 `srcdoc`（桥接脚本 + 可选 runtime bundle + 用户 HTML）、注入主题、把 iframe 的消息翻译成 Vue emit。业务组件不碰 `postMessage`。

#### 协议

为了不破坏现有 provider，保留 `canvas:panel:*`，新增 `canvas:card:*`：

- 可编辑面板（panel）：见下。
  - 宿主 → 面板：`canvas:panel:init` / `canvas:panel:update`，带 `values / params / model / nodeType / disabled / theme`；
  - 面板 → 宿主：`canvas:panel:set-values`、`canvas:panel:run`、`canvas:panel:resize`、`canvas:panel:notify`。
- 只渲染卡（card）：见下。
  - 宿主 → 卡片：`canvas:card:init` / `canvas:card:update`，带 `values / params / title / theme`；
  - 卡片 → 宿主：`canvas:card:resize`、`canvas:card:notify`。
  - 卡片不提供 `set-values` 和 `run`；它只观察，不提交。

面板 / 卡片里仍然用 `window.api`：

- panel：`api.ready()`、`api.onContext(fn)`、`api.setValues(obj)`、`api.run()`、`api.resize(px)`、`api.notify(msg, level)`；
- card：`api.ready()`、`api.onContext(fn)`、`api.resize(px)`、`api.notify(msg, level)`。

`api.ready()` 是 **A2UI / strict 模式**的硬要求：面板初始化完成、可以交互时调一次。宿主收到它才算“加载成功”；否则 HTML 可能只是画出来了，但脚本根本没跑起来。底栏老 provider 走 `legacy` 模式，不强制要求 `api.ready()`，避免所有已有面板都要改一遍。

#### 渲染位置

- 底栏参数区：`panelHtml` 有值就走 `HtmlSurface scope="panel" security="legacy"`，没有就走 `ToolParamGroup`。
- Agent A2UI 卡：`spec.kind === 'component'` 走 `ToolParamGroup`；`spec.kind === 'html'` 走 `HtmlSurface scope="panel" security="strict"` + `runtime`。
- 只渲染工具：`HtmlSurface scope="card" security="strict"` + `runtime`。
- `ToolParamField` 不再处理 HTML；它只负责组件 / 预设 / 内置控件。

#### 设置页的生成与验证

A2UI 标签里的“生成”只有两种：

1. `component`：把 `inputSchema` 自动转成字段，用 `ToolParamGroup` 预览；
2. `html`：整块自定义页面，适合颜色页、画廊、分栏卡片；HTML 里可以用 `PlumeUI` / 自定义元素复用组件。

验证：

- `component`：每个字段有 `key`，`type` 认识或能回落到文本，`options` 是合法数组；
- `html`：iframe 加载成功、桥接脚本存在、收到 `api.ready()`、高度能上报、控制台无错误；预览里手动操作一次确认 `set-values` 能回写。
- 验证失败不保存；保存时记下 `inputSchemaHash` 和 `runtimeVersion`（组件运行时版本），两者任一变了都要重新生成。

#### 安全与性能

- iframe 继续 `sandbox="allow-scripts"`，不给 `allow-same-origin`；拿不到画布 DOM、cookie、localStorage。
- runtime bundle 内联进 `srcdoc`，不走同源 import；bundle 文本由宿主缓存，不要每个卡片重新请求。
- A2UI / `render_ui` 的 iframe **允许外网资源**：图片、脚本、样式、第三方单页 UI 都可以加载；不加 `default-src 'none'` 那种拦截。
- 防的是“碰宿主”，不是“碰网络”：`sandbox="allow-scripts"`、不给 `allow-same-origin`，所以拿不到画布 DOM / cookie / localStorage；再加 `referrerpolicy="no-referrer"`，不把宿主地址带出去。
- 需要说清楚 residual risk：HTML 能读到我们传给它的 `values / data`，也能把这些值发到外网。所以 A2UI 里不要放密钥、账号密码这类敏感数据；普通参数和展示数据没问题。
- 第三方 UI 如果依赖 `localStorage` / cookie，在 opaque origin 里会失败；这是不放开 `allow-same-origin` 的代价，改成内存状态即可。
- 表单提交 / 弹窗默认不开；需要时再单独加 `allow-forms` / `allow-popups`，但永远不给 `allow-top-navigation`，避免第三方页面把整个画布跳走。
- 只渲染卡不做 `set-values` / `run`，减少被 AI 生成的 HTML 反向操作工具的机会。
- `ask` 的在线 HTML：v1 只用 `component` 模式；整块 `html` 放 v1.1，等设置页的 HTML 预览/验证稳定后再开。协议和组件要预留 `html`。

### 3.7 只渲染工具：`render_ui`

除了 `ask`（阻塞等输入）和审批（阻塞等确认），再加一个**不阻塞**的只渲染工具：

- 工具名：`render_ui`（模型看到 `mcp__canvas__render_ui`）。
- 位置：`apps/server/src/mcp/server.ts` 新增工具；Agent 的 `McpToolCard.vue` / `toolViews.ts` 加一个 `render_ui` 视图。
- 入参：`{ title?: string, html: string, data?: unknown }`。
- 返回：`{ ok: true, html?: string }`，立即返回，不等待用户；结果带 `html` 时卡片优先用它，否则用入参里的 `html`。
- 行为：和普通工具一样执行；UI 把它当成一张“观察卡”，在工具结果里用 `HtmlSurface scope="card"` 渲染 HTML。
- 用途：把数据整理成图表、摘要、预览卡，方便用户观察；用户不需要点确认，也不会卡住 Agent。
- 不在默认审批列表里；它只渲染，不产生副作用。
- `html` 里可以复用 `PlumeUI` / 自定义元素，和 A2UI 的整块 HTML 同一套运行时。
- 卡片要可折叠、有高度上限；HTML 出错时显示错误占位，不影响主对话。
- 默认展开成一张大卡（用户是来看结果的），但可以手动折叠；不要像普通工具那样默认缩成一行。
- 安全：sandbox 不给 `allow-same-origin`，拿不到画布 DOM / cookie / localStorage；允许外网图片和第三方 UI；只渲染，不回写。
- v1 如果 `ask` 收到整块 `html`，先回落成 `fields` / 文本并提示“整块 HTML 暂未开启”，不要静默失败。

### 4. A2UI 拦截卡

**不靠 `ask` 的兜底：MCP 自带 `inputSchema`。**

每个 MCP 工具在 `tools/list` 里都有一份 `inputSchema`。SDK 在会话开始时发 `tool_list_ready`，事件里带 `ToolDefinition[]`（`name / description / parameters / permission`），`parameters` 就是这份 JSON Schema。

所以不需要“给每个工具单独生成一份规格文”。运行时只做三件事：

1. `runtime.run()` 收到 `tool_list_ready` 时，把 `payload.tools` 按工具名缓存到 `LiveSession`；
2. 审批挂起时，按工具名把 `parameters` 放进 `PendingApproval.schema`；
3. UI 用一个通用的“JSON Schema → `ToolParamDef[]`”转换器：
   - `string` → 单行 / 多行输入；
   - `number` / `integer` → 数字框或滑块；
   - `boolean` → 开关；
   - `enum` → 下拉；
   - 嵌套 `object` / `array` 或认不出的类型 → JSON 编辑器。

这样即使模型完全跳过 `ask`、直接调用列表里的工具，卡片也能从 MCP 协议本身拿到参数并渲染。`ask` 只负责“更漂亮、更自由、带文案和按钮”的询问，不是拦截的前提。

- 新建 `AgentApproval.vue` 做分发：见下。
  - `kind === 'ask'` → `A2UIConfirmation`（字段来自工具参数）。
  - `kind === 'generation'` → `A2UIConfirmation`（字段来自 `/api/actions` 的 `actionId`）。
  - 其它 → `A2UIConfirmation`（字段来自 `PendingApproval.schema`，也就是 MCP `inputSchema`）；schema 太复杂时退回 JSON 编辑器。
- `A2UIConfirmation.vue` 的组成：见下。
  - 标题 / 说明。
  - `component` 模式用 `toolParamGroup` 渲染 `fields`，与底栏完全同一套控件；`html` 模式用 `HtmlSurface`。
  - 生成类额外加：模型切换（`ChoicePicker`，可搜索、卡片 / 分栏）、提示词输入、价格（`/api/actions/labels`）、参考素材说明。
  - 自定义工具没有 `inputSchema`、或者 schema 太复杂时：显示 key-value 或 JSON 编辑器，至少能改参数。
  - 底部：`取消` / 自定义提交按钮文案。
- schema 解析顺序：见下。
  1. `ask`：直接用 `arguments.fields`。
  2. `generation_create`：用 `actionId` 查 `/api/actions`，拿 `fields`。
  3. 设置页保存了 A2UI：用 `A2UIToolRule.spec`（`component` 或整块 `html`）。
  4. 其它工具：用 `PendingApproval.schema`（MCP `inputSchema`）自动生成字段。
  5. `inputSchema` 为空或太复杂：退回 JSON 编辑器。
- 确认流程：见下。
  - 以原始 `arguments` 为底，覆盖 `values` / `actionId` / `prompt` / `cancelled`。
  - 调审批决定接口，带 `decision: 'allow'` 和新的 `arguments`。
  - 运行时在工具执行前替换 `payload.arguments`。
- 取消流程：见下。
  - `ask`：写 `cancelled: true` 后放行，返回结构化取消。
  - `generation_create`：直接 `deny`，不创建任务。
  - 其它工具：按普通拒绝处理。

### 5. 审批放行时改参数

- `PendingApproval` 增加 `kind?: 'generic' | 'ask' | 'generation'`。
- `resolveApproval(canvasId, sessionId, id, decision, args?)` 的 Promise 结果改成 `{ decision, arguments? }`。
- 路由 `POST .../approvals/:id` 的 body 增加可选 `arguments`（JSON 字符串）。
- `runtime.approve` 在 `await answer` 之后：见下。
  - `allow` 且带 `arguments`：先 `JSON.parse` 校验，再把 `payload.arguments` 改成新值，返回 `'allow'`。
  - 解析失败：返回 `'deny'`，不把坏 JSON 交给工具。
- 这是唯一依赖 SDK 内部行为的地方，必须先做阶段 0 的测试。

### 6. 默认参数（后续阶段，不阻塞 ask / 列表）

- 用后台 KV `config/generation-defaults`，按类型存：见下。

  ```ts
  {
    version: 1,
    byType: {
      image?: { actionId: string, values: Record<string, unknown>, autoApply: boolean },
      video?: { ... },
      audio?: { ... },
      text?:  { ... }
    },
    byAction: Record<string, { values: Record<string, unknown> }>
  }
  ```

- `generation_create` 合并优先级：**AI 明确给的 > 节点已存 `barValues` > 类型默认 > 模型记忆 > provider 的 `fields.default`**。
- `generation_actions` 返回时标出每个类型的默认模型和默认值。
- 输入区审核按钮前面加一个 `SlidersHorizontal` 入口，打开默认参数面板；面板复用 `ChoicePicker` + `toolParamGroup`。
- `ask` 也可以读取同一份默认值做预填，但不要强制覆盖模型本次给的值。

### 7. 关于循环引用

- 底栏不 import Agent，只通过 `useUiComponent('agentModelPicker')` / `useUiComponent('agentChoicePicker')` 按名取件。
- 参数渲染件住在 `plugin-theme-components`，注册名 `toolParamGroup`，两边都按名取。
- `HtmlPanelFrame.vue` 现在住在底栏插件里；Agent 不能反向 import 底栏。v1 要把它抽到 `plugin-theme-components`，注册成 `htmlSurface`，底栏和 Agent 都按名取；底栏原来的 import 改成 `useUiComponent('htmlSurface')`。
- 新增的 `A2UIConfirmation` 放在 Agent 里；底栏以后要用，就注册进 `ui` 场，不反向依赖。

## 验收标准

- [ ] 审批规则页有一份列表：内置规则 + 自定义规则；能开关、增删、恢复默认。
- [ ] 内置的 `ask` 不可删除、也不可关闭，并且标记“永远询问”。
- [ ] 不在列表里的工具直接执行，不弹卡。
- [ ] 列表里的工具执行前被拦截，弹出的卡片能渲染参数。
- [ ] 总开关关闭时，普通工具全放行，但 `ask` 仍然弹卡。
- [ ] `ask` 能渲染 select / grid / string / number / boolean，并把用户填的值返回给模型。
- [ ] `ask` 点取消返回 `{ ok: true, cancelled: true }`，模型能看懂，卡片不显示“工具失败”。
- [ ] `generation_create` 的卡片能显示模型、提示词、全部参数和价格；模型可搜索、可切换卡片 / 分栏。
- [ ] 自定义工具没有 schema 时至少能编辑参数 JSON；设置页保存了 A2UI 时能渲染成控件。
- [ ] 即使模型没有调用 `ask`、直接调用一个 `inputSchema` 简单的自定义工具，拦截卡也能自动生成表单。
- [ ] 设置页有“A2UI 工具”标签；新增工具必须先预览、验证通过才能保存，失败不写入。
- [ ] A2UI 标签顶部能选 UI 生成模型；不选时跟随 Agent 当前模型。
- [ ] 已保存 A2UI 的工具在运行时直接读保存的 `component` / `html`，不再调用模型生成界面。
- [ ] 工具 `inputSchema` 改过（哈希不一致）时，卡片提示“需要重新生成 A2UI”，不静默使用旧界面。
- [ ] A2UI 的 `html` 在 sandbox iframe 里能加载、能回写值、能上报高度；拿不到画布 DOM / cookie / localStorage。
- [ ] 组件模式复用 `ToolParamGroup` / `ToolParamField`，不新增单字段 HTML。
- [ ] HTML 里能通过 `PlumeUI` / `<plume-tool-param-group>` 复用 Vue 参数组件，且 runtime bundle 是内联注入的。
- [ ] 整块 HTML 能做一个颜色页 / 画廊页，`setValues` 和 `run` 都正常。
- [ ] `render_ui` 是普通工具调用，不弹确认、不阻塞；结果卡能渲染 HTML，且不提供 `set-values` / `run`。
- [ ] A2UI / `render_ui` 的 HTML 能加载外网图片和第三方脚本；sandbox 仍然拿不到宿主 DOM / cookie / localStorage。
- [ ] `ask` 的字段不合法时（缺 key、重复 key、未知 type）能回落成文本 / JSON，不让整张卡失败。
- [ ] 改完参数确认后，工具拿到的是改后的值；节点的 `data.barValues` / `data.barPrompt` 也是改后的。
- [ ] 规则列表落盘，刷新页面、重启后台后仍然保留。
- [ ] 默认参数（如果这期做）按“AI 明确给 > 节点已存 > 用户默认 > provider 默认”生效。

## 不能动

- 不碰 v1：根目录 `src/`、`backup/canvas-core`。
- 不改核心节点件：`plugin-theme-default/src/components/node/BaseNode.vue`、`MovingHandle.vue`、`BaseTitle.vue`、`edge/CustomEdge.vue`、`ConnectionLine.vue`、`background/DefaultBackground.vue`。
- `packages/engine/kernel` 不新增任何 `@plume-canvas/*` 依赖，也不 import `.vue`。
- 底栏不能反向 import `plugin-agent`；只能通过 `ui` 场按名取件。
- 不把 provider 的密钥、账号密钥写进审批事件、规则或默认参数。
- `ask` 不能允许被删除或永久关闭；否则模型发起的询问会没有 UI。要停用它只能停用整个 `ask` 工具，不能只关规则。
- 不改变 `generation_create` 已验证的入参语义；改参数只能走“确认后覆盖 `arguments`”这一条通道。
- 不给 `ActionParam` / `ToolParamDef` 增加 `html` 字段；单个控件只用组件模式，整块换 HTML 走 `panelHtml` / `A2UISpec.html`。
- AI 生成的 HTML 一律走 sandbox iframe，不给 `allow-same-origin`；runtime bundle 内联，不允许同源 import。

## 假设与待确认

- 假设：列表取代“三档模式”成为唯一事实；“完全自动授权”只是总开关关闭，“全部拦截”只是列表里加 `*`。
- 待确认 1：输入区还要不要保留三档快捷预设？还是只保留总开关 + 列表摘要 + “管理列表”？
- 待确认 2：总开关关闭时，`ask` 仍然弹卡，是否符合你的预期？
- 待确认 3：v1 是否接受“简单 `inputSchema` 自动生成表单，复杂嵌套退回 JSON 编辑器”？A2UI 工具标签作为“schema 写得很差时的手动覆盖”够不够？
- 待确认 4：`ask` 除了模型调用，要不要也给插件 / 画布脚本一个内部调用口？v1 先只给 Agent 模型用。
- 待确认 5：默认参数这期一起做，还是等审批列表和 `ask` 稳定后单独做？
- 待确认 6：`ask` 在后台子代理里被调用时，审批卡应该落到主会话还是子代理面板？这会涉及现有的 subagent approval sink，建议 v1 先限制主会话。
- 待确认 7：“A2UI 工具”是独立标签，还是和“审批规则”共用同一份列表、只是多一个“有 A2UI”的标记？建议独立标签，审批规则只管简单工具，避免一页混两种东西。
- 待确认 8：设置页生成 A2UI 的默认方式选哪个？建议默认“component（从 inputSchema 自动生成字段）”，AI 生成整块 HTML 作为“高级模式”，手写 HTML 作为兜底。
- 待确认 9：`ask` 的在线 HTML 要不要 v1 就开？建议 v1 只给 component 模式，整块 HTML 等设置页的 HTML 预览/验证稳定后再开。
- 待确认 10：A2UI runtime 的第一版打哪些组件？建议只打 `ToolParamGroup` + 基础控件 + CSS，不要把 `ChoicePicker` / 整个 UI kit 都塞进去。
- 待确认 11：runtime 第一版只注册 `<plume-tool-param-group>` + 基础控件，够不够？要不要再单独注册 `<plume-tool-param-field>`？
- 待确认 12：UI 生成模型放在 A2UI 标签顶部，全局一个够不够？还是每个工具允许单独覆盖？建议 v1 全局一个，默认跟随 Agent 当前模型。
- 待确认 13：`render_ui` 的名字和参数是否就按 `{ title?, html, data? }`？它要不要允许 `component` 模式（只读参数摘要），还是 v1 只做 HTML？
- 待确认 14：外网资源默认允许；还要不要限制 `allow-popups` / `allow-top-navigation`？建议只给 `allow-scripts`，不给 `allow-top-navigation`，避免第三方页面把整个画布跳走。

建议（未确认，供下一轮拍板）：

- 输入区只留“总开关 + 列表摘要 + 管理列表”，三档快捷预设放到规则页顶部；避免“模式”和“列表”两套事实。
- `ask` 永远弹卡，总开关关闭也一样；想彻底静音就去停用 `ask` 工具本身。
- 自定义工具的富 UI，v1 用 MCP `inputSchema` 自动生成 component 模式；需要更好看时去 A2UI 工具标签生成整块 HTML；嵌套 / 认不出的结构退回 JSON。
- 默认参数放到 v1.1，先让审批列表和 `ask` 稳定；默认参数会同时动 provider、底栏、MCP 和存储，不建议和这一期混在一起。

## 执行指令

1. 先做阶段 0：用现有假 session 测试“审批放行时改 `arguments` 能传到工具”。通过再继续；不通过就改用 MCP 工具内部挂起确认。
2. 阶段 1：改 `approval.ts` 的规则模型（`alwaysAsk / builtin / source`）、`decideTool`、策略落盘，重做 `RulesPage.vue` 的列表。
3. 阶段 2：新增 `ask` MCP 工具 + `A2UIConfirmation.vue` + `AgentApproval.vue` 分发；先把 `ask` 的 component 模式跑通。
4. 阶段 3：设置页新增“A2UI 工具”标签；做“选工具 → 生成 component / HTML → 真实预览 → 验证 → 保存”，失败不写入。
5. 阶段 4：把 `HtmlPanelFrame` 抽成 `HtmlSurface`（`scope="panel" | "card"`，不做 field）；打 `a2ui-runtime` bundle，只接 `defineCustomElement`、`schemaHash` / `runtimeVersion` 过期检测；A2UI 标签顶部接 UI 生成模型选择器。
6. 阶段 5：新增 `render_ui` 工具 + 工具卡 HTML 渲染；普通执行、不阻塞、不弹确认。
7. 阶段 6：给 `generation_create` 接 `/api/actions` 的字段和价格；同时缓存 `tool_list_ready`，把 MCP `inputSchema` 转成通用字段，作为所有自定义工具的兜底。
8. 阶段 7：默认参数存储、面板、`generation_create` 合并。
9. 每步验证：相关包单测、`pnpm -C apps/web typecheck`、真实 Chrome 里走“未列工具放行 / 列内工具拦截 / ask 弹卡 / A2UI 预览和保存 / render_ui 卡片不阻塞 / 改参数生效 / 重启后规则还在”。
10. 计划确认前不改任何产品代码。

## 图片

本问题没有图片。

## 执行记录

- 改动文件：审批规则 / ask / render_ui / A2UI 工具存储与设置页 / HTML 审批卡 / generation_create 确认卡 / 测试场景 / 生成默认参数 / iframe Vue runtime / 宿主参数浮层。
- 生成默认参数：图片 / 视频 / 音频 / 文本各自保存默认模型和参数；`generation_create` 合并顺序为 provider 默认 < 用户默认 < 节点已存 < AI 明确给；`actionId` 可省略并按目标节点类型取默认模型。
- iframe 组件：HTML 内可用 `<plume-tool-param-group>`；参数面板由主界面按 iframe 按钮位置弹出，不被卡片宽度裁剪，改值后回写 iframe 和审批 values。
- 模型下拉：生成审批卡的模型选择器默认分栏、宽 588px；卡片模式 380px；不再按触发器宽度收缩。
- 验证命令与结果：plugin-agent 121 个测试文件 / 887 条全过；plugin-theme-components 45 文件 / 279 条全过；plugin-bottom-bar 71 文件 / 555 条全过；apps/server 相关审批与默认参数测试全过；plugin-agent、plugin-theme-components、apps/server、apps/web typecheck 全过。
- 真实 Chrome：验证生成默认保存与审批卡预填；HTML iframe 内 Vue 参数组件渲染、外网图片、宿主浮层改值回写、Esc 关闭；模型下拉宽度 588px。
- 完成时间：2026-12-09
- 代码提交（可选）：`a45db9c4`、`05b1615f`，以及本轮最终提交
