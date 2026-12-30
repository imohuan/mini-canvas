# 命令

> 插件：可视化节点 node-ui · [返回总览](/plugins/parsed/node-ui/)

**一句话**：本插件注册 3 条给 Agent / MCP 调用的命令，外加 1 条选中节点时才生效的全屏命令，
让"该画什么"、"画好了"、"怎么看"三条路都走得通。

## 命令逐条

| 命令 id | 标题 | payload | 返回 | 干什么 |
| --- | --- | --- | --- | --- |
| `node-ui:get-context` | 读取可视化节点的上下文 | `{ nodeId: string }` | `boolean` | 组装"该画什么"的全部上下文，**经事件 `ui/context` 回给调用方** |
| `node-ui:set-html` | 写入可视化 HTML | `{ nodeId: string, html: string, source?: string }` | `boolean` | 调 `uiNode.setHtml` 把 HTML 写进节点（`source` 缺省 `'command'`） |
| `node-ui:clear` | 清空可视化节点 | `{ nodeId: string }` | `boolean` | 调 `uiNode.clear` |
| `node-ui:fullscreen` | 可视化：全屏查看内容 | 无（只看当前选中） | `boolean` | 按 `k` 触发：节点内容原地铺满页面（不搬 DOM、非浏览器全屏），再按 `k` 或 `Esc` 退出 |

## 节点快捷键（G / K）

选中**一个**可视化节点后：

| 键 | 做什么 | 细节 |
| --- | --- | --- |
| `g` | 聚焦节点内容 | 和 `f` 同一条取景算法（`view.fitTo`）；四周各留白 50px，**只框节点内容**，不带上下控制栏、不避宿主界面条。**对所有节点类型生效**，选中的是谁就框谁 |
| `k` | 全屏查看内容 | **页面全屏**：内容铺满网页窗口（再按 `k` 或 `Esc` 退出）；全屏的是节点内容区，不含节点壳的标题/底栏。想连浏览器地址栏一起去掉，再按 F11 |

两条命令都带 `when`：没选中、选了别的类型、或选了多个时**让位**，不会抢别人的 `g` / `k`。

> `g` 注册在 `plugin-auto-layout`（命令 id `auto-layout:focus-content`），和 `f` / `r` 排在同一组快捷键里。
> 原来的 `j` 已删除，避免同一个动作绑两个键。

`k` 不走浏览器原生全屏（`requestFullscreen`），也**不搬 DOM**：iframe 一直待在卡片里，
只改它自己的内联样式（`fixed` + 画布变换的逆矩阵）铺满页面。
祖先的裁剪与层叠由**一条** `:has(iframe.ui-frame.is-page-fullscreen)` 规则统一覆盖
（`overflow: visible` + `z-index`），不逐个祖先写内联样式 —— 退出时删掉这条规则即可；
`Esc` 由组件自己监听退出。因为文档从头到尾只有一份，**全屏里输入的东西退出后还在卡片里**，
反过来也一样。

命令通知组件的方式是**在节点元素上派自定义事件**（`plume-ui:toggle-fullscreen`），
不要改成「命令改模块变量 → 组件 watcher 收」：热重载会换掉插件模块实例，
画布上已经挂着的组件还在监听旧实例，信号到不了 —— 表现就是 `k` 完全没反应
（2026-11-27 真机踩到）。事件挂在 DOM 上，热重载多少次都还送得到。

鼠标点进生成页面后，按键落在 iframe 文档里（宿主收不到）。沙箱桥接把**非输入态的裸键**
`k` / `g` 与**任何情况下的** `Esc` 报给宿主：点着界面也能按 `k` 进出全屏、按 `Esc` 退出、按 `g` 聚焦。
带 Ctrl / Cmd / Alt 的组合键（如生成页面自己的 Ctrl+K）不透传；输入框里打字时字母键仍归页面自己。

## 为什么 `node-ui:get-context` 用事件回数据

命令的契约是**同步布尔**（只表示"成不成"），而 Agent 要的是**数据**（节点信息、连进来的素材、后台地址）。
所以它把结果 `emit` 成事件 `ui/context`，调用方监听事件拿数据。详见 [事件](/plugins/parsed/node-ui/events)。

## 怎么调

```ts
// 位置：Agent 侧 —— 先拿上下文，再把生成的 HTML 写回去
ctx.commands.execute('node-ui:get-context', { nodeId: 'node-1' })
ctx.commands.execute('node-ui:set-html', { nodeId: 'node-1', html: '<h1>你好</h1>', source: 'agent' })
```

## 注意事项

1. **缺 `nodeId` 一律返回 `false`**（不抛）。
2. **`node-ui:set-html` 与 `uiNode.setHtml` 是同一份实现**：命令只是"按 id 调"的通道，不必两条路各写一遍。

