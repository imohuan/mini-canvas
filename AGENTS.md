# AGENTS.md — plume-canvas 项目开工入口

> 本文件是项目入口：说明这是什么、有哪些包、怎么开发、怎么验证、怎么调试。
> 正式文档（给用户和插件作者看）在 `apps/docs/`；开发过程记录（计划、问题、排障）在 `docs/问题整理/`。
> 旧的历史文档归档（`backup/docs-2026-11-03/`）已清理，只剩数据快照；查不到旧设计时以当前源码和正式文档为准。

## 一、这个项目是什么

Plume（羽画，命令行与包名 `plume-canvas`）是一个可扩展的画布应用。画布本身只负责节点、连线、视口和保存；
文本、图片、视频、音频、3D 预览、Agent 对话、插件管理这些功能，都由插件加进来。

技术栈：Vue 3 + TypeScript + Vite + VueFlow。仓库用 pnpm workspace 管理多个包。

## 二、packages 里有什么

依赖方向是单向的：

```
kernel ← canvas-data / vue-render ← canvas-render ← plugins
kernel + canvas-data ← plugin-sdk（薄入口，重导出类型与常用 API）
apps/web、apps/server 装配插件与 Shell；apps/docs 是文档站
```

源码分四层：`apps/`（能启动的产品）、`packages/engine/`（引擎）、`packages/libs/`（库）、`packages/plugins/`（能装能卸的插件）。

| 包 | 作用 |
|---|---|
| `packages/engine/kernel` | 纯插件框架：装载、依赖、事件、作用域回收、注册表。没有画布概念，也不依赖 Vue。 |
| `packages/engine/canvas-data` | 数据层和画布语义：`doc` 数据门面、节点/边、保存、撤销、选中、连接校验、节点注册。 |
| `packages/engine/vue-render` | 渲染基础设施：渲染上下文注入、SlotHost / SettingsHost / SettingsShell、uiCatalog、feedback、层叠常量 `LAYERS`。不含 VueFlow。 |
| `packages/engine/canvas-render` | 画布渲染层：VueFlow 宿主、DOM、节点布局、视口、宿主生命周期（`createPlumeHost` / `mountCanvas`）。 |
| `packages/libs/plugin-sdk` | 给插件作者的薄入口，重导出 kernel 和 canvas-data 的类型与常用 API。 |
| `packages/libs/editor` | 富文本编辑器组件包，供文本节点使用。 |
| `packages/libs/ui-kit` | shadcn-vue 设计系统库：按钮、下拉、弹窗、字体与圆角选项。 |
| `packages/libs/media-thumb` | 媒体缩略图公共库：档位解析、尺寸拟合、引用缓存键与 Object URL 托管（图片 / 视频节点共用）。 |
| `packages/libs/plugin-catalog` | 插件清单构建共享库：server 与 dev 用同一套插件扫描 / 产物解析规则，只依赖 Node 内置模块。 |
| `packages/plugins/*` | 插件库：33 个插件目录，全部接入构建与运行清单；其中 25 个由 `apps/server/src/plugins/builtinPlugins.ts` 归为自带件，`plugin-demo-kit` 是可安装演示件。 |
| `apps/web` | 成品应用：装配插件、路由、外壳和设置面板，开发时用 `pnpm dev` 打开画布。 |
| `apps/server` | 自托管云端：画布与资源存储、静态页面托管、MCP 接口。Agent 后台实现住在 `plugin-agent`，这里只做装配与端口注入。 |
| `apps/docs` | VitePress 文档站（端口 5290）：用户使用指南 + 开发者文档 + 插件解析 + API 参考。 |

前端插件的装配分两条路（别改错地方）：

- **dev**：`apps/web/src/dev-plugins.ts` 直接 import 插件源码（改完热更）；
- **build**：界面包不含插件，全部由 cloud-server 的 `apps/server/src/plugins/builtinPlugins.ts` 清单在启动时装载。

`apps/web/src/assembly.ts` 刻意**不 import 任何 `@plume-canvas/plugin-*`**，不要往那里加插件。

`backup/`、`vendor/` 是历史归档与本机分析用的浅克隆，**不参与构建，也不作为示例**。

## 三、开发流程

默认遵循 Superpowers 流程。没有明确要求时，按下面的顺序做：

1. **先沟通**：需求不清楚时先问，不要猜着写。
2. **写计划**：列出要改哪些文件、怎么验证、有哪些风险。
3. **计划审核**：把计划交给审核（子代理或独立复核），修正后再给用户确认。
4. **用户确认后执行**：小步改、每步验证；发现计划不成立就停下来重新说明。
5. **收尾**：跑相关测试和类型检查，报告改了什么、怎么验证、还有什么风险。

默认**不创建子代理，也不创建分支**。只有用户明确说“用子代理”或“开分支”时才做。
需要子代理审核计划时，可以先用 `collaboration__spawn_agent` 做一次独立复核，复核完即结束，
不要把审核任务扩大成并行开发。

### Bug 修复

先用 `superpowers:systematic-debugging`，不要直接猜着改代码：

1. 读取错误信息并复现问题。
2. 收集日志、测试结果和调用路径等证据。
3. 定位根因，提出一个明确假设。
4. 用最小实验验证假设；失败后提出新假设，不要叠加猜测性的修复。
5. 找到根因后先写失败测试，再修复根因。
6. 运行原问题测试和回归测试，并检查是否还有相同问题。
7. 通过代码审查和独立验证后，再进入收尾。

## 四、浏览器验证

能用真实浏览器验证的行为，优先用浏览器自动化实测，不要凭构建通过就下结论。
使用当前环境可用的浏览器工具（Kettu 浏览器工具 / 已配置的 @Chrome），不要用 Playwright 脚本或坐标点击代替；
工具不可用时，在交付说明里写清「未做浏览器实测」以及已做过的替代验证。

标准流程：

1. 确认浏览器连接可用，绑定后先给会话起名。
2. 打开页面；超时不等于失败，先确认标签页真的开了。
3. 等页面 `load` 后再等 1.5～2.5 秒，SPA 渲染通常比 load 晚。
4. 用语义定位（角色、文字、label）操作；每步之后读回 URL、截图或控制台日志再决定下一步。

### 测试顺序

**先浏览器实测，再决定要不要写 e2e。**

- 能通过真实浏览器验证的行为，优先用浏览器自动化验证。
- 只有需要长期回归、并且浏览器已经验证通过时，才补 e2e 脚本。
- 不要为了“看起来有测试”而写一堆 e2e；也不要用 e2e 代替真实浏览器里的目验。
- 单元测试和类型检查仍按包运行，见下一节。

## 五、验证命令

每个包各自跑测试；根目录没有统一 test 脚本。

```bash
# 引擎与库
pnpm -C packages/engine/kernel test
pnpm -C packages/engine/canvas-data test
pnpm -C packages/engine/vue-render test
pnpm -C packages/engine/canvas-render test
pnpm -C packages/libs/plugin-sdk test
pnpm -C packages/libs/ui-kit test
pnpm -C packages/libs/editor test

# 应用
pnpm -C apps/web test
pnpm -C apps/server test
pnpm -C apps/web typecheck
pnpm -C apps/server typecheck

# 任意插件包
pnpm -C packages/plugins/<插件名> test
pnpm -C packages/plugins/<插件名> typecheck

# 文档站（改文档或改导航/配置后必跑）
node apps/docs/.vitepress/audit.mjs
pnpm -C apps/docs build
```

测试数量和“当前阶段”会变，不要照抄旧数字；以实际输出为准。
全绿才继续。浏览器实测通过后再考虑补 e2e。

## 六、写文档规范（apps/docs）

文档分两种，不要混：

| 文档 | 写在哪里 | 写什么 |
| --- | --- | --- |
| 正式文档 | `apps/docs/`（VitePress 文档站，:5290） | 给用户看的使用指南、给插件作者看的开发文档与 API 参考。功能开发完、行为更新后，用户需要知道的新用法写到这里。 |
| 开发过程文档 | `docs/问题整理/`（不挂 VitePress） | 计划、调研、方案比较、排障记录、迁移说明、临时笔记和历史记录。只给开发者查。 |

正式文档讲「现在怎么用」，开发过程文档讲「当时怎么想、怎么做的」。
功能改了，先更新 `apps/docs` 里的正式文档；需要留过程记录，再写到 `docs/问题整理/`。
不要把临时计划写进 `apps/docs`，也不要只把新功能写在历史文档里却不更新正式文档。

写正式文档前，先读一篇同类文档（使用指南看 `guide/`，案例看 `examples/`，组件看 `plugins/theme-components/`），照着它的结构和口吻写。

### 放哪里、怎么挂进导航

| 文档类型 | 位置 | 挂侧边栏 |
| --- | --- | --- |
| 使用指南（面向用户） | `apps/docs/guide/<名字>.md` | `.vitepress/config.ts` 的 `guideSidebar` 加一行 |
| 案例教程（照抄能跑） | `apps/docs/examples/<编号>-<名字>.md` | `examplesSidebar` 加一行，并在 `examples/recipe-map.md` 加一行 |
| 开发入门 / 概念讲解 | `apps/docs/start/` `intro/` `kernel/` `canvas-data/` `canvas-render/` `theme/` | `devStartSidebar` / `internalsSidebar` 加一行 |
| 后台运维 / 后台插件 | `apps/docs/cloud-server/` | `cloudServerSidebar` 加一行 |
| 组件说明 | `apps/docs/plugins/theme-components/<组件名>.md` | `pluginsSidebar` 对应分组加一行 |
| 单个插件的完整使用说明 | `apps/docs/plugins/<插件名>.md` | `pluginsSidebar` 加一行 |
| 插件能力解析 | `apps/docs/plugins/parsed/<插件>/index.md` + 子页 | **不用改**：构建时扫目录自动生成 |
| API 参考 | `apps/docs/api/`、`api/services/`、`api/server/` | `apiSidebar` 加一行 |
| 开发过程文档（计划、调研、排障） | `docs/问题整理/` | 不挂：只给开发者查 |

侧边栏显示名 = 页面 H1（插件解析页，`parsed`）或 config 里的 `text`；侧边栏条目名 2～10 个字，不换行。

### 页面结构（案例类，照这个骨架写）

1. **H1**：`案例 N · 干什么（一句话）`。编号顺延，不重复。
2. **这个案例能做到什么**：装上后用户**看到什么变化**，先写结果再写步骤。
3. **正文**：完整代码 + 每一步在干什么。代码块要标注文件路径：
   ```ts
   // 文件：my-plugin/src/index.ts
   ```
4. **注意事项**：容易踩的坑、硬性规矩，用列表，一条一个坑。
5. **真实插件参照**：指向仓库里已经这么写的插件路径，方便对照源码。

### 写作规矩

1. **说人话**：短句、常见词。面向「第一次抄代码的人」，不是写给 reviewer。
2. **代码必须真实能跑**：抄仓库现有插件的写法（文件头注明「参照 plugin-xxx」），
   不写想当然的 API。写完在画布里实测一遍再提交。
3. **有流程就画 mermaid**：```` ```mermaid ```` 代码块直接渲染。图讲结构，代码讲动作，不重复。
4. **口吻**：用「你」，直接说「做 X 就写 Y」；不用「我们可以看到」「值得注意的是」。
5. **一个页面讲一件事**：跨主题的用链接跳转，不要把三个功能塞进一页。
6. **改了行为要同步改文档**：文档描述与代码不一致 = 文档是错的，按代码为准改文档；
   反过来发现代码不对，先报给用户再改。

### 写完必须做

1. `pnpm -C apps/docs dev` 起文档站（端口被占就 `--port 529x` 换一个），
   逐项看 H1、代码块、mermaid、锚点、侧边栏入口；
2. 在速查表（`examples/recipe-map.md`）加一行，让「我想做 X」能查到这篇；
3. 与本页相关的其它文档有交叉引用的，检查链接没断；
4. 在仓库根跑 `node apps/docs/.vitepress/audit.mjs`（必须全部通过），再跑 `pnpm -C apps/docs build`。

## 七、怎么调试

### 一键启动完整服务

```powershell
pnpm start
```

`pnpm start`（`scripts/launch-server.mjs`）会依次构建后台、构建前端与插件资源、释放端口、启动 `cloud-server`。
默认端口是 8865，也可以指定：`pnpm start -- --port 8865`。

### 本地调试（端口铁律：只许 5288 + 8865）

本地开发调试**只允许这两个端口**，禁止顺延到 528x/886x 其它号码：

- 前端（vite dev，端口 5288，strictPort 已锁死）：

  ```powershell
  pnpm -C apps/web dev
  ```

- 后台（dev server，端口 8865）：

  ```powershell
  pnpm dev:server
  ```

端口被占时**先把占用的进程关掉再重启**（确认不是别的 Agent 的服务后，
用 `Get-NetTCPConnection -LocalPort <端口>` 找 PID 再 `taskkill /PID <pid> /T /F`），
**不允许换端口**。vite 已配 `strictPort: true`，端口号被占会直接报错而不是后延。
后台 dev 是 tsx 起的，改了 server 源码要重启才能生效。

### 线上调试（模拟用户真实安装）

用发布的 npm 包起服务（模拟用户视角；测试端口可用 887x 段，测完即停）：

```powershell
npx @plume-canvas/server@latest serve -d <数据目录> --port 8873 --no-mcp
```

这只用于验证发布产物，日常开发一律走上面的本地调试命令。

### 插件实时调试

完整说明见 `apps/docs/plugins/hot-reload.md`，动手步骤见 `.codex/skills/hot-reload-debug/SKILL.md`。要点：

- 插件 watch 构建成功后，把产物地址写到 `plugin-watch:<插件名>`；
- watch 进程每 10 秒发一次心跳到 `/api/plugin-presence/heartbeat`；
- 调试页根据心跳显示“监听中 / 构建中 / 构建失败 / 已停止”，心跳超时只标记失联，不自动卸载插件。

要复制一份 watch 脚本，以 `packages/plugins/plugin-bottom-bar/scripts/watch.mjs` 为模板：

```bash
cp packages/plugins/plugin-bottom-bar/scripts/watch.mjs packages/plugins/<你的插件>/scripts/watch.mjs
```

然后把 `BACKEND` 改成你自己的后台端口，或启动时传 `--backend http://127.0.0.1:<端口>`。

## 八、文件操作铁律

1. **修改文件只用编辑工具（Edit / Write / apply_patch）**，不要用 PowerShell / echo 写文件。
2. **每完成一个文件或一组相关修改就 commit**，不要把大量改动堆在工作区。
3. `git checkout` / `git restore` 是危险操作：执行前确认目标文件已提交或已备份。
4. 用户提供的备份文件（如 `* copy.vue`）先提交再使用。
5. 实验失败也要提交或明确回滚，不要留下未提交的实验代码。
6. **临时文件在任务完成后自行清理**：调试脚本（`tmp-*` / `.tmp-*`）、测试日志、
   临时打包或验证目录（如 `.tmp-verify-*`）、临时图片/视频/下载文件，用完就删；
   确实需要保留的产物（例如线上数据备份），要在交付说明里写清路径、内容和原因，
   不要悄悄留在仓库目录里。

## 九、红线

1. **不碰历史归档**：`backup/`、`vendor/`（含 `backup/plume-2026-11-12`、`backup/.mini-canvas-legacy` 等）只读查阅，不修改、不参与构建。
2. **核心节点件禁止改坏**：`packages/plugins/plugin-theme-canvas/src/components/` 下的
   `node/BaseNode.vue`、`node/MovingHandle.vue`、`node/BaseTitle.vue`、`edge/CustomEdge.vue`、
   `edge/ConnectionLine.vue`、`background/DefaultBackground.vue`。
   改这些文件前先读 `apps/docs/plugins/theme-components/` 对应组件说明，并用
   `pnpm -C packages/plugins/plugin-theme-canvas test` 锁住行为。
3. **kernel 不依赖任何 `@plume-canvas/*` 包**，也不 import `.vue`。
4. **写 UI 前先读** `.codex/skills/ui-development/ui-rules.md` 与 `apps/docs/plugins/ui-development.md`，
   颜色、圆角、字号只读 `--ui-*` / `--plume-*` token，不自造。

## 十、找文档

- 正式文档（最新功能与用法）：`apps/docs/`（入口 `apps/docs/index.md`）
- 文档站自己的入口：`apps/docs/AGENTS.md`（哪类文档放哪、常见主题先读哪篇）
- 写文档的详细规范：`apps/docs/.vitepress/WRITING-GUIDE.md`
- 用户使用指南：`apps/docs/guide/`
- 热重载 / 插件调试：`apps/docs/plugins/hot-reload.md`
- 热重载调试技能：`.codex/skills/hot-reload-debug/SKILL.md`（要动手调插件时照着做）
- 插件开发技能：`.codex/skills/plugin-development/SKILL.md`（写新插件、查区域词与服务名时先读）
- UI 开发技能：`.codex/skills/ui-development/SKILL.md`
- 写后台 provider 技能：`.codex/skills/write-provider/SKILL.md`
- 开发过程文档（计划、调研、排障、历史）：`docs/问题整理/`（索引 `docs/问题整理/README.md`）
- 问题整理技能：`.codex/skills/issue-briefing/SKILL.md`
- 示例速查（我想做 X 抄哪个）：`apps/docs/examples/recipe-map.md`
- API 参考：`apps/docs/api/`
