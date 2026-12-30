# 开发文档

这条路线带你从零走到能独立写插件。**按顺序读，不要跳** —— 每一步都为下一步铺路。

> 只想用画布、不打算写代码？去 [使用指南](/guide/overview)。

```
① 本地开发环境            （5 分钟，跑起来）
② ★ 极简实战              （30 分钟，动手写出前后端各一个插件）
③ 核心概念                （20 分钟，懂为什么）
④ 深入各层 / 后台服务      （按需查，写到哪里读哪里）
```

| 步骤 | 页面 | 你会获得 |
| --- | --- | --- |
| ① | [本地开发环境](/start/dev-setup) | 一个跑起来的画布 + 后台 |
| ② | [★ 极简实战](/start/quickstart-fullstack) | **亲手写出前后端各一个插件，并连起来工作** |
| ③ | [核心概念](/intro/) → [三层分工](/intro/three-layers) → [七个原语](/intro/plugin-system) → [注册场](/intro/registries) → [生命周期](/intro/lifecycle) | 看懂 ② 里每行代码为什么那么写 |
| ④ | [内核](/kernel/) · [数据层](/canvas-data/) · [渲染层](/canvas-render/) · [主题](/theme/) · [后台服务](/cloud-server/) | 任何一层任何机制的细节 |

> ② 是全站最重要的一篇。写的过程中遇到的每个 API 都有跳转链接，
> 直达 [API 参考](/api/) 对应页 —— 学新技术最有效的方式就是先跑通再理解。

## 插件在哪里装配

| 场景 | 清单在哪 | 说明 |
| --- | --- | --- |
| dev（`pnpm dev` / `pnpm dev:server`） | `apps/web/src/dev-plugins.ts` | `DEV_PLUGIN_REGISTRY` 直接 import 插件源码，改完立刻热更；`kind` 分 `app`（应用级常驻）和 `canvas`（进画布才装） |
| 生产构建 builtin | `apps/server/src/plugins/builtinPlugins.ts` | `BUILTIN_PLUGINS` 定义哪些插件算「自带」，随服务打包进 `assets/plugins` 并由 cloud-server 装载 |
| 生产构建 UI 入口 | `apps/web/src/assembly.ts` | **刻意不 import 任何插件**；dev 分支才动态读 `dev-plugins.ts`，build 分支从 cloud-server 的清单（`remote-plugins.ts`）装载 |
| 可装卸件 | 插件管理页 / 市场 | 通过清单安装，见 [插件管理](/guide/plugins) 与 [热装热卸](/cloud-server/hot-load) |

## 读完入门之后

- 手头有具体任务 → [示例 · 我想做 X](/examples/recipe-map)（按目标查抄法）
- 想查某个 API → [API 参考](/api/)（按名字查签名）
- 想看这台画布装了什么 → [插件分类](/plugins/)（活快照是真数据）
- 想看用户怎么用 → [使用指南](/guide/)
