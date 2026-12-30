# 云端与登录

plume-canvas 由 cloud-server 提供后台：它同时托管画布界面、存画布与资源、跑生成任务与 MCP，并运行后台插件。
前端通过 `plugin-cloud-client` 连上后台；由 cloud-server 托管界面时默认同源，不用配地址。

## 登录

- 第一次打开页面会请你**创建登录密码**（至少 5 位）；只有本机回环访问能设置，防止公网抢先设密码。
- 之后打开页面输入密码登录；登录成功后后台发 30 天有效的 HttpOnly 会话 cookie，浏览器不保存明文。
- 本机直连时通常自动登录，不用每次输密码。
- 部署到公网时，在部署平台设置环境变量 `PLUME_INITIAL_PASSWORD`（至少 5 位）作为初始密码。
- 退出登录、修改密码在登录面板 / 账号入口操作；修改密码后旧密码立即作废。

## 数据与同步

cloud-client 插件负责把画布接进后台：

- **存档同步**：打开画布时从云端恢复节点、边和视口；后台（例如 AI）改了画布，前端通过 `/api/kv/events`（SSE）实时跟随合并。
- **首次上云迁移**：本地资源会先把字节搬到云端资源目录，再换成服务器 URL。
- **动作清单**：从 `/api/actions` 拉取平台动作，后台加了平台，底栏自动多出按钮。
- **生成任务**：下单、查进度、取消都走 `/api/jobs`；历史走 `/api/history`。
- **存储后端**：`save` 服务的画布与资源适配器指向云端，刷新和落盘都走云。

## 配置云端地址

如果界面不是由 cloud-server 同源托管（比如你单独打开一个静态界面，或想连另一台后台）：

打开 **设置 → 集成 → 连接 → 云端**：

| 配置项 | 说明 |
| --- | --- |
| 服务地址 | cloud-server 的根地址（例如 `http://127.0.0.1:8865`）；留空 = 与画布同源 |
| 清单兜底轮询 (ms) | 后台平台清单多久兜底问一次，默认 8000；正常情况下靠实时通道推送，轮询只是保底 |

服务地址只接受 `http://` / `https://` 绝对地址，填了脏值会当同源处理。

## 自托管

```bash
# 仓库里开发态
pnpm start                                  # 构建并启动在 :8865
# 或 npm 包形态
npx @plume-canvas/server@latest serve -d ./.plume --port 8865
```

- 数据目录默认 `~/.plume/`，用 `-d` 指定；画布、资源、设置、插件、技能都在里面。
- 公网访问要加 `--trusted-host <域名>`（或环境变量 `PLUME_TRUSTED_HOSTS`），否则写操作会被来源校验挡下（403）。
- 本地开发用 `pnpm dev`（:5288）连 `pnpm dev:server`（:8865）时，后台会放行 `http://localhost:5288` 这个来源。
- 管理令牌、来源边界、审计日志的完整规则见 [管理鉴权与请求边界](/cloud-server/admin-auth)。

## 部署到 Railway

仓库根目录的 `Dockerfile` 就是线上镜像：只安装 npm 上的服务端包，首次启动再拉界面与插件。
部署前确认三件事：

1. `Dockerfile` 里的 `ARG PLUME_VERSION` 等于要上线的 npm 版本；
2. 持久卷挂载到 `/data`，与 `-d /data` 对应；
3. 环境变量设置 `PLUME_INITIAL_PASSWORD`。

常用命令（Railway CLI）：`railway login`、`railway link`、`railway up --detach`、`railway logs`、`railway status`；
仓库里的 `scripts/deploy-railway.mjs` 把版本检查、部署、备份与 `--fresh` 清空数据串了起来。
完整步骤与排障见 [部署到 Railway](/cloud-server/deploy-railway)。

## 平台与后端

- 生成平台配置、模型开关、调用记录见 [平台配置](/cloud-server/provider-settings)。
- 后台插件（routes / store / jobs / mcp / agent）见 [后台插件系统](/cloud-server/server-plugins) 与 [后端 API](/api/server/)。
- 前端 Cloud Client 插件的接口与开发说明见 [Cloud Client 插件](/plugins/cloud-client)。

## 下一步

回到 [使用指南](/guide/) 或去 [开发文档](/start/)。
