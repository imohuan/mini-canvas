# @plume-canvas/docs

plume-canvas 的**正式文档站**（VitePress，:5290）。分成六个分区：

1. **使用指南**（`guide/`）—— 给使用者：安装、项目与资产、画布操作、节点、生成、Agent、插件管理、设置、云端与登录。
2. **开发文档**（`start/`、`intro/`、`kernel/`、`canvas-data/`、`canvas-render/`、`theme/`）—— 给插件与内核开发者：
   本地环境、极简实战、核心概念、各层深入。
3. **示例**（`examples/`）—— 10 个可照抄的插件案例（`01-…` 到 `10-…`，带完整上下文与逐行注释）与速查表。
4. **插件**（`plugins/`）—— 插件总览、活快照、核心插件、前后端对接插件、默认主题组件与自动生成的插件解析。
5. **后台**（`cloud-server/`）—— cloud-server 运维：快速上手、部署、管理鉴权、平台配置、内置服务、后台插件与热装热卸。
6. **API**（`api/`）—— 纯 API 参考：`ctx`、注册场、自省、前端服务（`api/services/`）、后端能力（`api/server/`）。

## 跑起来

```bash
pnpm -C apps/docs dev      # 本地预览（:5290）
pnpm -C apps/docs build    # 打静态站
pnpm -C apps/docs preview  # 预览静态站（:5291）
node apps/docs/.vitepress/audit.mjs   # 在仓库根目录跑文档审计（内链 / 孤儿页 / 占位 / 示例头 / H1）
```

## 怎么加东西

| 想做什么 | 去哪改 |
| --- | --- |
| 写一篇使用指南 | 在 `guide/` 新建 .md，并改 `.vitepress/config.ts` 的 `guideSidebar` |
| 写一篇开发文档 | 在 `start/` 等对应目录新建 .md，并改对应 sidebar（`devStartSidebar` / `internalsSidebar`） |
| 写一篇案例教程 | 在 `examples/` 新建 `NN-<名字>.md`，并改 `examplesSidebar` 与 `examples/recipe-map.md` |
| 写一个插件的完整说明 | 在 `plugins/` 新建 .md，并改 `pluginsSidebar` |
| 写后台运维 / 后台插件文档 | 在 `cloud-server/` 新建 .md，并改 `cloudServerSidebar` |
| 写 API 参考 | 前端服务放 `api/services/`，后端能力放 `api/server/`，并改 `apiSidebar` |
| 让某个插件出现在总览表 | 该插件的 package.json 里声明 plume.title/description + builtin 或 installable |
| 给某个内置服务写文档 | 在 `api/services/` 新建 `<服务名>.md`，按 API 两节结构（一句话定位 + 用法表 + 注意事项）写 |
| 让文档能内联预览某个组件 | `.vitepress/theme/preview-registry.ts` 加一条 |
| 更新活快照的真实数据 | 在跑着画布应用的页面点「重新采集」，用它覆盖 `public/surface-snapshot.json` |
| 调站点外观/导航 | `.vitepress/config.ts` 与 `.vitepress/theme/styles.css` |

## 目录

```
apps/docs/
├── index.md                     首页（使用指南 + 开发者文档双入口）
├── guide/                       使用指南（面向使用者）
├── start/                       开发入门（本地环境 / 极简实战）
├── intro/                       核心概念
├── kernel/ canvas-data/ canvas-render/ theme/   各层深入
├── cloud-server/                cloud-server 运维与后台插件
├── examples/                    示例（01..10 + 速查表）
├── plugins/                     插件总览 / 活快照 / 核心插件 / 组件 / parsed/
├── api/                         API 参考（index / ctx / registry / self-inspect / services/ / server/）
├── public/
│   ├── guide/screenshots/       使用指南配图（来自 docs/screenshots/）
│   ├── surface-snapshot.json    真实采集的自省快照
│   └── examples/                各服务/示例文档的配套源码
└── .vitepress/
    ├── config.ts                站点配置与侧边栏
    ├── audit.mjs                文档审计脚本
    ├── data/                    构建期数据加载器（插件列表 / 插件解析索引）
    └── theme/                   主题、预览组件与文档组件
```

## 文档专用组件

- `<SurfaceReport/>`：**活快照**。调 `window.PlumeUI.getContext().surface()`
  或后台接口，把当前画布的注册情况画成表格。
- `<PluginCapabilityTable/>`：按插件 `package.json` 的声明列出全部插件。
- `<ComponentPreview/>` `<ComponentPreviewFrame/>`：在页面里跑真实组件 / 嵌整页。

## 活快照的数据从哪来

优先读组件 prop 给的 `url`（后台/MCP 把 `surface()` 转成 JSON 下发）；
没有 `url` 时退回读同源运行中的应用。两条路都读不到时退回内置的 `public/surface-snapshot.json`。

## 两个预览组件的区别

- ComponentPreview：内联跑一个组件，要求它能单独渲染。
- ComponentPreviewFrame：用 iframe 嵌一个整页，适合必须完整宿主才能跑的界面。
