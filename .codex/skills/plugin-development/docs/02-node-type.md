# 注册一个节点类型

只有「画布上要出现一种新卡片」时才需要。只是给已有节点加按钮，去看 docs/01。

## 一次注册管到底

```ts
ctx.nodes.register({
  type: 'my-node',
  label: '我的节点',
  nameTemplate: '我的节点 {{ID}}',
  description: '在画布中添加一个我的节点',
  icon: '<svg viewBox="0 0 24 24">…</svg>',   // 内联 SVG
  size: { w: 320, h: 200 },                    // 没有自己的 size 时用它
  resizable: true,                             // false = 不给拖拽手柄
  in: MyContent,                               // 内容组件（= 区域词 in）
  outputs: [{ port: 'source', contentType: 'image' }],
  inputs: [{ port: 'target', acceptsTypes: ['text', 'image'] }],
  // 产物声明：别的插件/底栏按它判断输出类型
  produces: { image: { kind: 'image', refField: 'resourceId' } },
  // 可选：新建节点
  create(position) {
    const doc = ctx.get('doc')
    return doc.transaction('add-my-node', (tx) =>
      tx.createNode('my-node', position, { url: '' }),
    )
  },
})
```

要点：

- `in` 就是内容组件，等价于 `segments: { in: MyContent }`。其它区域也能写在 `segments` 里。
- `size` 是数据侧 `defaultSize` 的作者别名。想跟设置面板联动用
  `bindTypeDefaultSize(ctx, 'my-node', { w, h }, { widthKey, heightKey })`（见 `plugin-node-audio`）。
- `produces` 的 `refField` 是**持久引用字段名**。全仓约定统一为 `resourceId`，
  显示地址统一为 `data.url`（见 `canvas-data/src/resourceRefs.ts`）。
- 注册是幂等的「同 type 再注册会抛错」；热卸载时内核会回收该 type 的展示与区域叠加。

## 内容组件怎么拿数据

```vue
<script setup lang="ts">
import { computed } from 'vue'
import { useCanvasRender } from '@plume-canvas/canvas-render'

const props = defineProps<{ id: string; data: Record<string, unknown> }>()
const { ctx } = useCanvasRender()
const src = computed(() => (typeof props.data.url === 'string' ? props.data.url : ''))
</script>
```

- `data` 是节点当前 data 的快照，**只读**。要改就写 `doc.updateNode` / `doc.transaction`。
- 不要缓存服务引用到模块级；服务可能晚于组件出现，用时现取（`ctx.tryGet`）。

## 建节点 + 连线的正确姿势

一个事务里建节点、连边，撤销一次就全退：

```ts
const doc = ctx.get('doc')
doc.transaction('add-from-source', (tx) => {
  const created = tx.createNode('my-node', { x, y }, data)
  const edge = tx.connectEdge({ source: sourceId, target: created, sourceHandle: 'source', targetHandle: 'target' })
  if (edge.status === 'rejected') tx.removeNodes([created])   // 连不上就退回
  return created
})
```

落点用 `placeAdjacent({ size, source, obstacles, gap })`（`@plume-canvas/canvas-render`），
不要自己写「固定偏移 100px」，多节点时会重叠。

## 谁写节点的字段

节点类型自己写自己的字段。别的插件要「给它一段媒体」时走 `media` 能力：

```ts
ctx.registryOf(MEDIA_CREATOR_FIELD).add('audio', {
  addNode: (req) => service.addAudioNodeFromResource(req.position, req.resourceId),
  applyToNode: (req) => { /* 自己写 data */ return true },
}, { id: 'my-plugin' })
```

详见 docs/05。

