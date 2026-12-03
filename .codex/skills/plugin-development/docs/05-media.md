# 媒体：存、取、建节点、连线

## 数据契约（先记住这一条）

- 节点长期只存 **`data.resourceId`**（持久引用，形如 `<画布id>/<hash>`）；
- `data.url` 是**本轮会话的显示地址**，现取现用，不当作正身；
- 图片 / 视频 / 音频 / 3D / 对比节点都走同一条解析：`resolveMediaSrc(ctx, data)`
  （`@plume-canvas/canvas-data`，插件产物里可内联同一实现）。

## 存一段字节

```ts
const store = ctx.get('resources')
const resourceId = await store.put(blob, { kind: 'audio', name: '人声.wav' })
const url = await store.resolve(resourceId)
```

- `put` 只回**持久引用**，不回地址。
- 资源名会按内容哈希落盘，同内容天然去重。
- 扩展名要在白名单里：图片 png/jpg/webp…、视频 mp4/webm/mov、
  音频 mp3/wav、文本 txt/md/json/csv、pdf。
  不在白名单里的扩展名会被**抹掉**（存成无后缀文件）。
- 想「同一个地址原地覆盖」（可视化节点每帧输出）用 `?slot=<id>` 那条路，
  见 `CanvasResourceStore.saveSlot`；它的地址不能长缓存。

## 跨插件建节点

用 `media` 能力，不要 `import` 别的节点插件：

```ts
const media = ctx.get('media')
const id = media.addNode('audio', resourceId, { x: 0, y: 0 }, {
  sourceNodeId: props.id,     // 自动找空位 + 连一条线
  side: 'bottom',
  gap: 40,
})
// 没装该类型的创建器时返回 undefined，要给出人话提示，不要静默
```

写进已有节点：

```ts
media.applyToNode(nodeId, 'slotName', resourceId)
```

`slotName` 是目标节点类型 `produces` 里声明的名字。

## 自己建节点（media 不够用时）

```ts
const doc = ctx.get('doc')
doc.transaction('make-media-node', (tx) => {
  const created = tx.createNode('text', position, { text })
  tx.connectEdge({ source, target: created, sourceHandle: 'source', targetHandle: 'target' })
  return created
})
```

- `doc.transaction(reason, fn)` 里的写入合成一次历史。
- 目标 type 还没注册时 `createNode` 会失败：先判断 `doc.types.has(type)`。

## 用远端地址当素材

- 浏览器里能 fetch 的地址（同源资源、公网 http(s)）→ `fetch(url).blob()` 后 `put`。
- `data:` URL → 可直接交给第三方接口；大文件别这么传（base64 会膨胀约 1/3）。
- 第三方只收「他们能下载的公网地址」时，本机/内网地址要另外换（或加一个上传步骤），
  别假设对方能访问 `localhost`。

## 派生数据不要进撤销栈

```ts
doc.updateNodeRuntime(id, { data: { thumbnail: url } })   // 落盘，但不占历史
doc.updateNode(id, { data: { url } })                     // 作品属性，可撤销
```

## 真实样例

- 音频（资源 + 波形 + 命令）：`packages/plugins/plugin-node-audio/src/audioOps.ts`
- 视频（抽音轨、裁剪、建下游节点）：`packages/plugins/plugin-node-video/src/videoAudioFlow.ts`
- 顶栏按钮直连第三方 API 并建下游节点：
  `packages/plugins/plugin-seed-audio-tools/src/jobs.ts`
- 顶栏入口与下拉菜单（插槽写法、分层、勾选项）：
  `packages/plugins/plugin-seed-audio-tools/src/SeedAudioToolsTopBar.vue`，说明见 docs/08

