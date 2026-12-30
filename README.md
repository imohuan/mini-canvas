# Plume 羽画

> 可扩展的 AI 画布：画布只负责节点、连线、视口和保存，文本、图片、视频、音频、3D、Agent 对话、插件管理都由插件加进来。

[文档](https://imohuan.github.io/mini-canvas/) · [源码](https://github.com/imohuan/mini-canvas) · [问题反馈](https://github.com/imohuan/mini-canvas/issues)

| 项目地址 | 地址 |
| --- | --- |
| 在线应用 | <https://plume.up.railway.app/#/>（登录密码 `admin`） |
| Railway 控制台 | <https://railway.com/dashboard> |
| 文档站 | <https://imohuan.github.io/mini-canvas/> |
| 代码仓库 | <https://github.com/imohuan/mini-canvas> |

## 这个项目能做什么

把一张画布当成工作台：从左侧拖出图片、视频、音频、文本或可视化节点，连上线表示「把这张图交给那个模型」；底栏选择平台和参数后下单，产物自动落回节点，继续作为下一轮的输入。生成任务、素材库、历史记录、云端同步和 Agent 对话都在这张画布上完成。

- **节点即素材**：图片、视频、音频、3D 预览、文本都能当节点摆放、连线、组合。
- **插件即功能**：33 个插件包（其中 25 个随服务自带），节点、状态栏、右键菜单、设置页、后台接口和 Agent 工具都能独立装卸。
- **平台即配置**：生成平台放在 `providers/*.js` 里，装好插件或丢一个文件就能出现在底栏，不用改前端。
- **前后端同构**：插件用同一套 `export const name / inject / apply` 写，前端管界面、后台管接口与任务。

## 案例

下面都是仓库里真实存在的插件和页面，装好后能看到同样的效果。截图位于 `docs/screenshots/`。

![项目列表](docs/screenshots/01-projects.png)

*项目列表：新建项目、左侧工具入口，打开应用直接进入这里。*

![画布工作流](docs/screenshots/02-canvas.png)

*画布工作流：提示词、参考图、生成结果、宫格切分和音频节点用连线串成一条生成链，节点底栏选平台和参数。*

![插件管理](docs/screenshots/04-plugins.png)

*插件管理：列出市场、已装和本机插件，标注来源、版本和「含后台」，可直接安装与卸载。*

![设置面板](docs/screenshots/03-settings.png)

*设置面板：主题、快捷键、平台、插件、连接、画布交互和开发调试都在这里。*

![启动加载页](docs/screenshots/05-loading.png)

*启动页：品牌标记、分步文案和不确定进度条；首次启动下载插件时会提示可能久一点。*

| 案例 | 能看到什么 | 对应插件 / 文档 |
| --- | --- | --- |
| 图片工作流 | 图片节点、裁剪、旋转、对比、宫格切分，产物落到画布资源库 | `plugin-node-image`、`plugin-node-rotate`、`plugin-node-image-compare`、`plugin-image-grid-split` |
| 视频剪辑 | 视频节点顶栏的剪辑、裁剪、转音频、下载，结果回到画布 | `plugin-node-video` |
| 音频工具 | 音频分轨与视频翻译，一次生成多条轨道或字幕节点 | [`plugin-seed-audio-tools`](https://github.com/imohuan/mini-canvas/tree/main/packages/plugins/plugin-seed-audio-tools) |
| Agent 对话 | 在文本节点里提问，回复边生成边写进节点，可取消、可续查 | `plugin-agent` |
| 插件管理 | 列出全部插件、按来源显示、从 npm 安装与卸载 | `plugin-manager` |
| 可视化节点 | 在节点里写 HTML/JS，把界面当生成结果的容器 | `plugin-node-ui` |
| 后台平台 | 平台自带参数、模型开关、调用记录、价格估算 | [`平台配置`](https://imohuan.github.io/mini-canvas/cloud-server/provider-settings) |

### 一张画布上的完整流程

1. 拖出文本节点写提示词，拖出图片节点当参考图，用连线把两者接起来。
2. 选中生成节点，在底栏选平台、模型和参数；参考图会沿入边自动收集。
3. 下单后节点显示 `running` 和实时进度，产物落进画布资源库，节点上写 `resourceId` 与 `url`。
4. 生成结果可以继续做宫格切分、旋转、对比，或接给视频、音频节点做下一步。

## 快速开始

### 直接用线上版

打开 <https://plume.up.railway.app/#/>，登录密码是 **`admin`**。

线上版是公开演示环境，数据在 Railway 的持久卷 `/data` 里；请不要放隐私内容，部署者会定期清空。

### 本机跑起来

需要 Node.js ≥ 20 和 pnpm ≥ 9。

```bash
git clone https://github.com/imohuan/mini-canvas.git
cd mini-canvas
pnpm install
pnpm start
```

`pnpm start` 会构建后台与插件资源，然后启动在 `http://127.0.0.1:8865/`。开发时前后端分开跑：

```bash
pnpm dev:server     # 后台 :8865
pnpm dev            # 画布界面 :5288
pnpm dev:docs       # 文档站 :5290
```

更多环境说明见[本地开发环境](https://imohuan.github.io/mini-canvas/start/dev-setup)。

### 用 npm 包启动

服务端已经发到 npm，不需要克隆仓库：

```bash
npx @plume-canvas/server@latest serve -d ./.plume --port 8865
```

首次启动会从 npm 拉取画布界面和内置插件。若在公网访问，需要加 `--trusted-host <域名>`，否则写操作会因来源校验返回 403。

## 部署到 Railway

Railway 上的服务名是 `mini-canvas`，公开地址 <https://plume.up.railway.app/>（登录密码 `admin`），数据卷挂在 `/data`。
仓库根目录的 `Dockerfile` 就是线上使用的镜像：它只安装 npm 上的服务端包，首次启动时再拉取界面与插件。

### 一键部署（推荐）

Railway 支持直接从 GitHub 仓库部署。点下面的按钮或在 Dashboard 里选择 `New Project → Deploy from GitHub repo`，选中 `imohuan/mini-canvas` 即可；Railway 会自动识别根目录的 `Dockerfile`。

```text
https://railway.com/new/github?repo=imohuan/mini-canvas
```

部署前确认三件事：

1. **Dockerfile 的版本号**：`ARG PLUME_VERSION` 必须等于要上线的 npm 版本（当前 `0.1.40`）。版本号不变时 Docker 会复用旧层，容器里仍是旧版本。
2. **持久卷**：挂载路径必须是 `/data`，与 `-d /data` 对应。不挂卷的话，每次重新部署都会清空画布和设置。
3. **环境变量**：至少设置 `PLUME_INITIAL_PASSWORD`（首次启动时用来设置登录密码）；`PORT` 留空时 Railway 会注入，Dockerfile 已按 `${PORT:-8865}` 处理。

镜像里已经装了 `ffmpeg` / `ffprobe`，视频裁剪、剪辑和抽音轨靠它工作；不装的话这些按钮会退化成只改画面范围。

### 命令行部署与重新部署

已经用 Railway CLI 登录并关联项目后，常用命令如下：

```bash
railway login                 # 浏览器授权
railway link                  # 选择项目 adequate-laughter / production / mini-canvas
railway up --detach           # 从当前目录上传并按 Dockerfile 重建
railway redeploy --from-source --yes   # 用 GitHub 最新提交重新部署
railway logs                  # 看启动日志
railway status                # 看服务、卷、域名
```

只改了 `Dockerfile` 或环境变量时，`railway up` 和 `railway redeploy --from-source` 都会触发重新构建。

### 一条命令部署

仓库里的 `scripts/deploy-railway.mjs` 把上面的检查串起来：先确认 `Dockerfile` 里的版本在 npm 上真实存在，再执行部署。

```bash
node scripts/deploy-railway.mjs                 # 普通重新部署，保留数据
node scripts/deploy-railway.mjs --from-source   # 用 GitHub 最新提交部署
node scripts/deploy-railway.mjs --fresh --backup railway-backup   # 备份后清空数据、从零开始
node scripts/deploy-railway.mjs --dry-run       # 只打印要执行的命令
```

`--fresh` 会删掉旧数据卷、新建一个空卷挂到 `/data`，然后重新部署。全程约两分钟，完成后打开站点会重新要求设置登录密码。

### 清空数据、从零开始

数据全在 Railway 的卷里。想彻底清空（画布、设置、插件、登录密码全部重置），删除旧卷再挂一个新卷即可：

```bash
node scripts/deploy-railway.mjs --fresh --backup railway-backup
```

手工操作时要注意顺序：先 `railway volume detach`，再删旧卷、建新卷；否则服务会在挂载新卷的瞬间重新启动并写入初始化数据。

新卷是空的，服务启动后会重新生成 `auth.json`、`canvases/`、`plugins/` 等目录，`PLUME_INITIAL_PASSWORD` 会重新生效。删除卷之前，可以先备份关键文件：

```bash
railway volume files --volume <卷ID> download /settings.json ./backup/settings.json
railway volume files --volume <卷ID> download /canvases ./backup/canvases
```

### 发布新版本后让线上更新

线上容器装的是 npm 包，不是仓库源码。让新代码真正上线要走三步：

```bash
# 1. 提升 apps/server/package.json 的 version 并发布
pnpm -C apps/server publish --no-git-checks

# 2. 把 Dockerfile 里的 ARG PLUME_VERSION 改成新版本号
# 3. 提交并推送，Railway 自动部署（或手动 railway redeploy --from-source）
git add Dockerfile && git commit -m "chore(release): bump PLUME_VERSION" && git push
```

详细的排障与原理见[部署到 Railway](https://imohuan.github.io/mini-canvas/cloud-server/deploy-railway)。

## 项目结构

```text
apps/
├── web/          成品画布应用（Vue 3 + Vite + VueFlow）
├── server/       自托管后台（画布/资源存储、插件、MCP、Agent 装配）
└── docs/         VitePress 文档站
packages/
├── engine/       kernel / canvas-data / canvas-render / vue-render
├── libs/         plugin-sdk / editor / ui-kit / media-thumb / plugin-catalog
└── plugins/      33 个插件包（节点、工具、主题、Agent、插件管理）
```

依赖方向是单向的：`kernel ← canvas-data ← canvas-render ← plugins`。

哪些插件算「自带」只由 `apps/server/src/plugins/builtinPlugins.ts` 里的清单决定（共 25 个），
插件自己的 `package.json` 不写 `plume.builtin`；共享的缩略图逻辑在 `packages/libs/media-thumb`，
server 与 dev 的插件清单构建规则统一在 `packages/libs/plugin-catalog`。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `pnpm install` | 安装全部工作区依赖 |
| `pnpm start` | 构建并启动完整服务（:8865） |
| `pnpm dev` / `pnpm dev:server` | 前端 :5288 / 后台 :8865 分开调试 |
| `pnpm dev:docs` | 文档站 :5290 |
| `pnpm -C apps/web test` | 画布应用测试 |
| `pnpm -C apps/server test` | 后台测试 |
| `pnpm -C packages/plugins/<插件名> test` | 单个插件测试 |
| `pnpm -C apps/web typecheck` | 画布应用类型检查 |

端口固定为 5288（前端）和 8865（后台），不要顺延到其它端口。

## 写第一个插件

最完整的入门是[极简实战：前后端一起写一个插件](https://imohuan.github.io/mini-canvas/start/quickstart-fullstack)。一个插件至少三个文件：

```ts
// 文件：packages/plugins/plugin-hello/src/index.ts
import type { Context, PluginModule } from '@plume-canvas/plugin-sdk'

export const name = 'hello'
export const inject: string[] = []

export function apply(ctx: Context): void {
  ctx.commands.register('hello:ping', () => console.log('pong'))
}

export const helloPlugin: PluginModule = { name, inject, apply }
```

配套的 `package.json` 用 `plume.installable: true` 声明成可安装件，`plume.web.entry` 指向构建产物。完整目录与注册表用法见[插件开发技能](https://github.com/imohuan/mini-canvas/tree/main/.codex/skills/plugin-development)和[插件文档](https://imohuan.github.io/mini-canvas/plugins/)。

## 文档

正式文档在 `apps/docs/`，构建后发布到 GitHub Pages：<https://imohuan.github.io/mini-canvas/>

| 想了解 | 入口 |
| --- | --- |
| 这是什么、能干什么 | [开始](https://imohuan.github.io/mini-canvas/start/about) |
| 30 分钟写出第一个插件 | [极简实战](https://imohuan.github.io/mini-canvas/start/quickstart-fullstack) |
| 我想做 X，抄哪个案例 | [示例速查](https://imohuan.github.io/mini-canvas/examples/recipe-map) |
| 插件清单与每个插件注册了什么 | [插件](https://imohuan.github.io/mini-canvas/plugins/) |
| 服务、注册场、API 签名 | [API 参考](https://imohuan.github.io/mini-canvas/api/) |
| 平台 provider 怎么写 | [平台配置](https://imohuan.github.io/mini-canvas/cloud-server/provider-settings) |
| 部署到 Railway | [部署到 Railway](https://imohuan.github.io/mini-canvas/cloud-server/deploy-railway) |

## 技术栈

Vue 3 · TypeScript · Vite · VueFlow · pnpm workspace · Hono · VitePress

## License

仓库暂未声明开源许可证。使用、分发或商用前请先联系作者。
