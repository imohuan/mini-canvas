# Agent 技能库：装一次，所有 Agent 共用

> 使用视角的快速说明见 [Agent 对话](/guide/agent#技能库)；本篇是技能库的完整规则与插件开发写法。

**一句话**：Agent 技能不再塞进插件包里。技能装在数据根的共享库 `<数据根>/skills/<技能名>/`，
哪个 Agent 要用，就给它建一条真实目录链接；新增技能只改远程清单，不用重新发布插件。

## 一、装上后你会看到

打开「设置 → 集成 → 智能助手 → 选中 Agent → 技能」，页面分四块：

| 区块 | 你能做什么 |
| --- | --- |
| 技能清单 | 看远程清单来源、上次检查时间；改地址、点「保存并刷新」 |
| 启动任务 | 看 Agent 首次启动要装哪些技能；失败有原因，能重试或移除 |
| 全部技能状态 | 看每个技能是 `ready / installing / failed / missing`；手动安装 |
| 模型引用的技能 | 看哪些 Provider / 模型声明了 `skillRefs` 或 `[skill:key]` |

默认带两条技能：`seedance-2.0`（Seedance 全量包）和 `awesome-seedance`（按类型拆的案例包）。
首次启动自动装到共享库，并挂给当前 Agent。

## 二、整个流程

```mermaid
flowchart LR
  A[远程清单<br>plume-canvas-skills] -->|启动/刷新| B[plugin-agent 安装器]
  B -->|下载/校验| C[共享库<br>.plume/skills/key]
  C -->|目录链接 junction/symlink| D[Agent 目录<br>agent_state/skills/key]
  D --> E[Agent 读根 SKILL.md<br>按说明使用子技能]
```

1. `plugin-agent` 启动时拉远程清单；联网失败用上次缓存，首次没缓存就只用内置两条，不会卡启动。
2. 用户点安装、启动任务、或模型用到带 `skillRefs` 的 Provider 时，才真正下载。
3. 下载先写临时目录，校验通过后原子替换；失败保留旧版本。
4. 共享库只存一份。挂给 Agent 时建立真实目录链接：Windows 是 junction（等同 `mklink /J`），
   Linux / macOS 是目录软链接。透过链接能读到整包里的 `SKILL.md`、子目录和二进制文件。

## 三、东西放在哪

| 内容 | 位置 |
| --- | --- |
| 清单规则（JSON Schema） | [skills-registry.schema.json](https://raw.githubusercontent.com/imohuan/mini-canvas/main/packages/plugins/plugin-agent/schemas/skills-registry.schema.json)，仓库路径 `packages/plugins/plugin-agent/schemas/` |
| 清单示例 | 同目录的 [skills-registry.example.json](https://raw.githubusercontent.com/imohuan/mini-canvas/main/packages/plugins/plugin-agent/schemas/skills-registry.example.json) |
| 远程清单（真正加技能的地方） | <https://raw.githubusercontent.com/imohuan/plume-canvas-skills/main/skills-registry.json> |
| 技能数据仓库 | <https://github.com/imohuan/plume-canvas-skills> |
| 本机共享技能库 | `C:\Users\Administrator\.plume\skills\<技能名>\` |
| 本机共享技能元数据 | `C:\Users\Administrator\.plume\skills\.meta\<技能名>.json` |
| Agent 挂载目录 | `C:\Users\Administrator\.plume\agent\plume-canvas\agents\<agentId>\agent_state\skills\<技能名>\` |
| 实施计划（过程记录） | `docs/superpowers/plans/2026-12-04-agent-skill-registry-and-provider-skill-refs.md` |

`packages/plugins/plugin-agent/schemas/` 里的两个文件会随 npm 包一起发布，
unpkg 上也能直接取：`https://unpkg.com/@plume-canvas/plugin-agent@latest/schemas/skills-registry.schema.json`。

检查挂载是不是真实链接：

```powershell
Get-Item C:\Users\Administrator\.plume\agent\plume-canvas\agents\canvas-agent\agent_state\skills\seedance-2_0 |
  Format-List FullName,LinkType,Target
```

`LinkType` 应该是 `Junction`，`Target` 指向共享库目录。目录名里的 `.` 会写成 `_`
（例如 `seedance-2.0` → `seedance-2_0`），这是 Agent SDK 的目录名规则。

## 四、怎么新增一个技能

不需要改 `plugin-agent`，也不需要发 npm。去 `imohuan/plume-canvas-skills` 改
`skills-registry.json`：

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-06T00:00:00.000Z",
  "skills": {
    "my-skill": {
      "title": "我的技能",
      "description": "根目录有 SKILL.md，整包安装。",
      "license": "MIT",
      "homepage": "https://github.com/owner/repo",
      "source": {
        "kind": "git",
        "repo": "owner/repo",
        "ref": "main",
        "layout": { "mode": "whole-repo" }
      }
    }
  }
}
```

三种 `layout.mode`：

| 模式 | 用在什么时候 |
| --- | --- |
| `whole-repo` | 仓库根目录就是技能包：根 `SKILL.md` + 附属文件/子目录都保留 |
| `children` | 仓库某个目录下每个子文件夹都是一个子技能；安装后自动生成根 `SKILL.md` 索引 |
| `subdir` | 只取仓库某个目录，把它当成技能包根目录 |

规则记三条就够：

1. `key` 只能用小写字母、数字、点、下划线、连字符，最长 64 位；它就是共享库目录名。
2. 清单里写 `repo: "owner/name"`，不要写完整 GitHub URL；完整 URL 只允许出现在 Provider 引用里。
3. 清单不执行脚本。`kind: "git"` 走 GitHub tarball 下载器，`kind: "npm"` 装 npm 包。

## 五、让 Agent 启动时自动装

插件可以在 `apply(ctx)` 里登记启动任务。先看三种写法：

```ts
// 文件：packages/plugins/my-plugin/src/index.ts
export function apply(ctx) {
  // 写法 1：引用远程清单里的技能。首选。
  ctx.agent.skillBootstrap(
    { id: 'my-plugin/docs', ref: { key: 'my-skill', optional: true } },
    { order: 100 },
  )

  // 写法 2：不走清单，直接装一个 GitHub 仓库。
  // 这里只取仓库里的 agents/skills/writer 目录当技能根。
  ctx.agent.skillBootstrap({
    id: 'my-plugin/github-skill',
    ref: {
      github: {
        repo: 'owner/skill-repo',
        ref: 'main',
        layout: { mode: 'subdir', root: 'agents/skills/writer' },
      },
      key: 'writer',
      optional: true,
    },
  })

  // 写法 3：用 npx skills 装。只认这条固定命令。
  ctx.agent.skillBootstrap({
    id: 'my-plugin/npm-skill',
    ref: { npx: 'npx -y skills add owner/repo', key: 'writer', optional: true },
  })
}
```

### `skillBootstrap(task, opts?)` 参数

| 参数 | 必填 | 意思 |
| --- | --- | --- |
| `task.id` | 是 | 任务名。同一个插件里要唯一；写两次同名就是替换旧任务 |
| `task.ref` | 是 | 要装哪个技能。三种写法见下一张表 |
| `task.optional` | 否 | `true` = 安装失败不影响 Agent 启动，只记失败原因 |
| `task.owner` | 不要写 | 程序自动填插件名；插件卸载时用它回收自己登记的任务 |
| `opts.order` | 否 | 安装排队顺序，数字小的先装。不写就是 `100` |

### `task.ref` 的三种写法

| 写法 | 字段 | 用在什么时候 |
| --- | --- | --- |
| `{ key }` | `key`：清单里的技能名 | 首选。技能集中放在远程清单，以后不用改插件就能升级 |
| `{ github }` | `repo`：`owner/repo`；`ref`：分支或 tag，默认 `main`；`layout.mode`：`whole-repo` / `subdir` / `children`；`layout.root`：仓库内目录；`key`：本机技能目录名，省略时取仓库名 | 仓库还没进清单，或想精确指定某个目录 |
| `{ npx }` | `npx`：必须是 `npx -y skills add owner/repo` 或 `npx -y skills add npm包名`；`key`：必须给一个合法目录名 | 兼容 `skills` CLI 发布的技能包 |

行为记三条：

1. 任务写进宿主 KV `agent-skill-bootstrap`。同一个 `owner + id` 再次登记就是覆盖。
2. 插件卸载时，它登记的任务自动移除，不残留。
3. 新登记会立刻排队安装；已装好的跳过，失败的原地记状态，可重试。

## 六、让模型按需用技能

Provider 的技能引用写在 **provider 文件**里。先给完整示例：

```js
// 文件：<数据根>/providers/my-platform.js
const provider = {
  id: 'my-platform',
  title: '我的平台',
  // 轻量标记：老 Provider 不改结构也能写。界面显示时会自动去掉这个标记。
  description: '示例平台 [skill:my-platform-guide]',
  // 平台级兜底引用：只有动作里没写引用时才生效
  skillRefs: [{ key: 'my-platform-guide', optional: true }],
  actions: [
    {
      id: 'my-platform:video',
      title: '视频生成',
      // 推荐写在动作上：Agent 真正用这个模型时才安装
      skillRefs: [{ key: 'seedance-2.0', optional: true }],
      needsPrompt: true,
      nodeTypes: ['video'],
    },
    {
      id: 'my-platform:writer',
      title: '文案改写',
      // 不走清单，直接取 GitHub 仓库里的一个目录
      skillRefs: [{
        github: {
          repo: 'owner/skill-repo',
          ref: 'main',
          layout: { mode: 'subdir', root: 'agents/skills/writer' },
        },
        key: 'writer',
        optional: true,
      }],
      needsPrompt: true,
      nodeTypes: ['text'],
    },
    {
      id: 'my-platform:npm-skill',
      title: 'CLI 技能包',
      // 用 npx skills 装。只认这条固定命令，不能写 &&、管道或重定向。
      skillRefs: [{ npx: 'npx -y skills add owner/repo', key: 'writer', optional: true }],
      needsPrompt: true,
      nodeTypes: ['text'],
    },
  ],
}

export default provider
```

### 三个可写位置

| 位置 | 怎么写 | 什么时候用 |
| --- | --- | --- |
| 模型动作 | `actions[].skillRefs` | **推荐**。一个平台常有多个模型，每个模型需要的技能不同；Agent 只用这个模型时才装 |
| 整个平台 | `skillRefs`（与 `id` 同级） | 这个平台所有模型都要同一套技能时的兜底。动作里写了引用就忽略平台级 |
| 说明文本 | `description` / `fields[].description` 里写 `[skill:key]` | 老 Provider 不想改结构。只能引用清单里的 `key` |

如果多处都写了，生效顺序是：**动作 `skillRefs` → 动作 `description` 标记 → 参数 `description` 标记 → 平台 `skillRefs` → 平台 `description` 标记**。
找到第一处就停止，后面不再合并。`[skill:key]` 标记会自动从界面文案里去掉。

### 三种 Provider 来源都能用

| 来源 | 文件位置 | 技能引用写法 |
| --- | --- | --- |
| 数据目录 | `<数据根>/providers/*.js` | 用上面的示例代码 |
| 插件自带 | `<插件目录>/providers/*.js`（或 `package.json` 的 `plume.providers`） | 同上；插件卸载后平台消失 |
| 随包自带 | 安装目录里的 `providers/*.js` | 同上；升级服务时文件会被补回 |

### 模型看到什么、做什么

1. Agent 在 `generation_actions` 里看到这条动作带技能引用。
2. Agent 先调 MCP 工具 `skill_ensure` 安装或确认技能已就绪。
3. Agent 读共享库里的根 `SKILL.md`，按里面的说明使用子技能。
4. 用户明确说「这次不用技能」时可以跳过，不会强制安装。

## 七、接口与 MCP 工具

| 名称 | 用途 |
| --- | --- |
| `GET /api/agent/skills/registry` / `POST /api/agent/skills/registry/refresh` | 读/刷新远程清单 |
| `POST /api/agent/skills/install` | 按 key 安装 |
| `GET /api/agent/skills/status` / `/bootstrap` / `/shared` | 状态 / 启动任务 / 共享库 |
| `GET /api/skills/refs` | 模型声明的技能引用 |
| MCP `skill_status({ key? })` | 查已装、缺失、失败、来源 |
| MCP `skill_ensure({ key?, ref? })` | 按需安装或返回已有路径 |

这些接口都由 `plugin-agent` 自己注册（`ctx.routes.adopt()`）。`apps/server` 只给数据目录、
KV 和 Provider 只读清单。所以技能功能出问题，只需要更新 `plugin-agent`，不用重发 server。

## 八、注意事项

1. **技能文件只有一份**。删 Agent 目录里的链接只是取消挂载；要删真实文件，去设置页的共享技能库删。
2. **启动任务挂的是“当前 Agent”**。换到新 Agent 配置后不会自动补挂，去技能页手动挂。
3. **用户删掉的启动任务不会回来**。内置任务有一次性 `seeded` 标记。
4. **离线不影响启动**。清单拉取失败用缓存；首次没缓存就只用内置两条。
5. **旧版指路目录会自动迁移**。以前用 `SKILL.md + link.json` 模拟链接，现在会迁移成
   真实目录链接。

## 九、深入阅读

- 完整实施计划、单测与实测记录：[2026-12-04-agent-skill-registry-and-provider-skill-refs.md](https://github.com/imohuan/mini-canvas/blob/main/docs/superpowers/plans/2026-12-04-agent-skill-registry-and-provider-skill-refs.md)
- Agent 插件整体怎么对接后台：[Agent 插件](/plugins/agent)
