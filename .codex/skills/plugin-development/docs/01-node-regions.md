# 往节点上加 UI（区域词）

这是最容易搞错的一块。先记结论：

- **节点四周的位置只有 11 个合法名字**，写错会在注册时直接抛错。
- **给已有节点（图片 / 音频 / 视频）加顶栏按钮** → 注册进它的 `*.topToolbar` 插槽
  （与内置按钮同一个外框，见下文「已有顶栏」）。
- **节点类型还没有顶栏** → `ctx.nodes.attach(type, { region: 'out:top' })` 新建一根。
- **临时接管整条顶栏**（裁剪 / 剪辑这类编辑模式）→ 才用 `registerMode`。

选错入口的后果是「多出第二个胶囊」，2026-12-03 因此返工两次。

## 11 个区域词

源码：`packages/engine/canvas-data/src/canvas/region.ts`

| 区域 | 位置 | 典型用途 |
| --- | --- | --- |
| `in` | 卡片内部 | 内容组件（最常见的 `in:` 字段） |
| `title` | 标题位 | 自定义标题 |
| `out:top` | 卡片上方（外面） | 工具按钮、上传、裁剪入口 |
| `out:bottom` | 卡片下方（外面） | 生成面板、胶片条 |
| `out:left` / `out:right` | 左右外侧 | 侧边工具 |
| `on:top` / `on:bottom` | 卡片边缘内侧 | 徽标、状态条 |
| `over:inset` | 卡片内浮层 | 裁剪框、勾选层（编辑态） |
| `over:outset` | 卡片外浮层 | 需要溢出卡片的编辑层 |
| `state:overlay` | 状态层 | 加载中 / 失败（不随选中收起） |

老的 `content` / `top-toolbar` / `bottom-toolbar` / `overlay` 已下线：
类型上不合法，运行时 `assertRegion` 会抛错。

## 给没有顶栏的节点新建一根

**只适用于**节点类型原本没有顶栏的情况。它会在卡片外**新建一个胶囊**；
给已有顶栏加按钮时用它 = 两个外框。

```ts
ctx.nodes.attach('audio', {
  region: 'out:top',
  id: 'my-plugin/audio-top',   // 缺省 = 插件名；同 id 重装即替换
  order: 60,                    // 小的排前面
  component: MyButton,          // .vue 组件
  // needs: ['tools'],          // 声明要用哪个能力包（可选）
  // props: { mode: 'x' },      // 传给组件的静态数据
})
```

- 第 1 个参数是节点 type，`'*'` 表示所有类型。
- 同一区域可以叠多份，`order` 小的在前；不会覆盖已有的默认面板。
- 返回 `Disposable`；用 `ctx.nodes.attach` 时**自动**随插件卸载回收。
- `out:top` 与 `out:bottom` 是「一排」，顶层 `.v2-slot--top` 宽度由内容撑开、不换行。

### 顶栏必须只有一个外框

用户口径 2026-12-03（两次截图、两次返工）：节点顶部状态栏**只能有一个胶囊**
（一个 `.ntp-root` 外框），插件按钮要排在它内部，不能另起一个。

判断方法：选中节点后，页面上应该有**一个** `.ntp-root` 包住整排按钮。
如果你的按钮外面还套着一个小圆角方块，就是错了。

### 已有顶栏：注册进 topToolbar 插槽

图片、音频、视频的顶栏都改成了 `SlotComposer`，内置按钮是 `host/*` 锚点，
插件条目与它们排在同一排：

```ts
ctx.slots.register('image.topToolbar', {   // 视频用 video.topToolbar，音频用 audio.topToolbar
  id: 'my-plugin/entry',   // owner/name
  order: 500,              // 内置：上传 100 / 裁剪 200 / 扩展 300
  component: MyEntry,      // 只画按钮，不要自己套 .ntp-root
})
```

条目组件**根元素不能写 `.ntp-root`**：外框已经由节点顶栏提供，再套一层就是第二个胶囊。
只保留 `nodrag nopan`（防止按住按钮拖动画布）：

```vue
<div v-if="visible" class="my-entry nodrag nopan">
  <Button variant="ghost" size="icon-sm" title="我的工具">…</Button>
</div>
```

写错了的表现（真实踩过）：两个按钮并排时，其中一个的 hover 底色变成圆角很大的小块，
或者按钮外面还有一圈独立的白底边框。原因是根元素套了 `.ntp-root`，
它自带的 padding / 圆角 / 阴影在胶囊内部又画了一遍。

条目组件收到的 props 是 `{ nodeId, data, slotItem }`（不是 `{ id, data }`）；
`slotItem` 就是注册时给的条目 id，用来区分同组件挂到多个槽的情况。

### 新增一种节点的顶栏

如果你的插件**自己注册了节点类型**，顶栏也照这个模式做，让别的插件能往里插按钮：

```vue
<div v-if="visible" class="ntp-root nodrag nopan">
  <SlotComposer slot="mytype.topToolbar" class="mytype-slot" :shared-props="{ nodeId: props.id, data: props.data }">
    <SlotAnchor id="host/upload" :order="100">
      <Button variant="ghost" size="icon-sm" title="上传">…</Button>
    </SlotAnchor>
  </SlotComposer>
</div>
```

- 整个顶栏**只有最外层**这一个 `.ntp-root`；
- `SlotComposer` 的 `class` 只给 `display:flex; gap:4px`（照抄
  `plugin-node-image/src/ImageToolbarShell.vue`）；
- 内置按钮用 `SlotAnchor` 标记 id 与 order，插件才能精确插在它们前后。
`registerMode` 整格替换用于「编辑模式」，不用于日常加按钮。

### 下拉里的勾选项不要关菜单

reka 的 `DropdownMenuItem` 点击后会自己关闭菜单。要让「勾选轨道」「切换语言」这类操作
留在菜单里，在 `@select` 里调 `event.preventDefault()`：

```vue
<DropdownMenuCheckboxItem
  :model-value="on"
  @select="(e: Event) => (e.preventDefault(), on = !on)"
>人声</DropdownMenuCheckboxItem>
```

只能用 `@select`，不能用 `@update:model-value` —— 后者是在菜单已经关闭之后才触发的。
细节与分层菜单写法见 [docs/08-menus.md](./08-menus.md)。

## 组件收到的 props

两种来源，**不要混用**：

| 来源 | props |
| --- | --- |
| `ctx.nodes.attach` / `ctx.nodes.register` 的 `in`、`title` 等区域 | `{ id, type?, data }` |
| `*.topToolbar` / `*.paintToolbar` 插槽（SlotComposer） | `{ nodeId, data, slotItem }` |

顶栏插槽没有 `id`；要写回节点用 `nodeId`。要区分「同一个组件挂在多个槽」时看 `slotItem`，
不要靠节点字段猜类型：

```ts
const props = defineProps<{ nodeId?: string; data?: Record<string, unknown>; slotItem?: string }>()
const isAudio = computed(() => (props.slotItem ?? '').includes('/audio-entry'))
```

要写回节点，自己取服务：

```ts
const { ctx } = useCanvasRender()
const doc = ctx.get('doc')
doc.updateNode(props.id, { data: { ...props.data, flag: true } })
```

**显隐自己判断**：壳不会替你判断「该不该显示」。常用两件：

```ts
const selected = useSoleNodeSelected(props.id)         // 恰好选中这一个
const toolbar = ctx.tryGet<{ inMode?(id: string): boolean }>('nodeToolbar')
const editing = computed(() => toolbar?.inMode?.(props.id) === true)
```

## 整格替换（编辑器类）

只有「点进去以后这一排全归我」时才用：

```ts
const svc = ctx.tryGet<{
  registerMode(m: unknown): () => void
  enter(nodeId: string, modeId: string): void
  exit(nodeId: string): void
}>('nodeToolbar')

ctx.effect(() => svc!.registerMode({
  id: 'my-plugin/crop',
  types: ['video'],
  title: '裁剪',
  topBar: MyCropBar,     // 顶栏换成它
  bottomBar: null,       // 底栏隐藏
  order: 100,
}))
```

`registerMode` 的裁决规则（源码 `packages/engine/canvas-render/src/toolbar/nodeToolbarService.ts`）：

- 同一个 `id` 可注册多份，靠 `types` 区分、`order` **小者赢**；
- **顶栏与底栏分开裁决**：只声明了 `topBar` 的注册不会把别人的底栏顶掉；
- 没声明的那一格（`undefined`）= 沿用 `id: 'default'`；`null` = 这一格不显示；
- 字符串 = 引用另一个模式的同一格（如 `topBar: 'default'`）。

进入/退出会话：

```ts
svc.enter(nodeId, 'my-plugin/crop')
svc.exit(nodeId)
```

会话是纯 UI 状态，**不写节点 data、不进撤销栈**。会话只在同一时刻服务一个节点。

## 样式：别自画胶囊

`out:top` / `out:bottom` 的容器样式由主题的 `.ntp-root` 提供
（`packages/engine/canvas-render/src/styles/ui-theme.css`：白底、1px 边、10px 圆角、柔影、一排 4px 间距）。

```vue
<!-- 只有「自己新建一根顶栏」时才这样写；插进别人顶栏时去掉 .ntp-root -->
<div v-if="visible" class="ntp-root nodrag nopan">
  <Button variant="ghost" size="icon-sm" title="做点什么">…</Button>
</div>
```

- 必须带 `nodrag nopan`，否则按住按钮会拖动画布。
- 不要在组件里写 `position` / `transform` / 自己的边框阴影 —— 位置与外观都归主题。
- 图标用内联 SVG（`viewBox="0 0 24 24"`、`stroke="currentColor"`），
  或 `lucide-vue-next`；别写死尺寸，交给 `Button`。

## 易错点

1. **别用 `ctx.theme.register` 去改节点壳**；那是换皮，不是你的事。
2. 区域组件里 `useCanvasRender()` 只能在 `<CanvasHost>` 子树内调用，单测要包 Provider 或直接测纯函数。
3. 顶栏被框选/多选/拖动收起是宿主行为，不要自己在组件里再判断一遍。
4. `out:top` 上已有的默认面板来自 `nodeToolbar` 的 `default` 模式；你只是并排多一格，
   不要把原来的上传按钮「搬走」。
5. **插件条目套 `.ntp-root`**：插进已有顶栏时出现了第二个胶囊（2026-12-03 返工两次）。
   写个测试守住：断言入口组件的模板里没有 `class="...ntp-root"`。
6. **顶栏插槽里用了 `{ id }` 而不是 `{ nodeId }`**：`id` 是 undefined，组件里
   `getNode(undefined)`、`useSoleNodeSelected('')` 全部静默失效，表现成「按钮永远不出现」。

