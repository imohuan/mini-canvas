# 设置项

> 插件：可视化节点 node-ui · [返回总览](/plugins/parsed/node-ui/)

**一句话**：本插件声明 8 个设置项 —— 一个管"界面能不能调后台"，两个管默认尺寸，五个管三档渲染清晰度。

## 声明的设置项

| 键 | 类型 | 缺省 | 范围 / 选项 | 分组 | 作用 |
| --- | --- | --- | --- | --- | --- |
| `uiNodeAllowNetwork` | boolean | `true` | — | 常规/可视化节点 | 打开后节点里的界面**可以直接调画布接口**（改节点、下单生成）；关掉 = 纯展示、连不上网络 |
| `uiNodeDefaultWidth` | number | 420 | 120–2000，步 10 | 布局/可视化节点尺寸 | 没被手动拖过尺寸的节点用的宽 |
| `uiNodeDefaultHeight` | number | 320 | 100–2000，步 10 | 布局/可视化节点尺寸 | 同上，高 |
| `uiNodeRasterTier1Scale` | select | `1`（字符串） | `1/8、1/4、1/2、1、2、4、8` | 可视化节点/渲染清晰度 | 一档（正常缩放）的渲染倍数 |
| `uiNodeRasterTier2Zoom` | number | 0.45 | 0.05–2，步 0.05 | 可视化节点/渲染清晰度 | 画布缩到该值以下换用第二档 |
| `uiNodeRasterTier2Scale` | select | `2`（字符串） | 同上选项 | 可视化节点/渲染清晰度 | 二档的渲染倍数 |
| `uiNodeRasterTier3Zoom` | number | 0.3 | 0.05–2，步 0.05 | 可视化节点/渲染清晰度 | 画布缩到该值以下换用第三档 |
| `uiNodeRasterTier3Scale` | select | `4`（字符串） | 同上选项 | 可视化节点/渲染清晰度 | 三档的渲染倍数 |

> 五个 `uiNodeRaster*` 字段由 `rasterTierFields('uiNodeRaster', '可视化节点/渲染清晰度')` 生成；三档语义：`zoom >= tier2Zoom` 用一档，`tier3Zoom <= zoom < tier2Zoom` 用二档，`zoom < tier3Zoom` 用三档。第三档阈值高于第二档阈值时会收敛成 `tier3 <= tier2`，并且缩到画布最小缩放时仍会兜底进入第三档。

## 默认尺寸怎么接进面板

```ts
bindTypeDefaultSize(ctx, UI_NODE_TYPE, { w: 420, h: 320 }, {
  widthKey: 'uiNodeDefaultWidth',
  heightKey: 'uiNodeDefaultHeight',
})
```

改设置**立刻**影响"没被手动拖过尺寸"的可视化节点。

## 注意事项

1. **键名带 `uiNode` 前缀**：settings 是全局同一张表、先声明者独占，通用名会跟别的插件抢键。
2. **`uiNodeAllowNetwork` 是安全阀**：关掉后界面连不上后台 —— 适合"只想给客户看一张图、不想让它动数据"的场景。
3. **清晰度设置不写节点数据**：缩放档位是渲染期选择，只改 CSS 倍数，不占撤销栈。
