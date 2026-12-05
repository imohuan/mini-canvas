# Agent 技能库与 Provider 技能引用（实施计划）

> 状态：**已实现**（2026-12-04）。实现对照见文末，验证记录与遗留项也写在那里。
> 原对话：Codex 任务 `01a23ed1-4a50-72e1-8193-6729422f7967`（「你的 Agent 插件里面它支持一些技能……」）。
> 同类计划写法参照 [2026-11-20-npm-publish-and-auto-update.md](2026-11-20-npm-publish-and-auto-update.md)。

## 目标

把第三方技能整包装进共享技能库，让 Agent 按需安装；Provider 的模型可以声明自己要用的技能，Agent 在真正用这个模型时才去装，并在生成前先读技能说明。

## 用人话走一遍

1. 技能作者在独立仓库 `imohuan/plume-canvas-skills` 写 `skills-registry.json`，只写技能名和安装方法。
2. `plugin-agent` 启动时读这份清单；联网失败就继续用上次缓存和内置的两条技能。
3. 用户点安装，或 Provider 的模型声明 `skillRefs` 后，技能才下载到 `<数据根>/skills/<key>/`，整包保留。
4. 某个 Agent 要用技能时，在它的 `agent_state/skills/` 下建真实目录链接，指向共享库；不会复制第二份。
5. Agent 真正用这个模型时，先确认技能已安装，再读根 `SKILL.md`，按说明使用子技能。
6. `apps/server` 只提供数据目录、KV 和平台清单；技能接口、安装器、启动任务都在 `plugin-agent`。以后改技能功能，只更新这个插件。

## 计划原文

# Agent 技能库与 Provider 技能引用

## Summary

可行，能复用现有能力：SDK 已支持“一个技能目录 + 任意层级附属文件”，Agent 也已有技能导入和 MCP 工具链。实现上采用：

- 技能统一装在 `.plume/skills/<技能包名>/`，保留整包结构，不摊平子技能。
- 再导入到 Agent 的 `agent_state/skills/<技能包名>/`，Agent 只看到包名，按根 `SKILL.md` 索引查子技能。
- 内置技能首次启动安装；Provider 引用的技能只在 Agent 真正用到该模型时安装。
- 作者清单用 JSON 的“技能 key → 声明式安装配方”，不存完整 GitHub URL，也不执行任意 shell。
- `npx skills` 可用时优先用；Node 版本不够或执行失败时回退内置下载器。

## Key Changes

### 1. 作者技能清单格式

新增 `skills-registry.schema.json` 和示例 `skills-registry.example.json`。清单顶层是 `skills` 映射，key 是稳定技能名，不是 URL：

这两个文件放在 Agent 插件包里，作为规则定义的唯一来源：

- `packages/plugins/plugin-agent/schemas/skills-registry.schema.json`
- `packages/plugins/plugin-agent/schemas/skills-registry.example.json`

它们会随 npm 包发布。真正的技能目录数据放在
[`imohuan/plume-canvas-skills`](https://github.com/imohuan/plume-canvas-skills)，
新增技能不需要重新发布 Agent 插件。

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-04T00:00:00.000Z",
  "skills": {
    "seedance-2.0": {
      "title": "Seedance 2.0",
      "description": "Seedance 2.0 全量技能包，包含提示词、运镜、连续性等子技能。",
      "license": "MIT",
      "homepage": "https://github.com/Emily2040/seedance-2.0",
      "source": {
        "kind": "git",
        "repo": "Emily2040/seedance-2.0",
        "ref": "main",
        "layout": { "mode": "whole-repo" }
      }
    },
    "awesome-seedance": {
      "title": "Awesome Seedance 案例包",
      "description": "按视频类型拆分的 Seedance 案例技能。",
      "license": "MIT",
      "source": {
        "kind": "git",
        "repo": "LearnPrompt/awesome-seedance",
        "ref": "main",
        "layout": { "mode": "children", "root": "agents/skills" }
      },
      "index": {
        "enabled": true,
        "title": "Awesome Seedance",
        "description": "先读本索引，再按类型打开对应子目录里的 SKILL.md。"
      }
    }
  }
}
```

规则：

- key 只允许 `a-z0-9`、点、下划线、连字符，最长 64 位；key 就是 `.plume/skills/<key>` 的目录名。
- 清单里只写 `repo: "owner/name"`，不写完整 GitHub URL；完整 URL 只允许出现在 Provider 引用里。
- `layout.mode` 三种：
  - `whole-repo`：整个仓库根目录原样放进技能包，保留 `SKILL.md`、`skills/`、`CONTINUITY.md` 等。
  - `children`：把 `layout.root` 下的每个子文件夹搬到技能包根目录，例如 awesome-seedance 的 15 个类型文件夹。
  - `subdir`：只把 `layout.root` 的内容作为技能包根目录。
- `index.enabled` 只在技能包根目录没有 `SKILL.md` 时生成索引；已有 `SKILL.md` 则保留原文件，不覆盖。
- 支持 `source.kind: "npm"`，用于 npm 包形式的技能；不支持在远程清单里写本地路径。
- 远程清单拉取失败时继续用上次缓存；首次无缓存则跳过，不阻塞启动。

### 2. 共享技能库与安装器

新增 Agent 后台技能模块，负责：

- 共享库落点：`.plume/skills/<key>/`。
- 元数据落点：`.plume/skills/.meta/<key>.json`，记录来源、版本、安装时间、校验值、状态。
- 安装过程先写临时目录，校验成功后原子替换；失败保留旧版本并回到可用状态。
- 整包复制，不做“只取某个子技能”的摊平。
- `children` 模式安装后生成根 `SKILL.md` 索引，列出每个子目录的名称、说明和相对路径。
- 导入 Agent 时使用 SDK 的整目录替换能力，保留子目录和二进制文件；根 `SKILL.md` 的 `name` 统一改成技能 key。
- Agent 实际目录：`.plume/agent/plume-canvas/agents/canvas-agent/agent_state/skills/<key>/`。
- 同一技能安装加锁，避免并发重复下载；限制下载大小、文件数、超时和路径穿越。
- `npx skills` 优先，固定在 `skills@1.10.0`；在临时目录执行 `--copy`，再把 `.agents/skills/<name>` 规范成整包。
- `npx` 不可用或失败时，回退内置 GitHub tarball 下载器；不依赖系统 `git`。
- 安装状态：`missing / queued / installing / ready / failed / update-available`。

内置技能首次启动播种两条：

- `seedance-2.0` → `Emily2040/seedance-2.0`，整仓库。
- `awesome-seedance` → `LearnPrompt/awesome-seedance`，`agents/skills` 子目录，自动生成根索引。

### 3. 启动指令与插件上下文

新增通用启动任务注册口：

```ts
ctx.agent.skillBootstrap({
  id: 'my-plugin/seedance',
  ref: { key: 'seedance-2.0' },
  optional: true,
}, { order: 100 })
```

行为：

- 写入 `config/agent-skill-bootstrap` KV 数组，字段包含 `id / owner / order / ref / optional / createdAt`。
- 注册项归注册插件所有；插件卸载时按 `owner + id` 自动移除。
- Agent 后台启动时读取该数组，与 Agent 自己播种的内置项合并去重。
- 已安装的跳过；失败的记状态，下次启动或手动重试继续。
- 新注册项通过事件总线通知 Agent 立即排队；拿不到事件时下次启动生效。
- 单个技能失败不阻止其它技能安装，也不阻止 Agent 启动。
- 内置播种带一次性的 `seeded` 标记，用户删掉后不会每次启动又回来。

### 4. Provider 技能引用

在 `Provider` 和 `ActionDef` 上增加：

```ts
type SkillRef =
  | { key: string; optional?: boolean }
  | { npx: string; key?: string; optional?: boolean }
  | { github: { repo: string; ref?: string; subdir?: string; layout?: SkillLayout; index?: SkillIndex }; key?: string; optional?: boolean }
```

支持三种引用：

- `key`：引用作者清单里的技能。
- `github`：直接给仓库和可选子目录；未写 `layout` 时自动判断：根目录有 `SKILL.md` 用整仓库，有 `skills/` 或 `agents/skills/` 用 children，否则用 subdir。
- `npx`：写一条 `npx -y skills add ...` 命令；后台解析成安装计划后执行，不把原字符串交给 shell。

`description` 和参数 `description` 里也允许写 `[skill:key]`，作为老 Provider 的轻量写法。优先级：

`action.skillRefs` → `action.description` 的标记 → `fields[].description` 的标记 → `provider.description` 的标记。

- 只允许 `[skill:key]`，GitHub 和 npx 必须用结构化字段，避免从自然语言里猜。
- 有效标记从界面显示文本里去掉，避免用户看到 `[skill:...]`。
- 引用默认 `optional: true`，技能缺失不影响生成。
- `generation_actions` 返回 `skillRefs` 和一句 `skillHint`，提示 Agent 该模型可用哪些技能。
- 新增 MCP 工具：
  - `skill_status({ key? })`：查看已安装、缺失、失败、来源。
  - `skill_ensure({ key?, ref? })`：按需安装或返回已有路径。
- Agent 提示词增加一小段固定说明：模型带 `skillRefs` 时，先 `skill_ensure`，再读根 `SKILL.md`；用户明确说不需要技能时跳过。

### 5. 设置页与状态

技能页增加四块：

- 技能清单状态：来源 URL、上次检查时间、是否使用缓存、刷新按钮。
- 内置 / 启动任务：名称、来源、状态、失败原因、安装 / 重试 / 移除。
- Provider 引用：按平台和模型分组，显示引用的技能及状态。
- 已安装技能：保留现有列表，补充来源和版本。

后台新增接口：

- `GET /api/agent/skills/registry`
- `POST /api/agent/skills/registry/refresh`
- `POST /api/agent/skills/install`
- `GET /api/skills/refs`（聚合 Provider 的技能引用，给设置页显示）

## Public Interfaces

- 新类型：`SkillRef`、`SkillLayout`、`SkillIndex`、`SkillRegistryEntry`、`SkillStatusView`、`AgentSkillBootstrapTask`。
- 新扩展点：`ctx.agent.skillBootstrap(task, opts)`。
- 新 KV key：`agent-skill-registry`、`agent-skill-bootstrap`、`agent-skill-state`。
- Provider 新字段：`Provider.skillRefs`、`ActionDef.skillRefs`。
- Agent MCP 新工具：`skill_status`、`skill_ensure`。
- 技能目录约定：`.plume/skills/<key>/`，Agent 导入后为 `agent_state/skills/<key>/`。

## Test Plan

- 单元测试：
  - 清单 schema 校验、非法 key、重复 key、路径穿越、超大文件。
  - `whole-repo / children / subdir` 三种布局，根索引生成，已有 `SKILL.md` 不覆盖。
  - 整包导入保留子目录和二进制文件；根 `name` 重写。
  - `[skill:key]` 标记提取、优先级、去重、无效标记处理。
  - npx 命令解析：允许合法 `npx skills add`，拒绝 `&&`、`;`、管道、重定向、任意二进制。
  - 启动任务 KV 的添加、按 owner 删除、并发写、幂等安装、失败回滚。
- 集成测试：
  - `generation_actions` 返回 `skillRefs` 和 `skillHint`。
  - `generation_providers` 的模型包含技能引用。
  - `/api/agent/skills/*` 和 `/api/skills/refs` 返回正确状态。
  - 离线时使用缓存；首次无缓存不阻塞启动。
  - 单个技能失败时其它技能继续安装。
- Chrome 实测：
  - 打开 Agent 设置 → 技能，确认内置任务、状态、刷新按钮。
  - 安装 `seedance-2.0`，检查 `.plume/skills/seedance-2.0/` 下有 `SKILL.md`、`skills/`、`CONTINUITY.md`，没有摊平。
  - 检查 Agent 目录只出现一个 `seedance-2.0` 技能，子技能仍在包内。
  - 给一个 Provider 动作加 `skillRefs`，让 Agent 使用该模型，确认先安装再读根 `SKILL.md`。
  - 用户说“不需要技能”时，确认不会触发安装。
  - 断网启动，确认使用缓存且不阻塞。
- 收尾运行相关包测试和 `typecheck`，再更新正式文档与速查表。

## Assumptions

- 技能包整包落盘，不在 npm 包里内置技能文件。
- 远程清单的 `repo` 只写 `owner/name`，完整 GitHub URL 仅用于 Provider 引用。
- 远程清单不执行任意脚本；只使用内置声明式安装器。这是“扩展版 npx skills”的安全边界。
- 作者清单仓库为 `imohuan/plume-canvas-skills`，默认地址是
  `https://raw.githubusercontent.com/imohuan/plume-canvas-skills/main/skills-registry.json`；
  拉取失败继续使用缓存和内置两条 GitHub 源。
- `local` 相对路径不作为 v1 的 Provider 引用方式；本地技能继续走现有“按目录导入”界面。
- `npx skills` 固定在 `1.10.0`；Node 低于 22.20 或 npx 失败时自动使用内置下载器。

## 当前实现对照（2026-12-04 完成，2026-12-05 审查修复）

| 计划项 | 现状 | 证据 |
| --- | --- | --- |
| 作者技能清单 schema / 示例 JSON | 已完成 | [skills-registry.schema.json](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/schemas/skills-registry.schema.json)、[skills-registry.example.json](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/schemas/skills-registry.example.json) |
| 远程清单拉取、缓存、刷新 | 已完成 | [registry.ts](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/server/skills/registry.ts)：失败回退缓存，离线可用 |
| 共享技能库 `<数据根>/skills/<key>/` | 已完成 | 共享库只存一份，技能页能列出、挂载、删除；Agent 目录用真实目录链接复用整包。Windows 是 junction（等同 `mklink /J`），其它系统是目录 symlink。[configShared.ts](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/server/agent/configShared.ts:705) |
| 安装器（npx skills / GitHub tarball / 原子替换 / 元数据） | 已完成 | [installer.ts](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/server/skills/installer.ts)：npx、GitHub tarball、三种布局、大小/文件数/路径检查、失败保留旧版本 |
| 内置播种 seedance-2.0 / awesome-seedance | 已完成 | 启动任务装完会挂到当前 Agent。真实启动实测：seedance 343 个文件、awesome-seedance 40 个文件 |
| `ctx.agent.skillBootstrap(task, opts)` | 已完成 | 能力层在 [agentSkillBootstrap.ts](D:/Code/Git/mini-canvas/packages/engine/canvas-data/src/canvas/agentSkillBootstrap.ts)；浏览器宿主的 HTTP 端口在 [AppProvider.vue](D:/Code/Git/mini-canvas/apps/web/src/AppProvider.vue) 注入 |
| `agent-skill-bootstrap` 等 KV | 已完成 | [bootstrap.ts](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/server/skills/bootstrap.ts) |
| `Provider.skillRefs` / `ActionDef.skillRefs` | 已完成 | [types.ts](D:/Code/Git/mini-canvas/apps/server/src/providers/types.ts:141) 和 :321 |
| `[skill:key]` 标记与 `skillHint` | 已完成 | [refs.ts](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/server/skills/refs.ts)，优先级与去重有单测 |
| MCP `skill_status` / `skill_ensure` | 已完成 | [server.ts](D:/Code/Git/mini-canvas/apps/server/src/mcp/server.ts:827) |
| 设置页：清单状态 / 启动任务 / Provider 引用 | 已完成 | [SkillsPage.vue](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/ui/settings/SkillsPage.vue)，Chrome 实测通过 |
| 新增接口 `/skills/registry`、`/skills/install`、`/skills/refs` | 已完成 | [host.ts](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/server/skills/host.ts) |

### 2026-12-05 审查修复

| 审查发现 | 修复 | 证据 |
| --- | --- | --- |
| 启动任务只装进共享库，没挂到当前 Agent | `runOneTask()` 统一用 `{ link: true }`，装完建立 Agent 目录链接；新注册任务立即排队 | [host.ts](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/server/skills/host.ts) |
| 启动任务失败没有记录，设置页看不到原因 | 任务上写 `lastState / lastError / lastAttemptAt`；unknown key 也写一份失败 `.meta`；新增重试接口与按钮 | [bootstrap.ts](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/server/skills/bootstrap.ts)、[SkillsPage.vue](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/ui/settings/SkillsPage.vue) |
| 参数说明里的 `[skill:key]` 仍会露给 AI / 用户 | `generation_actions` 现在逐字段去掉标记 | [mcp/server.ts](D:/Code/Git/mini-canvas/apps/server/src/mcp/server.ts) |
| 浏览器插件没有 `agentSkillBootstrap` 端口，`ctx.agent.skillBootstrap` 只会报错 | AppProvider 注入 HTTP 端口（列表 / 登记 / 删除） | [AppProvider.vue](D:/Code/Git/mini-canvas/apps/web/src/AppProvider.vue) |
| `SkillBootstrapRef.github` 缺少 `layout / index` | 类型补齐，插件可以登记完整 GitHub 安装配方 | [agentSkillBootstrap.ts](D:/Code/Git/mini-canvas/packages/engine/canvas-data/src/canvas/agentSkillBootstrap.ts) |

### 验证记录

- 2026-12-05 搬迁后复验：`plugin-agent` 107 个测试文件、838 个用例全绿；
  `apps/server` 的 `builtinBehavior`、`securityWiring`、`mcpServer`、
  `mcpProviderDiscovery`、`routes` 共 5 个文件、71 个用例全绿；
  `plugin-agent` 与 `apps/server` 的 `typecheck` 通过；`apps/docs build` 通过。
- 单测：`skills.test.ts`、`skillsHost.test.ts` 12 个、`securityWiring.test.ts` 15 个、
  `mcpServer.test.ts`、`mcpProviderDiscovery.test.ts` 9 个共 73 个通过；canvas-data
  488 个通过；plugin-agent 的共享技能与 headers 脱敏测试 12 个通过；apps/web
  `appCanvasProvider.test.ts` 10 个通过。`skillBootstrapRefresh.test.ts` 验证重试成功后
  会重新读取当前 Agent 配置，技能页不用切页就能看到新挂载项。
- 类型检查：`apps/server`、`apps/web`、`plugin-agent` 的 `typecheck` 全绿。
- 构建：`plugin-agent`、`apps/server`、`apps/docs` 均构建成功；`apps/server` 启动日志
  的 MCP 工具清单包含 `skill_status`、`skill_ensure`。
- 真实服务：两个内置技能从 GitHub 实际安装成功，并挂到当前 `canvas-agent`；
  `/api/agent/skills/status` 返回 2 个 ready，`/api/agent/skills/bootstrap` 返回 2 个
  lastState=ready，`/api/agent/skills/shared` 返回 2 个共享技能，MCP `skill_status`
  返回 200。
- Chrome：设置 → 智能助手 → `canvas-agent` → 技能，看到技能清单、两条“已装”启动任务、
  两个已装技能和两个“已挂载”共享技能；点「刷新」和「保存并刷新」都会更新时间，
  控制台没有 error / warn。
- 目录链接复核（2026-12-05）：`sharedSkillLink.test.ts` 与 `sharedSkillApi.test.ts`
  共 13 个测试全部通过；测试确认 Agent 目录是真正的 symbolic link / junction，
  `link.json` 不存在，透过链接能读到整包里的 `CONTINUITY.md` 和子目录 `SKILL.md`。
- 本机真实数据复核：`canvas-agent` 下的 `awesome-seedance`、`seedance-2_0` 都是
  `LinkType: Junction`，分别指向 `C:\Users\Administrator\.plume\skills\awesome-seedance`
  和 `C:\Users\Administrator\.plume\skills\seedance-2.0`；文件数分别为 40 与 343。
  `/api/agent/skills` 返回的 `sharedDir` 也指向这两个共享库目录。

### 遗留

- 远程作者清单仓库已建立并返回 200：
  `https://raw.githubusercontent.com/imohuan/plume-canvas-skills/main/skills-registry.json`。
- 启动任务会在执行时挂到“当前 Agent”；新建或切换到另一套 Agent 配置后，不会自动补挂
  内置技能，仍可在共享技能库里手动挂载。
- `apps/server` 整套并发运行会因端口、临时目录和 CLI 子进程争用出现超时；
  本次相关文件单独运行已全部通过，后续若要清理整套测试，应单独处理这些资源竞争。

Agent 插件自己的两条内置技能由插件内部的 `services.skills.bootstrapPort.seed(...)` 登记；通用的
`ctx.agent.skillBootstrap(...)` 是给画布插件用的同能力入口。两者最终写的是同一份启动任务
清单，不要求 Agent 后台反向依赖画布插件上下文。

### 代码归属

技能清单、安装器、启动任务、Provider 技能引用和全部技能 HTTP 接口都在
`packages/plugins/plugin-agent/src/server/skills/`。`plugin-agent` 自己创建 `SkillsHost`，
再通过 `ctx.routes.adopt()` 把接口交给宿主。

`apps/server` 只提供三样基础能力：数据目录、KV、Provider 只读清单。MCP 的
`skill_status` / `skill_ensure` 也在真正调用时通过 `tryAgentServices()?.skills.port`
懒取插件服务，不在宿主里再实现一套技能库。

已做的“共享技能库”与计划有一处差别：原计划是整包复制进每个 Agent 的
`agent_state/skills/<key>/`；现在的实现是共享库只存一份，Agent 目录用目录链接复用整包。
Windows 上这条链接就是 `mklink /J` 的 junction，不是 `SKILL.md + link.json` 指路文件。
旧版留下的指路目录会在初始化时自动迁移。

### 文件与数据到底在哪

仓库里的作者清单格式文件：

| 内容 | 绝对路径 |
| --- | --- |
| JSON Schema | `D:\Code\Git\mini-canvas\packages\plugins\plugin-agent\schemas\skills-registry.schema.json` |
| 示例清单 | `D:\Code\Git\mini-canvas\packages\plugins\plugin-agent\schemas\skills-registry.example.json` |
| 本实施计划 | `D:\Code\Git\mini-canvas\docs\superpowers\plans\2026-12-04-agent-skill-registry-and-provider-skill-refs.md` |

公网地址：

- 技能数据仓库：`https://github.com/imohuan/plume-canvas-skills`
- 远程清单：`https://raw.githubusercontent.com/imohuan/plume-canvas-skills/main/skills-registry.json`
- GitHub 目录：`https://github.com/imohuan/mini-canvas/tree/main/packages/plugins/plugin-agent/schemas`
- Schema：`https://raw.githubusercontent.com/imohuan/mini-canvas/main/packages/plugins/plugin-agent/schemas/skills-registry.schema.json`
- 示例：`https://raw.githubusercontent.com/imohuan/mini-canvas/main/packages/plugins/plugin-agent/schemas/skills-registry.example.json`
- npm 发布后：`https://unpkg.com/@plume-canvas/plugin-agent@latest/schemas/skills-registry.schema.json`

运行时的数据不在 Git 仓库里。本机当前运行的 8865 后台实际使用：

| 内容 | 绝对路径 |
| --- | --- |
| 数据根 | `C:\Users\Administrator\.plume` |
| 仓库里的数据入口 | `D:\Code\Git\mini-canvas\.plume`，它是指向数据根的目录 junction |
| 共享技能库 | `C:\Users\Administrator\.plume\skills\<技能名>\` |
| 共享技能元数据 | `C:\Users\Administrator\.plume\skills\.meta\<技能名>.json` |
| Agent 挂载目录 | `C:\Users\Administrator\.plume\agent\plume-canvas\agents\<agentId>\agent_state\skills\<技能名规范化>\` |

例如 `seedance-2.0` 在共享库里叫 `seedance-2.0`；挂到 `canvas-agent` 时目录名是
`seedance-2_0`（SDK 只允许字母、数字、下划线、连字符），但这个目录本身是指向共享库
`seedance-2.0` 的链接。用 PowerShell 可以看到：

```powershell
Get-Item C:\Users\Administrator\.plume\agent\plume-canvas\agents\canvas-agent\agent_state\skills\seedance-2_0 |
  Format-List FullName,LinkType,Target
```

## 后续可选项

1. 以后只改 `imohuan/plume-canvas-skills` 的 `skills-registry.json` 即可新增技能。
2. 发布 Agent 插件后复核 unpkg 地址，确保 npm 包包含 `schemas/`。

