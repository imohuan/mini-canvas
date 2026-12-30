# 安装与启动

## 直接用线上版

打开 <https://plume.up.railway.app/#/>，登录密码是 **`password`**。

线上版是公开演示环境，数据在 Railway 的持久卷 `/data` 里；请不要放隐私内容，部署者会定期清空。

## 本机跑起来（从仓库源码）

需要 Node.js ≥ 20 和 pnpm ≥ 9。

```bash
git clone https://github.com/imohuan/mini-canvas.git
cd mini-canvas
pnpm install
pnpm start
```

`pnpm start` 会构建后台与前端/插件资源，然后启动在 `http://127.0.0.1:8865/`（默认不会自动打开浏览器）。

开发时前后端分开跑：

```bash
pnpm dev:server     # 后台 :8865
pnpm dev            # 画布界面 :5288（热更新）
pnpm dev:docs       # 文档站 :5290
```

本地开发端口固定为 **5288**（前端）和 **8865**（后台）；被占用时先关掉占用进程再重启，不要顺延到别的端口。
仓库开发时后台默认用仓库根的 `.plume/` 当数据目录。

## 用 npm 包启动（不克隆仓库）

服务端已经发到 npm：

```bash
npx @plume-canvas/server@latest serve -d ./.plume --port 8865
```

首次启动会从 npm 拉取画布界面和内置插件。若在公网访问，需要加 `--trusted-host <域名>`，
否则写操作会因来源校验返回 403。

常用命令：

```bash
npx plume-canvas serve            # 前台启动（Ctrl+C 停止）
npx plume-canvas start            # 后台启动，命令立刻返回
npx plume-canvas status           # 看服务在不在、画布地址
npx plume-canvas logs             # 看后台输出
npx plume-canvas stop             # 关掉服务
npx plume-canvas list-tools       # 列出 MCP 暴露的工具
```

## 端口与数据目录

| 项 | 默认值 | 说明 |
| --- | --- | --- |
| 端口 | `8865` | 被占用直接报错，不自动换端口；用 `--port` 显式换 |
| 数据目录 | `~/.plume/` | 用 `-d <目录>` 换；画布、资源、设置、插件和登录密码都落这里 |

数据目录里常见的内容：

```text
.plume/
├── canvases/         画布本体（节点 + 边 + 视口）与画布资源
├── assets/           上传与生成的资产
├── kv/               小数据（设置、快捷键映射）
├── providers/        平台提供方（生成任务执行器）
├── server-plugins/   后台插件目录（丢 .js 进去即生效）
├── plugin-data/      各后台插件的私有存储
├── skills/           Agent 共享技能库
├── auth.json         登录密码（加盐哈希）
├── admin-token       管理令牌（可选，见下）
└── settings.json     后台全局配置
```

## 首次打开：登录密码

第一次打开画布时，页面会请你**设置一个至少 5 位的登录密码**（只有本机回环访问能设置，防止公网抢先设密码）。
之后打开页面输入这个密码即可，登录状态保存在 HttpOnly cookie 里；本机直连时通常会自动登录。

- 部署到公网时，用环境变量 `PLUME_INITIAL_PASSWORD`（至少 5 位）预置初始密码。
- 密码只保存在服务端的数据目录，浏览器不保存明文。
- 登录、退出与改密码在界面的登录面板里操作，详见 [云端与登录](/guide/cloud)。

## 管理令牌（可选）

「能执行代码 / 改画布 / 花钱」的后台写接口还认一枚管理令牌（请求头 `x-admin-token`）。
正常登录后走会话 cookie，不需要手动填；如果你通过旧版方式或特殊反代访问，需要去
**设置 → 集成 → 插件 → 管理令牌** 填一次。令牌来源按优先级是：

1. 环境变量 `PLUME_ADMIN_TOKEN`；
2. `<数据目录>/admin-token`（第一次启动自动生成）；
3. 启动日志里也会打印。

完整规则（来源边界、可信 Host/Origin、审计日志）见 [管理鉴权与请求边界](/cloud-server/admin-auth)。

## 下一步

服务起来后打开 `http://127.0.0.1:8865/`，会先看到 [项目与资产](/guide/projects)。
