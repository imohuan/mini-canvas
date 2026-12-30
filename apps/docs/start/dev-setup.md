# 本地开发环境

5 分钟把仓库跑起来。跑通之后再去 [极简实战](/start/quickstart-fullstack) 写插件。

## 前置要求

| 工具 | 版本 | 检查 |
| --- | --- | --- |
| Node.js | ≥ 20 | `node -v` |
| pnpm | ≥ 9 | `pnpm -v` |

## 装依赖、起服务

```bash
pnpm install                                  # 仓库根目录执行一次
pnpm start                                    # 构建后台 + 前端/插件资源，启动在 :8865
```

`pnpm start` 会先构建后台与前端/插件资源，然后启动 cloud-server（默认 `http://127.0.0.1:8865/`，
不会自动弹浏览器）。开发时前后端可以分开跑：

```bash
pnpm dev:server     # 后台 :8865（tsx 直接跑源码，数据目录 .plume/，放行 :5288 来源）
pnpm dev            # 前端热更新 :5288（vite，/api 代理到 :8865）
```

本地调试端口铁律：**前端只许 5288、后台只许 8865**，被占用时先关掉占用进程再重启，不要顺延端口。

### 放行开发页来源

后台默认只信任自己的来源（`:8865`）。用 :5288 打开开发页时，写操作（保存 / 删除）需要带上
`--trusted-origin http://localhost:5288`，否则返回 `403 请求来源不受信任`。`pnpm dev:server`
已经带了这条参数；手工起服务时可以这样写：

```bash
pnpm -C apps/server serve --trusted-origin http://localhost:5288
```

启动日志会打印「额外 Origin:」，可以据此确认有没有写进去。换成别的开发端口时，把这条改成对应地址，
或设环境变量 `PLUME_TRUSTED_ORIGINS`。注意 `pnpm -C apps/server serve` 跑的是构建后的 `dist/cli.js`，
改过后台代码需要先 `pnpm -C apps/server build`，或直接用 `pnpm dev:server`。

### 端口被占用

端口被占用时 CLI **直接报错**，不会偷偷换成 8866（换端口会让页面、代理、脚本全对不上）。
报错最后会告诉你下一步怎么做：

```bash
npx plume-canvas status          # 先看是谁占着这个端口
npx plume-canvas stop            # 关掉之前起的 plume-canvas
npx plume-canvas stop --force    # 占用者是别的程序时才用（会结束那个进程）
```

想换端口：`npx plume-canvas serve -p 8866`（只用于发布产物验证等场景；日常开发仍固定 5288 / 8865）。

### 不想占着终端：后台起服务

```bash
npx plume-canvas start     # 后台启动，命令立刻返回，终端可以继续用
npx plume-canvas status    # 看它在不在、地址是多少
npx plume-canvas logs      # 看它的输出
npx plume-canvas stop      # 关掉它
```

`serve` 和 `start` 跑的是同一个服务，区别只在：`serve` 在前台占用终端（Ctrl+C 停止），
`start` 在后台运行。两者都能用同一条 `stop` 关掉。

### 数据落在哪

CLI 默认数据根是 `~/.plume/`（用 `-d` 换）；仓库开发脚本 `pnpm dev:server` 把数据放在仓库根的 `.plume/`：

```
.plume/
├── canvases/         画布本体（节点+边+视口）与画布资源
├── assets/           上传与生成的资产
├── settings.json     设置、快捷键映射等小数据（KV 落这里）
├── providers/        平台提供方（生成任务执行器）
├── plugins/          插件目录（一个插件一个子目录，含内置与 NPM 安装的插件）
├── plugin-data/      各后台插件的私有存储
├── skills/           Agent 共享技能库
├── auth.json         登录密码（加盐哈希）
└── admin-token       管理令牌（首次启动自动生成）
```

## 起前端热更新（改画布界面时才需要）

后台托管的是**打好的** ui 产物。要边改边看，另开一个终端：

```bash
pnpm dev                                       # :5288，画布界面热更新
```

`pnpm dev` 会先释放 5288 再起 vite；仓库已在 `apps/web/vite.config.ts` 配好 `/api` 代理指向 :8865。
日常写插件用 :5288 + :8865 这一对就够（dev 下插件由 `apps/web/src/dev-plugins.ts` 静态装配，改源码可热更）。

## 常用命令速查

| 命令 | 干什么 |
| --- | --- |
| `pnpm start` | 构建资源并启动完整服务（:8865） |
| `pnpm dev:server` | 后台开发服务（:8865，数据目录 `.plume/`） |
| `pnpm dev` | 前端热更新（:5288） |
| `pnpm -C apps/docs dev` | 文档站（:5290） |
| `npx plume-canvas list-tools` | 列出 MCP 暴露的工具 |
| `pnpm -C apps/server test` | 后台测试 |
| `pnpm -C apps/web test` | 前端应用测试 |

## 下一步

环境就绪 → [★ 极简实战：前后端一起写一个插件](/start/quickstart-fullstack)。
