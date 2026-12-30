# Agent 对话

画布边上有一个 AI 对话助手（`plugin-agent`）：你在面板里打字，它在 cloud-server 上跑一轮对话，
可以读写画布、调用 MCP 工具、执行生成，并把过程流式画进面板。

## 打开与使用

- 快捷键 `Mod+J` 开合 Agent 面板；底部工具条右侧也有 Agent 入口。
- 选中节点后，多选框上或右键菜单里有「引用到 Agent」，节点会变成输入框里的引用标签。
- 输入框左侧的上下文圆环可以点开：显示剩余百分比、已用 / 上限和进度条。
- 发出去后，面板会依次出现：思考中（结束后显示「思考了 N 秒」并收起）、工具调用行、授权确认条、回答。
- 工具行标题是「这次在干什么」（如「执行命令」），后面跟命令 / 文件名；需要授权时，确认条贴在那条工具调用下面（允许 / 拒绝）。
- 回答里的代码块有语言标题、复制按钮和语法高亮。
- 任务进行中可以继续补充指令（队列 / 目标状态会显示在面板里）；也可以压缩上下文。

## 配置模型

打开 **设置 → 集成 → 智能助手**：

| 页签 | 作用 |
| --- | --- |
| 模型接入 | 配模型渠道：地址、密钥（掩码显示）、协议；可以添加多个渠道和模型 |
| 标题模型 | 给会话起标题用的模型（所有 Agent 共用） |
| 生成默认 | 给图片 / 视频 / 音频 / 文本分别保存默认模型和常用参数 |
| 技能 | 技能清单、启动任务、全部技能状态、模型引用的技能 |
| MCP 服务 | 添加 MCP 服务，表单下方「检测配置」能用未保存的值当场试连并列出工具 |
| 审批规则 | 哪些工具调用需要先问用户 |
| A2UI 工具 | 给工具调用生成可交互的确认界面（组件模式 / HTML 模式） |
| 提示词 | Agent 提示词、模式提示词、系统提示词三种；支持本站变量 |

### 模型协议

协议是 SDK 决定「按哪套 HTTP 形状说话」的标记，不是模型能力本身：

| 协议 | 用在哪 |
| --- | --- |
| `openai-chat` | OpenAI Chat Completions；大多数第三方兼容网关 |
| `openai-responses` | OpenAI Responses API；OpenRouter 等按这套协议提供的网关 |
| `ant-messages` | Anthropic Messages API；Anthropic 协议的中转站 |
| `deepseek-v4` / `minimax-m3` / `openai-chat-vllm-adapter` | 厂商专属；只有确实用该厂商 / vLLM 时才选 |

不确定就选「自动检测」：后端依次试 `openai-chat` / `openai-responses` / `ant-messages`，第一个通的写回表单。
「测试这个模型」会真的发一句 `只回复：OK`，回来告诉你协议、耗时和模型回答。
上游 `/models` 没列出的模型可以手动填模型 ID 加进候选池。

## 技能库

技能装在数据根的共享库 `<数据根>/skills/<技能名>/`，哪个 Agent 要用就给它建目录链接
（Windows 是 junction，其它系统是目录软链接）。

- 默认带两条技能：`seedance-2.0`（Seedance 全量包）和 `awesome-seedance`（按类型拆的案例包），首次启动自动装。
- 技能清单来源、上次检查时间、启动任务、全部技能状态和模型引用都在设置页的「技能」页。
- 模型可以声明自己要用的技能（Provider 动作的 `skillRefs` 或说明里的 `[skill:key]`），Agent 在
  `generation_actions` 里看到后按需调用 `skill_ensure` 安装，再读共享库里的 `SKILL.md`。
- 新增技能只需改远程清单，不用重新发布插件；完整规则与插件开发写法见 [Agent 技能库](/plugins/agent-skills)。

## MCP

- cloud-server 在 `http://127.0.0.1:8865/mcp` 提供 MCP 接口，可以配给外部 AI 客户端；
  `npx plume-canvas list-tools` 可以不启服务直接看暴露了哪些工具。
- Agent 画布自带三个**只读**生成工具：`generation_actions`（有哪些模型和参数）、
  `generation_providers`（有哪些平台、开没开、配置填没填）、`generation_quote`（按参数和素材估人民币价格）。
  它们不改密钥、不泄露密钥（只给「有没有填」），关掉的模型和停用的平台不会出现。
- 设置页可以添加自己的 MCP 服务；后台插件也可以经 `ctx.mcp.tool` 注册工具。

## 审批与 A2UI

- 命中审批规则的工具调用会先弹确认界面，允许或拒绝后才继续。
- A2UI 用来给工具调用做一张可交互的确认界面，适合生成前确认模型、提示词和参数，或让自定义 MCP 工具先改参数再放行。
- 三种卡：模型调用 `ask` 的询问卡、调用 `generation_create` 时的生成确认卡（读取 `/api/actions` 的字段和价格）、普通工具确认卡（按 `inputSchema` 自动生成表单）。
- 在 **设置 → 集成 → 智能助手 → A2UI 工具** 里可以给某个工具保存自定义界面：选组件模式或 HTML 模式，点「生成并预览」，确认可用后保存。
- `render_ui` 是观察卡，不会弹确认、不阻塞 Agent，适合展示图表、图片集合、摘要。
- 生成默认参数的合并顺序：`provider 字段默认 < 用户默认 < 节点已存参数 < AI 明确给的值`。

A2UI 的界面写法与限制见 [Agent A2UI](/plugins/agent-a2ui)。

## 与插件系统

后台插件经 `ctx.agent.use` 注册的中间件，会插在每一轮对话进模型之前，可以改写输入或直接拦截；
`ctx.agent.systemPrompt` 追加系统提示，`ctx.agent.tool` 给 Agent 加工具。开发细节见
[Agent 插件](/plugins/agent) 与 [ctx.agent](/api/server/agent)。

## 下一步

想让 Agent 用到更多模型或工具，去 [插件管理](/guide/plugins) 装插件，或在 [设置面板](/guide/settings) 里配平台。
