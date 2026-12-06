# 对接详解 · Agent 插件

**一句话定位**：`plugin-agent` 是画布内的 AI 对话助手 —— 用户在画布边上打字，
它在 cloud-server 上跑一轮对话（可操作画布），把过程流式画进面板。

## 这篇能让你做什么

读完并照抄，你会有一个**能连上 cloud-server 对话的画布面板插件**：面板开合、流式收回答、
把节点引用进输入框、进设置页配模型。更复杂的能力（队列、目标、分支、审批 UI）都是在这个
骨架上叠状态与页面，骨架不变。

## 装上后你会看到

- 右上角多一个面板入口（快捷键 `Mod+J` 开合）；面板里是消息流 + 输入区。
- 输入框可以发消息；发出去后能看到「思考中 / 工具调用行 / 授权确认条 / 回答」逐段出现。
  工具行标题是「这次在干什么」（如「执行命令」），后面跟命令 / 文件名；
  需要授权时，确认条直接贴在**那条工具调用下面**（允许 / 拒绝），不再浮在面板底部。
- 输入框左侧的上下文圆环可以点开：显示剩余百分比、已用 / 上限和一条进度。
- 思考过程按 AI Elements 的 Reasoning 来：思考中「正在思考」并展开，结束后写「思考了 N 秒」并自动收起。
  回答里的代码块用组件库的 Code Block（官方件：语言标题、复制按钮、语法高亮、可换行）。
- 选中几个节点，多选框上多一个「引用到 Agent」按钮；点它，节点变成输入框里的引用标签。
- 设置面板多一页「智能助手」：配模型渠道（密钥掩码显示）、技能、MCP 服务、三种提示词、审批规则。
  渠道编辑、模式提示词编辑都像切换二级页：先看列表，点「配置 / 编辑」再进详情，左上角返回。
  三种提示词共用同一个变量面板；**系统提示词模板也支持本站变量**，建会话时替换、建完还原。

### 模型接入与 MCP 接入的检测

- **模型检测**：编辑渠道或添加新模型时，点「测试这个模型」会真的发一句 `只回复：OK`，
  回来告诉你用的哪个协议、耗时多少、模型怎么答。不是只列 `/models` 清单。
  协议选「自动检测」时，后端依次试 `openai-chat` / `openai-responses` / `ant-messages`，
  第一个通的会写回表单。
- **自定义模型**：上游 `/models` 没列出来（或干脆不支持列表）时，直接填模型 ID 加进候选池，
  照样可以勾选、检测、保存。检测新模型时，密钥与地址会回落到同一渠道已存的那份。
- **MCP 检测**：添加 MCP 的表单下方有「检测配置」，用**当前填写但还没保存**的值连一次，
  当场显示连了几个服务、拿到哪些工具；填错地址或命令时不用先保存再删。

### 接入协议是什么

协议是 SDK（AgentHub）用来决定「按哪套 HTTP 形状说话」的标记，不是模型能力本身：

| 协议 | 用在哪 |
| --- | --- |
| `openai-chat` | OpenAI Chat Completions；大多数第三方兼容网关、vLLM 之外的转发站 |
| `openai-responses` | OpenAI Responses API；OpenRouter 等按这套协议提供的网关 |
| `ant-messages` | Anthropic Messages API；Anthropic 协议的中转站 |
| `deepseek-v4` / `minimax-m3` / `openai-chat-vllm-adapter` | 厂商专属；只有确实用该厂商 / vLLM 时才选 |

不确定就选「自动检测」：只试前三种通用协议，不会拿厂商专属协议去乱猜。

## 完整代码（最小骨架）

真实插件有几千行（会话模型/队列/目标/分支……），下面抽出与后台对接的**最小骨架**，
结构逐字对齐真实写法：

```ts
// 文件：my-agent-plugin/src/index.ts
// 格式：TypeScript 模块（前端插件入口）
// 位置：一个对话类前端插件的骨架；真实版 = packages/plugins/plugin-agent
import { markRaw, reactive } from 'vue'
import type { Context, PluginModule } from '@plume-canvas/plugin-sdk'
import AgentConversation from './AgentConversation.vue'

export const name = 'my-agent'
// ① 不写 inject：后台地址做成配置（留空 = 与画布同源）；服务用 ctx.get 惰性取
export const inject = [] as string[]

export const Config = {
  agentBaseUrl: {
    type: 'string' as const,
    default: '',
    label: '后端地址',
    group: '集成/Agent',
    description: 'cloud-server 的根地址。留空 = 与画布同源（cloud-server 托管界面时就是这样）。
  },
}

/** 对话服务的形状（真实版见 plugin-agent/src/service/agentService.ts，这里有几十个字段/方法） */
export interface MyAgentService {
  state: { open: boolean; running: boolean; turns: unknown[] }
  toggle(): void
  show(): void
  /** 发一轮对话；后台跑 AgentRuntime，事件流式回来 */
  send(text: string): Promise<void>
  /** 把节点记成「待插入的引用」；面板打开后内容组件把它插成标签 */
  requestNodeRefs(ids: string[]): void
}

export function apply(ctx: Context): void {
  // ② 建服务并包成 reactive 再上架。真实插件的实测教训：服务是普通对象、
  //    只有里面的 state 是响应式 —— 不包 reactive，宿主读 state.docked 时依赖收集失败，
  //    状态变了界面不重算（面板停靠时画布没被挤窄就是这个坑）。
  const service = createMyAgentService()
  ctx.inject('agent', reactive(service))

  // ③ 内容槽：消息流 + 输入区。外壳（浮窗/停靠/拖宽）不在插件里 —— 那要用宿主的画布宽度绑定，
  //    插件够不到；「插件给内容、渲染层给外壳」与设置面板同构。
  ctx.slots.register('agent-conversation', {
    id: 'agent-conversation',
    order: 60,
    component: markRaw(AgentConversation),
  })

  // ④ 设置面板：注册「集成 → Agent」菜单项，并给出整页正文。
  //    ctx.settingsMenu 只声明层级；整页可由 nav.page 提供，也可继续用 settingsGroup 挂。
  ctx.settingsMenu.nav({
    id: 'nav/integration/agent',
    category: 'category/integration',
    title: 'Agent',
    order: 10,
    page: markRaw(AgentPage),
  })
  ctx.slots.register('settings.nav', {
    id: 'agent/nav', order: 5, component: markRaw(AgentNav),
    meta: { title: 'Agent', category: '集成', page: markRaw(AgentPage) },
  })
  ctx.slots.register('settingsGroup/集成/Agent', { id: 'agent/page', order: 5, component: markRaw(AgentPage) })

  // ⑤ 多选框的上控制栏挂「引用到 Agent」：与「加入资产库」同一条接缝（selection/region 场）。
  //    needs: ['selection'] → 组件按名取选中集，多选插件零改动。
  ctx.selectionRegion.attach({
    region: 'out:top',
    id: 'my-agent-refer',
    order: 30,
    component: markRaw(AgentRefToolbar),
    needs: ['selection'],
  })

  // ⑥ 命令：开合面板（keys 由渲染层统一分发，插件不自己绑 window）。
  ctx.commands.register({
    id: 'my-agent:toggle',
    title: '切换 Agent 面板',
    keys: ['mod+j'],
    run: () => service.toggle(),
  })

  // ⑦ 命令：把节点引用到输入框。areas: ['node'] → 出现在节点右键菜单里。
  ctx.commands.register({
    id: 'my-agent:reference',
    title: '引用到 Agent',
    areas: ['node'],
    group: '节点',
    run: (_c, payload: { nodeId?: string }) => {
      if (!payload?.nodeId) return false
      service.requestNodeRefs([payload.nodeId])
      service.show()
      return true
    },
  })
}
```

```ts
// 文件：my-agent-plugin/src/agentApi.ts
// 格式：TypeScript 模块（与后台说话的唯一一处）
// 位置：所有 fetch 收口在这个类 —— 换后台地址只改一个变量
export class MyAgentApi {
  private baseUrl: string
  constructor(baseUrl = '') { this.baseUrl = baseUrl }
  setBaseUrl(u: string) { this.baseUrl = u }
  absolute(p: string) { return /^https?:/i.test(p) ? p : this.baseUrl + p }

  /** 发一轮对话。真实版走 SSE 流式收事件（thinking/tool-call/approval/answer…） */
  async send(canvasId: string, text: string, sessionId: string) {
    const res = await fetch(this.absolute('/api/agent/canvases/' + canvasId + '/sessions/' + sessionId + '/send'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    if (!res.ok) throw new Error('发送失败 ' + res.status)
    return res.body   // 流
  }
}
```

## 每一步在干什么

1. **`inject` 留空**：后台地址是配置不是依赖；对话服务在自己 apply 里建，不给别人提供可复用的数据能力。
2. **服务包 `reactive` 再上架**：宿主外壳要读面板状态（显隐/停靠/宽度）来布局，不包 reactive 状态变了界面不跟 —— 真实插件注释里记了这个实测教训。
3. **内容与外壳分离**：插件只给「消息流 + 输入区」，浮动框/停靠/拖宽在 `apps/web` 外壳。因为停靠要把画布挤窄，用的是宿主的画布宽度绑定，插件层面够不到。
4. **「引用到 Agent」走 `selectionRegion.attach`**：挂的是**多选框**的上控制栏（不是节点自己的），与「加入资产库」「打组」同一条接缝 —— 多选插件零改动。
5. **`areas: ['node']` 的命令**：会出现在节点右键菜单里。两个入口（右键 + 多选栏按钮）都只调 `service.requestNodeRefs`，服务是两个入口的唯一共享通道。
6. **流式收事件**：后台 AgentRuntime 是异步生成器，边跑边 `yield` 事件；前端经 SSE 逐个收，把 `thinking` / `tool-call` / `approval` / `answer` 逐段画进面板。

## 它调的后台接口（真实枚举）

| 接口 | 干什么 |
| --- | --- |
| `/api/agent/canvases/:id/sessions/…` | 会话：列表/新建/发送（SSE 流式）/队列/目标 |
| `/api/agent/models`、`/models/default`、`/models/vision`、`/models/bulk` | 模型渠道管理（密钥掩码回显，明文不回传） |
| `/api/agent/skills/`、`/skills/sources`、`/skills/import` | 技能扫描与导入 |
| `/api/agent/skills/registry`（GET/PUT）、`/registry/refresh`、`/skills/install`、`/skills/status`、`/skills/bootstrap` | 技能清单、保存清单地址、按 key 安装、启动任务 |
| `/api/skills/refs` | 模型声明的技能引用（按平台 / 模型分组） |
| `/api/agent/mcp`、`/mcp/probe` | MCP 服务配置与主动探测（连没连上、拿到哪些工具） |
| `/api/agent/prompts`、`/system-prompt`、`/title-model` | 提示词与标题模型 |
| `/api/agent/policy` | 审批规则（哪些工具要问用户） |
| `/api/agent/config` | 全局配置读写 |

## Agent 怎么看平台、参数和价格

### 技能怎么按需安装

模型可以声明自己要用哪些技能（Provider 动作上的 `skillRefs`，或在说明里写 `[skill:key]`）。
Agent 在 `generation_actions` 里看到 `skillRefs` 后：

1. 调 `skill_ensure` 安装（传 key；幂等，装过直接返回目录）；
2. 读返回目录里的 `SKILL.md`，按里面的说明做事。

用户说「这次不需要技能」时可以跳过，不会强制安装。

设置页的「技能」页能看到四块：技能清单（来源地址 / 上次检查 / 保存并刷新）、启动任务、
全部技能状态、模型引用的技能。真实文件只存一份在 `<数据根>/skills/<key>/`，
挂给某个 Agent 时创建目录链接：Windows 用 junction（等同 `mklink /J`），
其它系统用目录软链接。Agent 目录里看到的是整包内容，但真实文件仍只有共享库那一份。

清单地址保存在数据根的 `settings.json` 的 `config.agent-skill-registry-url` 里。
留空就只用内置技能；地址只接受 `http` / `https`，保存后会立即刷新一次。

技能库的完整用法（清单格式、新增技能、启动任务、共享库路径）见
[Agent 技能库](/plugins/agent-skills)。

清单格式文件跟着插件走：

- 规则文件：`packages/plugins/plugin-agent/schemas/skills-registry.schema.json`
- 示例文件：`packages/plugins/plugin-agent/schemas/skills-registry.example.json`
- 线上技能目录：`https://github.com/imohuan/plume-canvas-skills`
- 默认远程清单：`https://raw.githubusercontent.com/imohuan/plume-canvas-skills/main/skills-registry.json`

格式文件随 npm 包发布；真正的技能目录数据放在独立仓库，新增技能不用重新发布插件。

这些技能接口都由 `plugin-agent` 自己通过 `ctx.routes.adopt()` 注册。
`apps/server` 只把数据目录、KV 和 Provider 只读清单交给插件；MCP 的
`skill_status` / `skill_ensure` 也只在调用时懒取插件里的技能服务。
所以技能安装器、清单解析和启动任务改坏了，只需要更新 `plugin-agent`，不用重发
`apps/server`。

Provider 也可以用 `npx` 引用技能，但只接受固定形式：

```json
{ "npx": "npx -y skills add owner/repo", "key": "my-skill" }
```

后台会先解析成 `owner/repo` 或 npm 包名，再交给安装器；`&&`、管道、重定向和任意
额外命令都会被拒绝。

内置两条技能（`seedance-2.0`、`awesome-seedance`）首次启动自动安装，之后以清单缓存为准；
用户删掉启动任务后不会每次回来。

Agent 画布自带三个**只读**的生成工具（走 `/mcp`，不用页面开着）：

| 工具 | 能回答什么 |
| --- | --- |
| `generation_actions` | 有哪些模型、要哪些参数（类型 / 说明 / 可选值 / 默认值 / 上限），以及所属平台和来源 |
| `generation_providers` | 有哪些平台（数据目录 / 插件自带 / 随包自带）、开没开、配置项填没填、有几个账号 |
| `generation_quote` | 按当前参数与素材估算这次生成的档位摘要和人民币价格 |

三条规则要记住：

1. **只读**。Agent 不能改密钥、不能加平台、不能改默认模型；它只能读。
2. **不泄露密钥**。`generation_providers` 只给「这个字段有没有填」，连掩码都不给。
3. **开关是权威的**。你关掉的模型、停用的平台不会出现在 `generation_actions` 里；
   即使 Agent 手写 id 直接下单，任务层也会拒绝并说明「已关闭 / 已停用」。

## 与后台插件系统的握手点

**后台插件经 `ctx.agent.use` 注册的中间件，拦截的正是本插件发来的每一轮对话**：
HTTP 路由收到 `{canvasId, text}` → 先跑中间件链（可改写 text / 直接拦截）→ 再交给 AgentRuntime。
所以你可以不碰前端一行代码，就在后台给对话脱敏、补上下文、按配额拦截 ——
见 [agent 能力详解](/cloud-server/capabilities-agent)。

## 源码出处

| 这篇里的做法 | 真实文件 | 真实行为 |
| --- | --- | --- |
| 服务包 reactive 再上架 | `packages/plugins/plugin-agent/src/plugin/agentPlugin.ts` | `ctx.inject('agent', reactive(service))`，注释记了不包的后果 |
| 内容槽 + 设置页 | 同上 | `agent-conversation` / `ctx.settingsMenu.nav` / `settingsGroup/集成/Agent` |
| 引用按钮挂多选框 | 同上 | `ctx.selectionRegion.attach({ region:'out:top', needs:['selection'] })` |
| `mod+j` 与 `areas:['node']` 命令 | 同上 | `agent:toggle` 与 `AGENT_REFERENCE_COMMAND_ID` |
| 与后台的唯一对话通道 | `packages/plugins/plugin-agent/src/api/agentApi.ts` | AgentApi 类，SSE 流式收 ChatEvent |
| 会话/队列/目标状态镜像 | `packages/plugins/plugin-agent/src/service/agentService.ts` | AgentServiceState（真相在后台会话文件，前端是镜像 + SSE 同步） |

## 常见坑

1. **服务不包 reactive**：宿主读状态不重算（实测踩过，真实插件注释里写了）。
2. **设置页只注册菜单、不声明真实分组**：右侧内容区空白。菜单的 section 要么给真实
   `Config.group`，要么 nav 直接给 `page`；旧 `settings.nav` 入口仍要命中一个分组首段。
3. **把外壳做进插件**：停靠要挤画布宽度，插件够不到宿主绑定；内容归插件、外壳归宿主。
4. **自己绑 window 键盘事件**：快捷键一律走 `commands.register({ keys })`，渲染层统一分发 —— 自己绑会和别的插件抢。
