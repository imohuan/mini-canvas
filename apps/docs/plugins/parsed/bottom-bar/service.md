# 服务

> 插件：底部状态栏 bottom-bar · [返回总览](/plugins/parsed/bottom-bar/)

**一句话**：本插件上架两个服务 —— `nodeBar` 管"有哪些动作、谁写得回结果"，`nodeTask` 管"跑一次任务、取消、判断能不能取消"。

## 怎么拿

```ts
// 组件里一律用 ctx.get（根 ctx 没有服务代理，别直访 ctx.nodeBar）
const bar = ctx.get('nodeBar')
bar.list({ type: 'image' })                              // 这个节点类型有哪些动作
ctx.get('canvas').runBarAction(nodeId, actionId, input)  // 跑动作（公开入口）
ctx.get('canvas').cancelBarAction(nodeId)                // 取消（公开入口）
```

> 插件 `apply` 内可直访 `ctx.nodeBar`（服务解析 Proxy 只存在于插件作用域）。

## 服务一：`nodeBar`（`NodeBarService`）

**只读面**（读不落场，无所谓归谁）：

| 方法 | 签名 | 说明 |
| --- | --- | --- |
| `list` | `list(filter?: { type?: string }): BarAction[]` | 列出适用于某节点类型的动作（按 `order` 跨键升序） |
| `get` | `get(id: string): BarAction \| undefined` | 按 id 查一条动作（不走 `list().find`） |
| `applierOf` | `applierOf(kind: string): BarApplier \| undefined` | 查某类型的写入器 |
| `state` | `state(nodeId: string): NodeRunState` | 读节点当前运行态（不改写） |

**写入面**（给**别的插件**用；条目归**传入的 scope**）：

| 方法 | 签名 | 说明 |
| --- | --- | --- |
| `register` | `register(scope: PluginScope, action: BarAction): void` | 注册一条动作（业务插件的唯一注册口） |
| `registerApplier` | `registerApplier(scope: PluginScope, kind: string, fn: BarApplier): void` | 注册结果写入器 |
| `publishTools` | `publishTools(scope: PluginScope, opts: PublishToolActionsOptions): () => void` | 把 `ctx.tools` 里某类工具自动发布成底栏动作 |

> **为什么写入面要收 scope**：本服务是共享单实例，`this.ctx` 恒为 bottom-bar 的 scope。若直接用 `this.ctx` 落场，别人的动作会挂在 bottom-bar 名下 —— 那家插件卸载时摘不掉自己的动作（留一条指向已死插件的 `run`）。传调用方自己的 ctx 落场，卸载才会自动回收。

## 服务二：`nodeTask`（`NodeTaskService`）

| 方法 | 签名 | 说明 |
| --- | --- | --- |
| `run` | `run(nodeId, actionId, input?): Promise<...>` | 提交一次任务；返回动作的最终结果（找不到动作时返回 `{ ok: false, error }`） |
| `cancel` | `cancel(nodeId: string): Promise<boolean>` | 按节点上记着的 `runState.taskId` 请求取消；没有可取消通道时返回 `false` |
| `cancelByNodeTaskId` | `cancelByNodeTaskId(nodeId: string): Promise<boolean>` | 旧调用名，等价于 `cancel(nodeId)` |
| `canCancel` | `canCancel(nodeId: string): boolean` | 当前任务能不能取消（先看节点 `runState.canCancel`，没有该字段时回落查动作声明） |

`run` 的 `input` 形状：`{ prompts?: ToolPromptSegment[]; values?: Record<string, unknown>; resources?: ToolResource[] }`。

`prompts` 是提示词的分段数组：`[{ type: 'tag', value: '<资源 id>' }, { type: 'prompt', value: '文字' }]`。
标签只记资源 id，名称与地址去 `resources[]` 里按同一个 `id` 查；顺序就是输入框里的顺序。

`resources[]` 里的每一项都带 `id` / `kind` / `name`（可再带 `url` 或 `value`）。
其中 `name` 用的是**引用名**（类型 + 数组位置，如 `图片1`），与提示词里的 `@图片1` 一一对应 ——
算法见[引用名怎么算](/plugins/parsed/bottom-bar/index#引用名怎么算)。

> 前端不保存"正在跑"的句柄，也不在本服务里轮询。刷新 / 换标签页后的任务续查由 `plugin-cloud-client` 的全局 `jobsWatcher` 统一对账；取消则只需节点上记着的 `taskId`。

## 一个真实调用

```ts
// 位置：底栏组件里 —— 用户点了某个动作
const bar = ctx.get('nodeBar')
const action = bar.get('image.rotate')
await ctx.get('canvas').runBarAction(nodeId, 'image.rotate', {})
```

## 注意事项

1. **`run` 返回的是"最终结果"**：调用方不必再去读节点 data。
2. **取消按节点上记着的 `taskId` 走**：`cancel` 先把节点写成「已取消」，再优先调动作声明的 `onCancel`；动作表里查不到（如内部动作）但有 `canCancel` 标记时，直接请后台 `/api/jobs/:id/cancel`。
3. **`canCancel` 只看节点数据**：刷新后动作清单还没到的那一小会儿，也不会把一条能取消的任务误判成不能取消。

> `nodeTask` 是 bottom-bar 插件自己上架的执行器，不算基础服务。别的插件跑动作统一走
> `ctx.get('canvas').runBarAction(...)` / `cancelBarAction(...)`；底栏自己的组件仍可直接用内部服务名。
