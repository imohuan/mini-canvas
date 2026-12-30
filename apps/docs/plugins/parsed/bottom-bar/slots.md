# 插槽与主题槽

> 插件：底部状态栏 bottom-bar · [返回总览](/plugins/parsed/bottom-bar/)

**一句话**：本插件往画布 `overlay` 槽叠了两层浮层（参考选择态 / 全屏媒体预览），给节点叠了一层选择态盖层，
再提供可替换的**底栏皮**，并通过 `nodeToolbar` 的 `default` 模式接入默认底栏。

## 注册的 UI 插槽（都挂画布 `overlay` 槽）

| id | order | 组件 | 干什么 |
| --- | --- | --- | --- |
| `bottom-bar/reference-select` | 41 | `ReferenceSelectOverlay` | 参考选择态浮层（顶行「参考」按钮引发） |
| `bottom-bar/media-preview` | 42 | `MediaPreviewOverlay` | 全屏媒体预览（素材卡点开看大图/全文） |

> **底栏本身不再挂 `overlay` 槽**：它注册成 `nodeToolbar` 的默认模式，位置由节点壳的 `out:bottom` 锚点负责（见下）。

## 注册的节点区域 / 盖层

| 区域 | 键 | 组件 | 干什么 |
| --- | --- | --- | --- |
| `over:inset`（`ctx.nodes.attach('*', …)`） | `bottom-bar/select-node` | `NodeSelectOverlay` | 参考点击与 Ctrl 拖拽共用的节点盖层（统一会话，模式自己判定） |

任务进度覆盖层**不再由底部状态栏插件注册**：它已经搬进节点壳（区域词 `state:overlay`，见 `plugin-theme-canvas`），
所以卸了底栏插件，加载 / 失败态照样在。底栏只保留底栏本身与任务执行服务（`nodeTask`）。

## 默认底栏与主题槽

- 默认底栏通过 `ctx.tryGet('nodeToolbar').registerMode({ id: 'default', types: ['text','image','video','audio'], title: '默认底栏', bottomBar: NodeBottomBar, order: 100 })` 接入；`nodeToolbar` 服务就绪前会等 `ctx:plugin-installed` 或退避重试（最多约 3 秒）。
- 主题槽：

| 槽名 | 放进去的组件 | 说明 |
| --- | --- | --- |
| `bottomBar`（常量 `BOTTOM_BAR_SLOT`） | `NodeBottomBar` | 默认底栏皮；与 `settingsPanel` 同构：**order 最小者赢** |

整体换皮就一行：

```ts
// 位置：换皮插件的 apply —— order 比默认皮小即顶掉它
ctx.theme.add('bottomBar', MyBar, { order: -1 })
```

## 注意事项

1. **两层 `overlay` 浮层用不同 order 排开**，各自判显隐：不在选择态 / 没有素材时**不产出 DOM**。
2. **节点盖层用 `'*'` 通配**：所有节点类型都能有参考选择态，不需要每个节点插件自己声明。
3. **换皮只换"栏内内容"**：摆位由节点壳的 `out:bottom` 锚点与默认模式注册负责。
