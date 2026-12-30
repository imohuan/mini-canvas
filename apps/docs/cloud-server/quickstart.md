# 快速上手：起服务到第一个请求

**一句话定位**：这篇带你把后台跑起来，并亲手发出去第一个请求 —— 看着 JSON 从命令行弹回来，你就知道「后台真的在干活」了。它属于 cloud-server 组，读懂它再去看别的篇。

## 这篇能让你做什么

按下面的步骤走完，你会得到：

- 一个正在运行的后台服务（网页画布 + HTTP 接口都在里面）；
- 用 curl 发出去的第一个请求，收到 JSON 回答；
- 一张「常用接口速查表」，后面写插件时随手翻。

## 具体做法

### 第 1 步 · 起服务

在仓库根目录执行（PowerShell）：

```bash
pnpm -C apps/server serve                  # ① 仓库里开发用这条
```

如果你不是在仓库里，而是把工具装成了 npm 包，等价命令是：

```bash
npx plume-canvas serve                # ② npm 包形态，一样的效果
```

服务启动后会打印类似这样的一段（真实输出里的端口、路径以你机器为准）：

```text
  plume-canvas 已启动

  画布   http://127.0.0.1:8865/
  数据   <数据根目录>
  MCP    http://127.0.0.1:8865/mcp
```

- ① `serve` 脚本跑的是 `node ./dist/cli.js serve`（见 `apps/server/package.json` 的 scripts 段），先把仓库跑起来。
- ② `plume-canvas` 是这个包对外发布的命令名（package.json 的 bin 段），两种形态行为完全一致。

### 第 2 步 · 认识启动日志里的三行

| 日志里写的 | 是什么 | 你现在要做的 |
| --- | --- | --- |
| `画布   http://127.0.0.1:8865/` | 托管好的网页画布 | 浏览器打开就能用 |
| `数据   <数据根目录>` | 画布、资源、插件数据落盘的地方 | 看一眼位置，以后排查数据问题用 |
| `MCP    http://127.0.0.1:8865/mcp` | 给 AI 客户端用的 MCP 接口 | 不用 AI 时可以先不管 |

两个最常用的启动参数（完整表见总览页）：

| 参数 | 缺省值 | 干什么 |
| --- | --- | --- |
| `-p, --port` | `8865` | 监听端口；被占用时直接报错，并提示你用 `stop` 关掉旧服务 |
| `-d, --dir` | `~/.plume/` | 数据根目录，画布 / 资源 / 插件数据都落在它下面；固定在用户主目录，不跟启动目录走 |

比如想换个数据目录：

```bash
npx plume-canvas serve -d D:/my-canvas-data --no-open
```

默认不自动打开浏览器；想启动后自动打开加 `--open`，写脚本 / CI 时不用管。

### 第 3 步 · 发出第一个请求

```bash
curl http://127.0.0.1:8865/api/actions
```

你会收到一段 JSON（节选，真实内容取决于你装了哪些平台提供方）：

```json
{
  "ok": true,
  "version": 123456789,
  "changed": true,
  "actions": [ ... ]
}
```

- `ok: true` 表示请求成功；`actions` 是当前所有可用「动作」的清单（前端菜单的数据源就是它）。请求走的是内置路由 `GET /api/actions`，实现在 `apps/server/src/routes/actions.ts`。

### 第 4 步（可选）· 让第一个「插件路由」跑起来

先写一个最小的后台插件，放在数据根下的 `plugins/<插件目录>/` 里（规则见 [后台插件系统](/cloud-server/server-plugins)）。后台半由 `package.json` 的 `plume.server.entry` 声明：

```json
// 文件：<数据根>/plugins/demo/package.json
// 插件目录清单：告诉加载器后台入口在哪
{
  "name": "plugin-demo",
  "version": "0.0.0",
  "type": "module",
  "plume": {
    "pluginName": "demo",
    "web": { "entry": "dist/web.js" },
    "server": { "entry": "dist/server.js" }
  }
}
```

```js
// 文件：<数据根>/plugins/demo/dist/server.js
// 自包含单文件后台入口：导出 name 与 apply(ctx)
export const name = 'demo'
export function apply(ctx) {
  ctx.routes.get('/api/demo/hello', (c) => c.json({ ok: true }))
}
```

然后重启服务，再发：

```bash
curl http://127.0.0.1:8865/api/demo/hello
```

收到 `{ "ok": true }` 就说明后台插件系统的全链路你已经打通了。

### 第 5 步（可选）· 看 MCP 暴露了什么工具

```bash
npx plume-canvas list-tools
```

它会**不启服务**、直接打印 MCP 暴露的工具清单（一条一行）。配置 AI 客户端前，先用它看看后台给 AI 开了哪些能力。

## 常用接口速查

| 接口 | 干什么 |
| --- | --- |
| `GET /health` | 健康检查，永远回 `{ "ok": true }` |
| `GET /api/actions` | 动作清单（前端菜单的数据源） |
| `GET /api/kv/:type/:key` | 设置 / 快捷键这类小数据 |
| `GET /api/canvases/:id` | 画布本体（节点 + 边） |
| `GET /api/jobs/active` | 查某节点当前有没有任务在跑 |
| `GET /api/history` | 生成历史（分页） |
| `GET /api/assets` | 资产目录 |
| `GET /api/agent/config` | Agent 全局配置 |
| `GET /api/npm-plugins/installed` | 已安装的 NPM 插件记录（装配过的后台插件也会在 `serverPluginsLoaded` 里） |
| `GET /plugin-manifest.json` | 外部前端插件清单 |
| `GET /plugin-catalog.json` | 插件管理清单（含插件包与后台入口信息） |
| `ALL /mcp` | MCP 接口（给 AI 客户端连） |

## 不想占着终端：后台起服务

```bash
npx plume-canvas start     # 后台起，命令立刻返回
npx plume-canvas stop      # 关掉（serve 前台起的也能关）
npx plume-canvas restart   # 先关再后台起
npx plume-canvas status    # 服务在不在、画布地址、pid
npx plume-canvas logs      # 后台运行的输出（默认最后 40 行，-n 改行数）
```

两个命令跑的是同一个服务，只有「占不占终端」不同：

| 命令 | 终端 | 什么时候用 |
| --- | --- | --- |
| `serve` | 一直占着，Ctrl+C 停止 | 想盯着日志、边改边看 |
| `start` | 命令结束就还给你 | 起好就走，之后 `stop` 关 |

后台模式的状态记在 `<数据根>/server-state.json`，输出写在 `<数据根>/server.log`。

## 源码出处

| 这篇里的说法 | 真实文件 | 真实行为 |
| --- | --- | --- |
| `pnpm serve` 跑 cli.js | `apps/server/package.json` | `"serve": "node ./dist/cli.js serve"` |
| `npx plume-canvas serve` | 同上 bin 段 | `"bin": { "plume-canvas": "./dist/cli.js" }` |
| 端口被占用直接报错 | `apps/server/src/cli.ts`（`portBusyMessage`） | 报错最后给出 `stop` / `status` / `--force` 三条出路 |
| `start` 后台启动 / `stop` 关闭 | `apps/server/src/cli.ts` + `serviceControl.ts` | 状态记在 `<数据根>/server-state.json`，日志写 `<数据根>/server.log` |
| 仓库里后台起、停（npm 包形态的包装） | `apps/server/package.json` | `start:bg` / `stop` / `status` / `logs` 四条脚本，直接转给 `dist/cli.js` |
| `-d` 数据根、启动日志打印访问地址与数据落点 | `cli.ts` `main()` | 解析参数 → 起 `createCloudServer` → 逐行打印 `info.url` 与 `srv.paths.*` |
| `list-tools` 子命令 | `cli.ts` `parseArgs()` | 不启服务，直接 `listTools()` 打印 MCP 工具名与描述后退出 |
| `GET /api/actions` | `apps/server/src/routes/actions.ts` | 返回 `{ ok, version, changed, actions }`，`actions` 来自 ProviderRegistry |
| `GET /health` | `apps/server/src/plugins/builtin/health.ts` | 内置插件注册的最简路由，固定 `{ ok: true }` |
| 插件的 `/api/demo/hello` | 你自己写的 `plugins/demo/dist/server.js` | 加载器读 `package.json` 的 `plume.server.entry`，插件在 `apply` 里 `ctx.routes.get(...)` 注册，见 [routes 接口](/api/server/routes) |

## 常见坑

1. **端口 8865 被占用**：服务不会换端口，直接报错退出。报错最后写着三条出路：`npx plume-canvas status` 看是谁占着、`npx plume-canvas stop` 关掉自己之前起的服务、`npx plume-canvas stop --force` 强制结束占用端口的别的程序。想换端口就用 `-p <端口>` 显式指定。
2. **页面打不开画布**：cloud-server 托管的是 `apps/web` 的**构建产物**。没构建过时页面会提示，先跑 `pnpm -C apps/web build`（或直接 `pnpm start`，它会连资源一起构建）再重启服务。
3. **curl 打插件路由返回 404**：插件还没装（或只装了前端半）。它不是内置路由 —— 装上后台半后立刻能用（热装即时生效，不用重启）。
4. **Windows 下 curl 报错**：PowerShell 里用 `curl.exe` 指真实 curl（PowerShell 的 `curl` 是 `Invoke-WebRequest` 的别名，参数不兼容）。
5. **`--open` / `--no-open`**：默认不自动打开浏览器；`--open` 才打开，`--no-open` 是保留给旧脚本的默认行为。
