# 后台服务

**一句话定位**：cloud-server 是 plume-canvas 的**自托管后台** —— 一个 Node 进程，
同时做四件事：托管画布界面、存画布数据、跑 MCP 接口（给 AI 用）、**跑后台插件**。

它最像什么？像一台**家用路由器**：机器本身只管转发和存转发规则，功能（翻墙、去广告、加速）
靠装插件扩展。cloud-server 本体只提供「路由 / 存储 / 定时 / MCP / Agent」五个插座，
你写的后台插件往插座上插，就多出一块能力。

## 它管什么、不管什么

| 它管的 | 它不管的 |
| --- | --- |
| 画布数据存取（节点/边/视口/资源） | 画布**怎么画**（那是前端 canvas-render 的事） |
| 生成任务下单 / 查单 / 撤单 | 生成任务**怎么执行**（那是 providers 平台提供方的事） |
| Agent 对话轮次、会话、目标 | 对话 UI（前端 plugin-agent 的事） |
| MCP 接口（AI 读写画布的唯一通道） | 前端插件（浏览器里那套 `ctx` 与本包无关） |
| **后台插件**的装载与运行 | |

> 前后端是两套插件系统：前端插件跑在浏览器（用 `@plume-canvas/plugin-sdk` 的 `ctx`），
> 后台插件跑在这个 Node 进程（用同一套内核，但 `ctx` 上多出 routes/store/jobs/mcp/agent 五个段）。
> 内核是同一颗 —— 这就是「写法一致、两边通用」的原因。

## 怎么跑起来

```bash
# 仓库里开发态（先构建 dist 再起服务；等价 npx plume-canvas serve）
pnpm -C apps/server serve                 # 起服务（等价 npx plume-canvas serve）

# 或装成 npm 包用
npx plume-canvas serve --port 8865    # 起在 8865
npx plume-canvas list-tools           # 列出 MCP 暴露的工具
```

`serve` 会在前台一直占着终端。想让它跑在后台，换成 `start`：

```bash
npx plume-canvas start     # 后台启动，命令立刻返回
npx plume-canvas status    # 服务在不在、画布地址、pid
npx plume-canvas logs      # 后台启动的输出
npx plume-canvas stop      # 关掉（serve 起的也能关）
npx plume-canvas restart   # 先关再后台起，改完配置常用
```

启动后：

```
http://127.0.0.1:8865/        画布界面（托管 ui 产物）
http://127.0.0.1:8865/mcp     MCP 接口（配置给 AI 客户端）
```

常用 CLI 选项（完整见 `plume-canvas --help`）：

| 选项 | 缺省 | 干什么 |
| --- | --- | --- |
| `-p, --port` | 8865 | 端口；被占用直接报错，并提示用 `stop` 关掉旧服务 |
| `-d, --dir` | `~/.plume/` | 数据根目录（画布/资源/插件数据都落这）；默认固定在用户主目录，可用 `-d` 指定（仓库开发脚本 `pnpm dev:server` 用仓库根 `.plume/`） |
| `--host` | `127.0.0.1` | 监听地址；默认只本机可访问 |
| `--plugins <目录>` | `<数据根>/plugins` + 随包 `assets/plugins` | 显式指定插件目录（给定时只从这个目录解析插件） |
| `--providers <目录>` | `<数据根>/providers` | 平台提供方目录（生成任务执行器投递箱） |
| `--no-mcp` | （默认开 MCP） | 不提供 MCP 接口 |
| `--no-admin-auth` | （默认开鉴权） | 关闭管理令牌与来源边界；必须同时设 `PLUME_ALLOW_INSECURE=1`，只用于本机临时调试 |
| `--open` / `--no-open` | （默认不开浏览器） | `--open` 启动后自动打开浏览器；`--no-open` 是默认行为，保留给旧脚本 |

## 本组文档怎么读

| 想干什么 | 看哪篇 |
| --- | --- |
| 跑起来、发第一个请求 | [快速上手](/cloud-server/quickstart) |
| 把服务发布到公网（Railway 免费档） | [部署到 Railway](/cloud-server/deploy-railway) |
| 写一个后台插件（五种能力段总览） | [后台插件系统](/cloud-server/server-plugins) |
| 给后台加一个 HTTP 接口 | [routes](/api/server/routes) |
| 插件存自己的数据 | [store](/api/server/store) |
| 每隔几分钟做点什么 | [jobs](/api/server/jobs) |
| 给 AI 加一个可调用工具 | [mcp](/api/server/mcp) |
| 拦截/改写 AI 对话轮次 | [agent](/api/server/agent) |
| 不重启就装/卸插件、从 NPM 装 | [热装热卸](/cloud-server/hot-load) |
| 管理令牌、来源边界、审计日志（谁能改后台） | [管理鉴权与请求边界](/cloud-server/admin-auth) |
| 内置服务与磁盘上存了什么 | [内置服务与存储布局](/cloud-server/builtin-services) |

## 两个核心事实（先记住，后面每篇都在用）

1. **后台新增一个接口 = 装一个插件。** 插件在 `apply` 里写
   `ctx.routes.get('/api/x', handler)`，卸载时这条路由自动消失。
2. **插件注册的一切随卸载自动回收** —— 路由、中间件、私有存储、定时器、MCP 工具，
   全挂在插件自己的作用域上。你写插件时不用手写任何清理代码（和前端同一颗内核保证的）。

源码位置：`apps/server/src/`。插件系统实现在 `src/serverFramework/`，
五种能力段各一个文件（routes.ts / store.ts / jobs.ts / mcp.ts / agent.ts）。
