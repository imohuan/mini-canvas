# Agent 技能库与 Provider 技能引用（实施计划）

> 状态：**已实现**（2026-12-04）。实现对照见文末，验证记录与遗留项也写在那里。
> 原对话：Codex 任务 `01a23ed1-4a50-72e1-8193-6729422f7967`（「你的 Agent 插件里面它支持一些技能……」）。
> 同类计划写法参照 [2026-11-20-npm-publish-and-auto-update.md](2026-11-20-npm-publish-and-auto-update.md)。

## 目标

把第三方技能整包装进共享技能库，让 Agent 按需安装；Provider 的模型可以声明自己要用的技能，Agent 在真正用这个模型时才去装，并在生成前先读技能说明。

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
- 当前还没有作者清单仓库；先交付 schema 和示例，默认清单 URL 留空，用内置两条 GitHub 源兜底。仓库建好后在设置里填 URL 即可。
- `local` 相对路径不作为 v1 的 Provider 引用方式；本地技能继续走现有“按目录导入”界面。
- `npx skills` 固定在 `1.10.0`；Node 低于 22.20 或 npx 失败时自动使用内置下载器。

## 当前实现对照（2026-12-04，已完成）

| 计划项 | 现状 | 证据 |
| --- | --- | --- |
| 作者技能清单 schema / 示例 JSON | 已完成 | [skills-registry.schema.json](D:/Code/Git/mini-canvas/docs/superpowers/skills-registry.schema.json)、[skills-registry.example.json](D:/Code/Git/mini-canvas/docs/superpowers/skills-registry.example.json) |
| 远程清单拉取、缓存、刷新 | 已完成 | [registry.ts](D:/Code/Git/mini-canvas/apps/server/src/skills/registry.ts)：失败回退缓存，离线可用 |
| 共享技能库 `.plume/skills/<key>/` | **部分做了**：目录存在，技能页能列出、挂载、删除 | [agentPaths.ts](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/server/agent/agentPaths.ts:127)、[configShared.ts](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/server/agent/configShared.ts:630) |
| 安装器（npx skills / GitHub tarball / 原子替换 / 元数据） | 已完成 | [installer.ts](D:/Code/Git/mini-canvas/apps/server/src/skills/installer.ts)：三种布局、大小/文件数限制、失败保留旧版本 |
| 内置播种 seedance-2.0 / awesome-seedance | 已完成 | 真实启动实测：seedance 343 个文件、awesome-seedance 40 个文件 |
| `ctx.agent.skillBootstrap(task, opts)` | 已完成 | [agentSkillBootstrap.ts](D:/Code/Git/mini-canvas/packages/engine/canvas-data/src/canvas/agentSkillBootstrap.ts)，随插件卸载按 owner 清理 |
| `agent-skill-bootstrap` 等 KV | 已完成 | [bootstrap.ts](D:/Code/Git/mini-canvas/apps/server/src/skills/bootstrap.ts) |
| `Provider.skillRefs` / `ActionDef.skillRefs` | 已完成 | [types.ts](D:/Code/Git/mini-canvas/apps/server/src/providers/types.ts:141) 和 :321 |
| `[skill:key]` 标记与 `skillHint` | 已完成 | [refs.ts](D:/Code/Git/mini-canvas/apps/server/src/skills/refs.ts)，优先级与去重有单测 |
| MCP `skill_status` / `skill_ensure` | 已完成 | [server.ts](D:/Code/Git/mini-canvas/apps/server/src/mcp/server.ts:827) |
| 设置页：清单状态 / 启动任务 / Provider 引用 | 已完成 | [SkillsPage.vue](D:/Code/Git/mini-canvas/packages/plugins/plugin-agent/src/ui/settings/SkillsPage.vue)，Chrome 实测通过 |
| 新增接口 `/skills/registry`、`/skills/install`、`/skills/refs` | 已完成 | [host.ts](D:/Code/Git/mini-canvas/apps/server/src/skills/host.ts) |

### 验证记录

- 单测：`skills.test.ts` 18 个 + `skillsHost.test.ts` 5 个，全绿。
- 真实服务：`pnpm -C apps/server dev` 启动后，两个内置技能从 GitHub 实际安装成功；
  `/api/agent/skills/status`、`/api/agent/skills/bootstrap`、`/api/skills/refs` 返回正确。
- Chrome：设置 → 智能助手 → 技能，看到技能清单（2 条）、两条启动任务、两条已装技能；
  点「刷新」后清单检查时间更新。

### 遗留

- 远程作者清单仓库还没建，默认 URL 为空，目前只用内置两条。
- `npx` 形式的技能引用暂未实现（会明确报错），GitHub 与 key 两种可用。
- `apps/server` 完整测试套件里有几个与本功能无关的老失败（`agentChatTask` 等），
  已用 `git stash` 对照确认改动前同样失败。

已做的“共享技能库”与计划有一处差别：计划是整包复制进每个 Agent 的 `agent_state/skills/<key>/`；现在的实现是共享库只存一份，Agent 目录里放一个 `SKILL.md` 指路文件加 `link.json`，用 `read_file` 读真实内容。这是后续多 Agent 配置时改的口径。

## 下一步

按计划顺序做：先落清单与安装器，再接 `skillBootstrap` 和 Provider 引用，最后补设置页与文档。动手前先确认计划里的两条假设：

1. 远程清单仓库还没有，默认清单 URL 是否继续留空、只靠内置两条 GitHub 源兜底？
2. `npx skills` 固定在 `1.10.0`，Node 低于 22.20 回退内置下载器，是否按此执行？

