# 画布层级 z-index

**一句话定位**：**「谁盖住谁」的唯一事实源是 `LAYERS` 表（`packages/engine/vue-render/src/contracts/layers.ts`，`@plume-canvas/canvas-render` 转发导出）。画布内一切层值都从它取，别处不得再写 z-index 字面量；CSS 出口是同一组 `--layer-*` 变量。**

**它属于哪一档**：渲染层（canvas-render）与外壳共享的层级规则，横跨 `canvasHostCore.ts` / `CanvasHost.vue` / `CanvasSurface.vue` / 主题壳组件 / 应用外壳。

## 先记住这条硬规则（不记住就会白改）

浏览器有一条规矩：**只要一个元素成了「层叠上下文」，它内部的 z-index 就全被关在门里，压不过外面的兄弟。**

画布里有两道这样的门：

| 是谁 | 为什么成为上下文 | 后果 |
| --- | --- | --- |
| `.vue-flow`（画布根） | 自带 `z-index: 0`（见 `@vue-flow/core/dist/style.css`） | 画布**里面**的 z 再大，也压不过画布**外面**的兄弟（`.csurface-overlay`、应用外壳的底栏…） |
| `.vue-flow__node`（每个节点） | 带 `transform`（VueFlow 用它定位节点） | 节点**内部**的 z 再大，也压不过节点**外面**的兄弟（连线、别的节点） |

**所以结论只有一句**：想让「节点里的某个东西」压过「节点外的东西」→ **加数字没用，必须把它挪出那层上下文**（挪到画布级浮层，如 `overlay` 槽或画布级 nodeToolbar 层）。真实例子：分组控制栏、多选框、节点底栏都是这么做的。

## LAYERS 层叠带（自下而上）

源码：`packages/engine/vue-render/src/contracts/layers.ts`。

| 字段 | 值 | 用在哪 |
| --- | --- | --- |
| `groupBase` | `50` | 分组等容器型节点（垫在所有内容之下） |
| `groupNested` | `60` | 嵌套的内层分组（仍低于连线） |
| `edge` | `100` | 普通连线 |
| `node` | `200` | 普通节点卡片 |
| `edgeSelected` | `250` | 选中节点的连线（选中节点 > 其连线 > 其他节点/连线） |
| `nodeSelected` | `300` | 选中节点（仍在置顶连线之下） |
| `tempEdge` | `380` | 临时边（拖线占位、中间态） |
| `edgeTop` | `400` | 置顶连线（`edgeOnTop=true`），压过所有节点（含选中节点） |
| `tempNode` | `450` | 临时菜单卡（拖线落空白弹出的选类型卡） |
| `nodeToolbar` | `500` | 节点上/下控制栏层（含编辑浮层，压在置顶连线之上） |
| `overlay` | `600` | 画布级浮层槽 `.csurface-overlay`（小地图、对齐线、框选、批量连线临时线…） |
| `appFloat` | `650` | 应用级浮动（贴着外壳 UI 定位的浮层，如小地图） |
| `appChrome` | `700` | 外壳 UI（应用顶栏 / 底栏 / 状态条） |
| `gesture` | `900` | 屏幕级手势层（框选框 / 剪切刀光 / 批量连线临时线），挂在 body、只在手势期间存在 |
| `modal` | `100000` | 模态与菜单 |
| `modalTop` | `100001` | 浮在模态之上的提示层（tooltip / 搜索浮层） |

> 数值只是当前取值，**相对顺序由 `packages/engine/vue-render/src/__tests__/layers.test.ts` 与 canvas-render 的 `layerTokens.test.ts` 钉住**（含 CSS `--layer-*` 与 `LAYERS` 一致性）。改层序要改表并跑测试，不要在调用点写数字。

## 怎么用：改哪一层 → 动哪里

### ① 节点与连线 → `canvasHostCore.ts`

```ts
// 文件：packages/engine/canvas-render/src/host/canvasHostCore.ts（节选）
zIndex: selected ? LAYERS.nodeSelected : LAYERS.node,
// 容器型（transparent，例如分组）按嵌套深度垫到下面：
out.zIndex = depth === 0 ? LAYERS.groupBase : LAYERS.groupNested
// 中间态节点（拖线落空白的菜单卡）：
out.zIndex = LAYERS.tempNode
```

连线：`edgesFromStore` 按 `LAYERS.edge` / `edgeSelected` / `tempEdge` 赋值；「连线置顶」开关在 `useCanvasRenderState.ts` 里把非临时边改写成 `LAYERS.edgeTop`。

配套还有 `<VueFlow>` 上的 **`:elevate-nodes-on-select="false"`**：关掉 VueFlow 自带的选中抬层，避免它（+1000 一套）和我们的层序打架。

### ② 画布 ↔ 外壳 / 浮层

`CanvasSurface.vue` 的浮层容器与节点控制栏层在模板里直接绑 `LAYERS`：

```vue
<div class="csurface-overlay" :style="{ zIndex: LAYERS.overlay }">
<div class="csurface-node-toolbar-layer" :style="{ zIndex: LAYERS.nodeToolbar }">
```

外壳与通用浮层样式读 `--layer-*` CSS 变量（`ui-theme.css` 与 `LAYERS` 由测试锁一致）；主题组件里还有一组 `--ui-layer-*`（如 `--ui-layer-dialog: var(--layer-modal)`、`--ui-layer-viewer: calc(var(--layer-modal-top) + 100)`），见 `packages/plugins/plugin-theme-components/src/styles/ui-layers.css`。

### ③ 节点内部 → 主题壳的 scoped 样式（一般不用动）

节点**肚子里**的排版在 `packages/plugins/plugin-theme-canvas/src/components/node/BaseNode.vue` 与 `MovingHandle.vue` 的 `<style scoped>` 里（标题条、吸附带、编辑浮层、控制栏、端口锚点等小数字）。这些是**节点内部**的相对次序，跟「节点之间谁压谁」无关；`BaseNode` / `MovingHandle` 属于红线核心件，改之前先读对应组件说明（[BaseNode](/plugins/theme-components/base-node)、[MovingHandle](/plugins/theme-components/moving-handle)）并跑 `pnpm -C packages/plugins/plugin-theme-canvas test` 与 `pnpm -C packages/engine/canvas-render test`。

`MovingHandle.vue` 里有一条**易踩的注释**：端口命中区的盒子是矩形，但看起来是「矩形 + 半圆耳朵」；它必须显式抬层（命中区高于锚点），否则会被后来的 VueFlow pane 盖住 → `elementFromPoint` 命中的是 pane、`mouseenter` 永远不触发。

## 完整例子：一个「永远在最上层」的角标（先踩坑，再修对）

这是个**故意写错再改对**的例子，把那条硬规则演示清楚。

### 目录长这样

```
plugin-always-top/
├── package.json            # 插件清单
└── src/
    ├── index.ts            # 插件入口（A 版：挂在节点里；B 版：挂到画布浮层）
    ├── NodeBadge.vue       # ❌ 错误示范：想盖住旁边的节点，却挂在节点内部
    └── CanvasBadge.vue     # ✅ 正确示范：挂到 overlay 槽（画布级浮层）
```

（这一篇的例子是单文件插件，正文就是全部内容，照抄即可。）

### 文件一：清单

```json
// 文件：plugin-always-top/package.json
// 格式：JSON（npm 包清单）
// 位置：插件包根目录
{
  "name": "plugin-always-top",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "plume": {
    "title": "最上层角标",
    "description": "演示层叠上下文：为什么加 z-index 没用、搬到画布浮层才有用",
    "pluginName": "always-top",
    "installable": true
  },
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "exports": { ".": { "types": "./src/index.ts", "default": "./src/index.ts" } },
  "dependencies": { "@plume-canvas/plugin-sdk": "workspace:*" },
  "peerDependencies": { "@plume-canvas/canvas-render": "workspace:*", "vue": "^3.5.34" }
}
```

### 文件二：❌ 错误示范（挂在节点内部的角标）

```vue
<!-- 文件：plugin-always-top/src/NodeBadge.vue
     格式：Vue 单文件组件（挂到节点区域，例如 over:outset）
     位置：❌ 反例 —— 这个角标想「盖住旁边的节点」，但它住在节点里 -->
<script setup lang="ts">
defineProps<{ id?: string; data?: Record<string, unknown> }>()
</script>

<template>
  <!-- 这里把 z-index 加到 999999 也没用：
       节点的 .vue-flow__node 带 transform，已经是一个层叠上下文，
       这个盒子永远被关在该节点内部，压不过兄弟节点。 -->
  <div class="node-badge">我压不住别人</div>
</template>

<style scoped>
.node-badge {
  position: absolute; left: 0; top: -22px;
  padding: 2px 6px; border-radius: 6px;
  background: #ef4444; color: #fff; font-size: 11px;
  z-index: 999999;   /* ← 数字再大也越不过 .vue-flow__node 那道门 */
}
</style>
```

### 文件三：✅ 正确示范（挂到画布级浮层）

```vue
<!-- 文件：plugin-always-top/src/CanvasBadge.vue
     格式：Vue 单文件组件（挂到 overlay 槽，由 SlotHost 渲染）
     位置：✅ 正解 —— 它在 .csurface-overlay 里，整棵 VueFlow 的兄弟，压得过所有节点 -->
<script setup lang="ts">
import { computed } from 'vue'
import { useCanvasRender } from '@plume-canvas/canvas-render'

const { renderNodes } = useCanvasRender()

// ① 角标贴在第一个节点右上角：浮层坐标 = 画布(flow)坐标，VueFlow 自己做变换
const anchor = computed(() => {
  const n = renderNodes.value[0]
  if (!n) return null
  return { x: n.position.x, y: n.position.y }
})
</script>

<template>
  <div v-if="anchor" class="canvas-badge">永远在最上层</div>
</template>

<style scoped>
/* overlay 那层已经铺满画布且 pointer-events:none；这里自己决定摆哪儿 */
.canvas-badge {
  position: absolute; left: 16px; top: 16px;
  padding: 2px 8px; border-radius: 6px;
  background: #16a34a; color: #fff; font-size: 12px;
  pointer-events: none;
}
</style>
```

### 文件四：插件入口（两种挂法只差一行）

```ts
// 文件：plugin-always-top/src/index.ts
// 格式：TypeScript 模块（插件入口）
// 位置：演示「同一个小 UI，挂哪儿决定它能压过谁」
import type { Context, PluginModule } from '@plume-canvas/plugin-sdk'
import NodeBadge from './NodeBadge.vue'
import CanvasBadge from './CanvasBadge.vue'

export const name = 'always-top'
export const inject = [] as string[]

export function apply(ctx: Context): void {
  // ❌ 挂在节点区域里：受节点那道层叠上下文限制（想「盖过别的节点」时一定失望）
  // ctx.nodes.attach('*', { region: 'over:outset', component: NodeBadge, id: 'always-top/node' })

  // ✅ 挂到画布级浮层：整棵 VueFlow 的兄弟，压得过所有节点
  ctx.slots.register('overlay', {
    id: 'always-top/canvas',
    order: 1,            // 越小越靠前（同一槽内）
    component: CanvasBadge,
  })
}

/** 兼容旧装配的 PluginModule 出口 */
export const alwaysTopPlugin: PluginModule = { name, inject, apply }
```

### 怎么验证（层级问题必须用眼睛看）

1. 先用 ❌ 那一行（注释掉 ✅ 那行）：把两个节点叠在一起，会发现红色角标被**后面那个节点**盖住 —— 即使它的 `z-index` 写着 `999999`。
2. 换成 ✅ 那一行：绿色角标稳稳压在**所有节点之上**。
3. 再把「连线显示在最上层」打开（设置里或改 `edgeVisual.edgeOnTop`）：绿色角标仍在节点之上、但置顶连线（`edgeTop`）会压过节点（角标在浮层 `overlay` 里，比 `.vue-flow` 整层更高）。

## 常见坑

1. **以为「数字大就赢」**。只要中间隔着一道层叠上下文（`.vue-flow` 的 `z-index:0`、节点的 `transform`），数字再大也越不过去。先问「我和它是不是同一个父级的兄弟」，不是就搬出去。
2. **在调用点写死数字**。层值只认 `LAYERS`（以及 CSS 的 `--layer-*`），改层序改表并跑测试；散落数字会让整体层序重新说不清。
3. **打开 VueFlow 的 `elevateNodesOnSelect` 会和现有设计打架**。我们刻意关着它（`:elevate-nodes-on-select="false"`），因为引擎那套是 +1000，会把选中节点抬到置顶连线之上，顺序翻过来。
4. **浮层不给 `pointer-events` 会「看着能点其实点不到」**。`.csurface-overlay` 是 `pointer-events: none` 的（不挡画布交互），它里面的 occupant 要自己恢复 `pointer-events: auto`（`CanvasSurface` 用 `item-class="csurface-overlay-item"` 统一处理）。
5. **别用 `overflow: hidden` 的容器装浮层**。被裁掉和「层级不够」看着很像，但原因完全不同：浮层要盖出容器边界时，要么换容器（如 `.csurface` 不裁），要么把它挂到更外层的槽。
6. **改完必须做验证**（数字对不上就是白改）：

```bash
pnpm -C packages/engine/canvas-render test     # ① 单测：层级断言在 host/__tests__/canvasHostCore.test.ts
pnpm -C packages/engine/canvas-render typecheck
pnpm -C apps/web dev                    # ② 起画布看画面（:5288）：把两个节点叠一起，确认「选中的在上面」
```

改的是节点内部（`BaseNode` / `MovingHandle`）时，额外读归档里的节点契约层级表 —— 那两件是红线核心件，改完要跑契约测试。
