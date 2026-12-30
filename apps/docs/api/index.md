# API 总览

这一分类是**纯 API 参考**：只讲**有哪些 API、怎么用**，不铺教学。写代码时按名字查签名和用法。

## 两端都能查

| 端 | 服务 / 能力 | 页面 |
| --- | --- | --- |
| **前端** | `doc` / `save` / `selection` / `slots` / `settings` / `resources` / `view` / `canvas` / `nodeToolbar` / `tools` | [内置服务](/api/services/)（每个一篇：方法签名 + 用法 + 注意事项） |
| **前端** | `ctx` 本体方法、注册场 `ctx.registryOf`、语法糖 | [上下文 ctx](/api/ctx) · [注册场](/api/registry) |
| **前端** | 自省 `ctx.surface()`（看这台画布装了什么） | [自省](/api/self-inspect) |
| **后端** | `ctx.routes` / `ctx.store` / `ctx.jobs` / `ctx.mcp` / `ctx.agent` | [后端总览](/api/server/) |

前后端**共用同一颗内核**：前端插件与后端插件都是"往 `ctx` 上注册"，形状同构。
差别只在 `ctx` 多出的能力段 —— 前端多 `nodes` / `theme` / `commands` / `slots` / `settings`，
后端多 `routes` / `store` / `jobs` / `mcp` / `agent`。

## 服务清单（`ctx.get` 能手到谁）

### 内核自带（纯内核 `new Context()` 也有）

| 名字 | 类型 | 干什么 | 文档 |
| --- | --- | --- | --- |
| `tools` | `ToolRegistry` | 外部能力注册表（文生图 / 图生文…） | [看](/api/services/tools) |

### 画布能力层内置（装上画布上下文就有）

| 名字 | 类型 | 干什么 | 文档 |
| --- | --- | --- | --- |
| `slots` | `SlotRegistry` | 通用 UI 槽容器 | [看](/api/services/slots) |
| `settings` | `SettingsStore` | 配置的单一数据源 | [看](/api/services/settings) |

### 画布基础（装上基础插件就有）

| 名字 | 干什么 | 文档 |
| --- | --- | --- |
| `doc` | 数据那一格只有它：节点 + 边 + 事务 + 撤销 + 快照 + 订阅 | [看](/api/services/doc) |
| `save` | 键值持久化（适配器可插拔：内存 / localStorage / 云端） | [看](/api/services/save) |
| `selection` | 选中集（节点 + 边两桶） | [看](/api/services/selection) |
| `resources` | 资源生命周期（object URL 的登记与回收） | [看](/api/services/resources) |
| `nodeGeometry` | 节点尺寸 / 矩形的唯一读写口 | 见 [服务与注册场现状](/api/services/map) |

### 渲染宿主注入（要 DOM / 要后端才能做）

| 名字 | 干什么 | 文档 |
| --- | --- | --- |
| `view` | 实测尺寸 / 绝对坐标 / 视口 / 唯一取景 `fitTo` | [看](/api/services/view) |
| `canvas` | 画布动作门面：建节点/选中/取景/模式/提示/命令执行 | [看](/api/services/canvas) |
| `canvasBoot` | 启动时序：读画布前换数据源、算构图前等异步初始化 | [看](/api/services/view#异步插件-插件登记-画布统一决定时机) |
| `nodeToolbar` | 节点上下状态栏（辅助服务，不算基础七名） | [看](/api/services/node-toolbar) |

> **旧名字已下线**：`nodeStore` / `edgeStore` / `graph` / `history` 合并成了 `doc`；
> `nodeLayout` / `viewport` / `command` / `nodeFactory` / `nodeRegistry` / `themeRegistry` /
> `settingsPersist` / `auto-save` / `pluginManager` 也都不再是服务名。写进 `inject` 会让插件永远停在 PENDING。
> 完整对照表与 `notify` 等服务见 [服务与注册场现状](/api/services/map)（当前代码的单一对照表）。

## 服务与注册场现状

**基础服务共 8 个**（另有渲染层辅助服务 `nodeToolbar`）：`ctx.injectedServices()` 列出宿主与基础插件放进服务表的 8 个名字（`doc` / `save` / `selection` / `resources` / `nodeGeometry` / `view` / `canvas` / `canvasBoot`，加上 `nodeToolbar` 共 9 个）。
`tools` 是内核内置，`slots` / `settings` 由画布能力层内置，它们不在 `injectedServices()` 数组里，但 `ctx.get('tools' | 'slots' | 'settings')` / `ctx.hasService(...)` 仍然可用。
默认主题额外提供 `notify`（右下角通知，可选 `ctx.tryGet('notify')`，与 `canvas.notify` 画布浮字不是一回事）。
每个旧名字（`nodeLayout` / `viewport` / `tip` / `nodeFactory` / `command` / `nodeRegistry` / `themeRegistry` / `settingsPersist` / `auto-save` / `pluginManager`）现在用什么替代，逐条列在 [服务与注册场现状](/api/services/map)。

### 注册场清单（`ctx.registryOf` 能放到哪）

生产注册场共 11 个：

| 种类 | 装什么 | 谁在放（真实例子） |
| --- | --- | --- |
| `command` | 命令 | 删除 / 对齐 / 复制 |
| `node/shell` | 节点壳组件 | 主题装配 |
| `node/region` | 往某节点某区域挂组件 | 状态栏覆盖层 |
| `node/bar` | 底栏动作与结果写入器（`appliers/<kind>`） | 下载 / 旋转 / 删除 |
| `selection/region` | 往多选框挂组件 | 加入资产库、引用到 Agent |
| `ui` | 设计系统组件目录 | 按钮 / 下拉 / 滑块 |
| `capability` | 组件能力包 | `node` / `zoom` / `selection` |
| `tool` | 模型可调用工具（function calling） | AI 工具插件 |
| `clipboard/copy` / `clipboard/paste` | 剪贴板处理器 | 复制 / 粘贴 |
| `media/creator` | 媒体创建器 | 图片 / 视频 / 音频 |

已删除：`node/type`、`node/creator`、`setting`、`theme`、`slot`；`node/bar-applier` 已并进 `node/bar` 的 `appliers/<kind>` 键。
注册场的完整方法（add / list / top / wrap / resolve / subscribe…）见 [注册场](/api/registry)。

## 语法糖（落点是对应注册场）

| 短写法 | 落点种类 | 干什么 |
| --- | --- | --- |
| `ctx.nodes.register(def)` | 真实容器（`doc` 类型表 + 展示容器；不写已删的 `node/type` / `node/creator`） | 注册一个节点类型（数据 + 展示 + 建节点，一次搞定） |
| `ctx.nodes.attach(type, req)` | `node/region` | 往某节点的某区域挂组件 |
| `ctx.selectionRegion.attach(req)` | `selection/region` | 往多选框挂组件 |
| `ctx.theme.register(slot, comp)` | 真实容器 `ThemeRegistry`（`theme` 场已删） | 往主题槽叠组件 |
| `ctx.commands.register(def)` | `command` | 注册命令 |
| `ctx.slots.register(slot, req)` | 真实容器 `SlotRegistry`（`slot` 场已删） | 往通用 UI 槽叠组件 |
| `ctx.settings` | 真实容器 `SettingsStore`（`setting` 场已删） | 读 / 订阅配置 |
| `ctx.tools` | （`tools` 服务） | 注册 / 调用外部能力 |

节点类型的完整字段见 [注册节点类型](/canvas-data/node-types)。

## 命令

```ts
ctx.commands.register({
  id: 'my:clear',
  title: '清空',
  keys: ['mod+shift+k'],                        // 可选快捷键
  group: '编辑',                                 // 可选分组
  when: () => ctx.get('selection').size > 0,     // 可选：不满足就不给执行
  run: () => ctx.get('doc').removeNodes([...ctx.get('selection').ids]),
})
```

执行与枚举走 `ctx.get('canvas').runCommand / listCommands`。菜单项、快捷键、按钮最后都指向这条命令。

## 常查索引

| 查什么 | 页面 |
| --- | --- |
| 建/改/删节点，事务与撤销 | [`doc`](/api/services/doc) |
| 注册节点类型全字段 | [`ctx.nodes.register`](/canvas-data/node-types) |
| 存取键值、换存储后端 | [`save`](/api/services/save) |
| 选中了哪些节点 | [`selection`](/api/services/selection) |
| 注册/执行命令、快捷键 | [`canvas`](/api/services/canvas) |
| 往画布叠浮层 UI | [`slots`](/api/services/slots) |
| 配置读写与订阅 | [`settings`](/api/services/settings) |
| 注册生成工具（AI 可调） | [`tools`](/api/services/tools) |
| 实测节点尺寸 / 控制视口 / 取景 | [`view`](/api/services/view) |
| 上下文全部方法 | [`ctx`](/api/ctx) |
| 注册场全部方法 | [注册场](/api/registry) |
| 自省 `ctx.surface()` | [自省](/api/self-inspect) |

## 后端：五个能力段

| 能力 | 一句话 | 页面 |
| --- | --- | --- |
| `ctx.routes` | 后台加一个接口 = 装一个插件 | [routes](/api/server/routes) |
| `ctx.store` | 插件私有持久化（一个插件一个命名空间，卸载即清） | [store](/api/server/store) |
| `ctx.jobs` | 定时 / 延时任务 / 事件订阅 | [jobs](/api/server/jobs) |
| `ctx.mcp` | 给 AI 加一个可调用的工具 | [mcp](/api/server/mcp) |
| `ctx.agent` | 拦截 / 改写一次对话轮次 | [agent](/api/server/agent) |

## 想看真实数据

上面是"这套系统能有什么"。想知道**你这台画布现在实际有什么** → [活快照](/plugins/live)（读 `ctx.surface()`）。
