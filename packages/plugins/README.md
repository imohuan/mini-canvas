# 插件目录（packages/plugins）

每个子目录是一个可独立构建、测试、安装的插件包（`@plume-canvas/plugin-*`）。
完整教程在文档站：`apps/docs/plugins/`（总览与核心插件）、`apps/docs/examples/`（照抄案例）；
动手写插件先读 `.codex/skills/plugin-development/SKILL.md`。

> 当前目录里的旧内容（v2 时期的 `setup(ctx)` / `ctx.nodes.register` 写法）已过时，一律以下面列出的当前源码与正式文档为准。

## 插件包长什么样

```text
packages/plugins/plugin-my-thing/
  package.json          # name、plume 元信息（title/description/pluginName/web.entry/server.entry…）
  tsconfig.json
  vite.config.ts        # 前端 UMD 产物（host 共享全局 external，必须声明）
  src/
    index.ts            # export const name / inject / Config（可选） / apply(ctx, config)
    *.vue               # 节点内容、顶栏/底栏/设置页等区域组件
    server.ts           # 可选：后台半（单文件、零第三方依赖）
  README.md
```

- `package.json` 的 `plume.pluginName` 必须和 `src/index.ts` 的 `export const name` 一致。
- dev 下插件源码在 `apps/web/src/dev-plugins.ts` 里直接 import（改完热更）；
  build 下的内置清单在 `apps/server/src/plugins/builtinPlugins.ts`，不要把插件 import 进 `apps/web/src/assembly.ts`。
- 前端产物必须把共享运行时（`vue`、`@vue-flow/core`、`@plume-canvas/kernel`、`@plume-canvas/plugin-sdk`、
  `@plume-canvas/canvas-data`、`@plume-canvas/canvas-render`、`@plume-canvas/ui-kit`）标成 external，
  并映射到 `apps/web/src/sharedGlobals.ts` 暴露的宿主全局；否则会出现双实例/状态分裂。

## 当前样板

| 想抄什么 | 看哪个插件 |
| --- | --- |
| 最小节点插件 | `plugin-node-text` |
| 节点 + 媒体操作 + 命令 | `plugin-node-image`、`plugin-node-video`、`plugin-node-audio` |
| 顶栏插槽 + 设置页 + 直连第三方 API | `plugin-seed-audio-tools` |
| 带后台半（路由 / MCP / 后台文件） | `plugin-node-ui`（`src/server.ts`） |
| 主题与组件库 | `plugin-theme-canvas`、`plugin-theme-components` |
| 插件管理 / 热重载 | `plugin-manager`、`plugin-hot-reload` |

## 插件归属与清单

- 仓库现有 33 个插件目录，全部接入 dev 清单与运行清单；没有未接入的实验包。
- 插件是不是「自带件」只由项目的 `apps/server/src/plugins/builtinPlugins.ts` 决定，
  不在插件 `package.json` 里写 `plume.builtin`；`plume.installable: true` 才表示可从清单 / 市场装卸。
- 前端清单（dev 的 `apps/web/catalogPlugin.mjs` 与后台 `apps/server/src/plugins/catalog.ts`）都调用
  `packages/libs/plugin-catalog` 里的同一个构建函数，不要在两处各写一套扫描规则。

## 常用命令

```bash
pnpm -C packages/plugins/<插件名> test
pnpm -C packages/plugins/<插件名> typecheck
pnpm -C packages/plugins/<插件名> build
```

新增/修改插件前同时检查：`pnpm -C apps/web test`、`pnpm -C apps/server test`（装配与清单元数据有契约测试）。
