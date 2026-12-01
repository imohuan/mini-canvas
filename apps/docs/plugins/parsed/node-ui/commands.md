# 命令

> 插件：可视化节点 node-ui · [返回总览](/plugins/parsed/node-ui/)

**一句话**：本插件注册 3 条给 Agent / MCP 调用的命令，外加 2 条选中节点时才生效的快捷键命令，
让"该画什么"、"画好了"、"怎么看"三条路都走得通。

## 命令逐条

| 命令 id | 标题 | payload | 返回 | 干什么 |
| --- | --- | --- | --- | --- |
| `ui.getContext` | 读取可视化节点的上下文 | `{ nodeId: string }` | `boolean` | 组装"该画什么"的全部上下文，**经事件 `ui/context` 回给调用方** |
| `ui.setHtml` | 写入可视化 HTML | `{ nodeId: string, html: string, source?: string }` | `boolean` | 调 `uiNode.setHtml` 把 HTML 写进节点 |
| `ui.clear` | 清空可视化节点 | `{ nodeId: string }` | `boolean` | 调 `uiNode.clear` |
| `node-ui:focus` | 可视化：聚焦节点内容 | 无（只看当前选中） | `boolean` | 按 `j` 触发：用与 `f` 同一套取景 API 把节点内容框进画面，四周留白 50px |
| `node-ui:fullscreen` | 可视化：全屏查看内容 | 无（只看当前选中） | `boolean` | 按 `k` 触发：节点内容铺满页面（页面内浮层，非浏览器全屏），再按 `k` 或 `Esc` 退出 |

## 节点快捷键（j / k）

选中**一个**可视化节点后：

| 键 | 做什么 | 细节 |
| --- | --- | --- |
| `j` | 聚焦节点内容 | 和 `f` 同一条取景算法（`view.fitTo`）；四周各留白 50px，**只框节点内容**，不带上下控制栏、不避宿主界面条 |
| `k` | 全屏查看内容 | **页面全屏**：内容铺满网页窗口（再按 `k` 或 `Esc` 退出）；全屏的是节点内容区，不含节点壳的标题/底栏。想连浏览器地址栏一起去掉，再按 F11 |

两条命令都带 `when`：没选中、选了别的类型、或选了多个时**让位**，不会抢别人的 `j` / `k`。

`k` 不走浏览器原生全屏（`requestFullscreen`），而是把节点内容用 **Teleport** 搬到 `body` 上的浮层，
盖住整个页面；`Esc` 由组件自己监听退出。搬运优先用 `moveBefore`，iframe 不会被重新加载。

命令通知组件的方式是**在节点元素上派自定义事件**（`plume-ui:toggle-fullscreen`），
不要改成「命令改模块变量 → 组件 watcher 收」：热重载会换掉插件模块实例，
画布上已经挂着的组件还在监听旧实例，信号到不了 —— 表现就是 `j` 有用、`k` 完全没反应
（2026-11-27 真机踩到）。事件挂在 DOM 上，热重载多少次都还送得到。

## 为什么 `ui.getContext` 用事件回数据

命令的契约是**同步布尔**（只表示"成不成"），而 Agent 要的是**数据**（节点信息、连进来的素材、后台地址）。
所以它把结果 `emit` 成事件 `ui/context`，调用方监听事件拿数据。详见 [事件](/plugins/parsed/node-ui/events)。

## 怎么调

```ts
// 位置：Agent 侧 —— 先拿上下文，再把生成的 HTML 写回去
ctx.commands.execute('ui.getContext', { nodeId: 'node-1' })
ctx.commands.execute('ui.setHtml', { nodeId: 'node-1', html: '<h1>你好</h1>', source: 'agent' })
```

## 注意事项

1. **缺 `nodeId` 一律返回 `false`**（不抛）。
2. **`ui.setHtml` 与 `uiNode.setHtml` 是同一份实现**：命令只是"按 id 调"的通道，不必两条路各写一遍。

