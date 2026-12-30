# 案例 3 · 命令与快捷键（mod+m 式）

想让某个动作能被快捷键、菜单、面板同时触发？用 `ctx.commands.register` 注册一条命令
（带 `keys` 快捷键），把"现在是什么状态"放进一个**模块级响应式状态**里 —— 命令、徽标、
设置面板都读写同一份 `ref`，谁改都立刻一致。真实参照是小地图插件：`miniMapState.ts` 导出模块级
`miniMapVisible = ref(true)`，`miniMapPlugin.ts` 的 `mod+m` 命令切换它并同步 settings，
`MiniMapOverlay.vue` 用 `useMiniMapVisible()` 读同一份状态（它**不再**上架 `mini-map` 服务）。

## 这个案例能做到什么

装上后你会看到：画布右上角一个小徽标，写着"已放大/已缩小"；按 `Ctrl+M`（Mac 上
`Cmd+M`）在两种状态间切换，徽标跟着变 —— 因为徽标和命令读的是同一份模块级 `ref`。
设置面板里的"已放大"开关也是同一个值：面板改它、快捷键改它，三处永远同步
（小地图就是这样做的：快捷键、⚙ 面板开关、状态栏按钮三个入口共用一个 `miniMapVisible`）。

## 完整代码

目录就这几个文件：

    my-zoom-toggle/
    ├── package.json            # 插件清单
    └── src/
        ├── zoomState.ts        # 模块级 ref：唯一事实源 + set / toggle / use
        ├── index.ts            # 插件入口：Config 初值 + 与 settings 双向同步 + 注册命令
        └── ZoomBadge.vue       # 读 useZoomed() 的小徽标（纯展示）

```json
// 文件：my-zoom-toggle/package.json
// 插件清单：元信息段照抄 mini-map 的写法
{
  "name": "my-zoom-toggle",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "plume": {
    "title": "缩放切换",
    "description": "Ctrl/Cmd+M 切换画布放大/缩小状态",
    "pluginName": "my-zoom-toggle",
    "installable": true
  },
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "exports": {
    ".": { "types": "./src/index.ts", "default": "./src/index.ts" },
    "./*": "./src/*"
  },
  "scripts": { "typecheck": "tsc --noEmit" },
  "dependencies": {
    "@plume-canvas/plugin-sdk": "workspace:*"   // Config、命令注册都在这层
  },
  "peerDependencies": {
    "@plume-canvas/canvas-render": "workspace:*", // ZoomBadge.vue 要 useCanvasRender（真实插件里可省）
    "vue": "^3.5.34"
  },
  "devDependencies": {
    "typescript": "~6.0.2",
    "vue": "^3.5.34"
  }
}
```

```ts
// 文件：my-zoom-toggle/src/zoomState.ts
// 模块级响应式状态：命令、徽标组件都读写这一份（ES 模块单例）
import { computed, ref } from 'vue'

// ① 唯一事实源：一个布尔字段。命令、徽标、设置面板都读它
export const zoomed = ref(false)

export function setZoomed(value: boolean): void {
  zoomed.value = value
}

/** 切换并返回新值（命令与组件共用的唯一动作） */
export function toggleZoomed(): boolean {
  zoomed.value = !zoomed.value
  return zoomed.value
}

/** 给同包组件读的只读视图（computed 让模板跟着自动更新） */
export function useZoomed(): { readonly value: boolean } {
  return computed(() => zoomed.value)
}
```

```ts
// 文件：my-zoom-toggle/src/index.ts
// 插件入口：声明 Config → 读初值 → 与 settings 双向同步 → 注册带快捷键的命令
import type { ConfigSchema, Context, PluginModule } from '@plume-canvas/plugin-sdk'
import { setZoomed, toggleZoomed } from './zoomState'

export const name = 'my-zoom-toggle'
export const inject = [] as string[]  // 只动自己的状态，不读写画布数据，无需硬依赖

// ② 声明 Config（模块级导出）：内核登记进 settings store，字段类型/默认值/分组都在这
export const Config = {
  myZoomed: {
    type: 'boolean',
    default: false,
    label: '已放大',
    description: '由 Ctrl/Cmd+M 切换；也可在设置面板里改。',
    group: '常规/缩放徽标',
  },
} satisfies ConfigSchema

export function apply(ctx: Context): void {
  // ③ 初始值：从 settings 读（没有 settings 服务或没改过时用 false）
  const settings = ctx.tryGet<{
    get(k: string): unknown
    set(k: string, v: string | number | boolean): boolean
    onChange(cb: (key: string, value: unknown) => void): { dispose(): void }
  }>('settings')
  const v = settings?.get('myZoomed')
  setZoomed(typeof v === 'boolean' ? v : false)

  // ④ 面板 → 状态：设置面板改了同一份 settings，状态立刻跟上
  if (settings) {
    const off = settings.onChange((key, next) => {
      if (key === 'myZoomed' && typeof next === 'boolean') setZoomed(next)
    })
    // settings 服务活得比插件久，监听要自己包 ctx.effect 清理
    ctx.effect(() => () => off.dispose())
  }

  // ⑤ 状态 → 面板：命令切换后把新值写回 settings（没有 settings 服务时跳过，徽标仍跟着变）
  const syncToSettings = (next: boolean): void => {
    if (settings && settings.get('myZoomed') !== next) settings.set('myZoomed', next)
  }

  // ⑥ 注册命令：id 全局唯一；keys 是快捷键；run 是按下 / 调用时执行的函数
  ctx.commands.register({
    id: 'my-zoom:toggle',        // 习惯用 "插件名:动作"，天然防撞名
    title: '切换画布缩放',         // 菜单 / 快捷键帮助面板会显示
    keys: ['mod+m'],             // mod = Ctrl（Windows）或 Cmd（Mac），内核统一处理
    order: 80,                   // 同键冲突时 order 小的赢；不是抢手键可以不写
    run: () => {
      const next = toggleZoomed()
      syncToSettings(next)
    },
  })
}

// 兼容装配列表的出口（Config 随模块声明，内核装配时校验并登记设置面板）
export const zoomTogglePlugin: PluginModule = { name, inject, Config, apply }
```

```vue
<!-- 文件：my-zoom-toggle/src/ZoomBadge.vue -->
<!-- 读模块级状态的徽标：演示"状态一变 UI 就变"，宿主不用写任何同步代码 -->
<script setup lang="ts">
import { useZoomed } from './zoomState'

// computed 只读视图：模板里自动解包，zoomed 变化 → 徽标重渲染
const zoomed = useZoomed()
</script>

<template>
  <div class="badge">{{ zoomed ? '已放大' : '已缩小' }}（Ctrl/Cmd+M 切换）</div>
</template>

<style scoped>
.badge { position: absolute; right: 12px; top: 12px; padding: 2px 8px;
  border-radius: 6px; background: rgb(0 0 0 / 0.55); color: #fff; font-size: 12px; }
</style>
```

## 每一步在干什么

**① 状态只有一个字段，住在模块级 `ref` 里。** 状态越少越容易保证一致。小地图就是
`miniMapState.ts` 里 `export const miniMapVisible = ref(true)`，命令、浮层、设置同步都 import
这同一个 `ref`；不再上架一个 `mini-map` 服务，也就不需要 `ctx.inject`。

**② `Config` 是模块级导出。** 内核激活插件时校验 `Config`，把字段初值登记进 settings store，
设置面板按 `group` 自动长出控件。字段名带插件前缀（`myZoomed`），避免和别的插件抢键。

**③ 初始值用 `ctx.tryGet('settings')` 读。** settings 服务是**可选的** —— 没装配设置面板的宿主
照样能用快捷键，所以不写进 `inject`，用 `tryGet` 探测。未声明或没改过的键会回落 Config 默认值。

**④ 面板 → 状态：`settings.onChange`。** 用户在设置面板改开关 → settings 发出变更 → 回调里
调 `setZoomed` 写回同一份 `ref`。settings 服务活得比插件久，所以它的 `onChange` 句柄要用
`ctx.effect(() => () => off.dispose())` 包着清（只有插件自己注册的东西才随 scope 自动回收）。

**⑤ 状态 → 面板：`syncToSettings`。** 命令切换后把新值写回 settings，面板开关跟着变；
`settings.get` 已经是新值时不必重复 `set`。小地图的 `syncVisibleToSettings` 就是这一条。

**⑥ `commands.register` 带 `keys`。** 快捷键不是插件自己 `addEventListener('keydown')` ——
渲染层 `useCanvasKeyboard.ts` 统一绑 keydown、调 `findCommandByKeys` 按命令列表分发（见真实出处表）。
插件零 DOM 代码，卸载时命令随 scope 自动注销，按键自动失效。语法：`mod` = `ctrl` 或 `meta`
任一（跨平台）；主键大小写不敏感；`when` 条件不满足的命令让位；同键冲突时 `order` 小的赢。

**想手动触发命令？** `ctx.get('canvas').runCommand('my-zoom:toggle')` —— 快捷键、菜单、右键、
宿主按钮都走这一条路。内核预注册了 `command:delete`（数据层），渲染层分发的也是这套；你自己
的命令注册后自动进入同一个列表，快捷键帮助面板会把它列出来。

**CommandDef 常用字段速查**（全部见 `packages/engine/kernel/src/command.ts:13`）：

| 字段 | 必填 | 作用 |
| --- | --- | --- |
| `id` | 是 | 全局唯一标识，撞名抛错 |
| `run(ctx, ...payload)` | 是 | 执行体；payload 来自 `execute(id, …)` 的后续参数 |
| `title` | 否 | 菜单/快捷键面板显示的名称 |
| `keys` | 否 | 快捷键（如 `['mod+m']`）；宿主统一绑键分发 |
| `when` | 否 | 使能条件；false 时 execute 空转、同键命令让位 |
| `order` | 否 | 同键冲突时越小越优先；不写视作最后 |
| `icon`/`group`/`areas` | 否 | 菜单/工具栏插件的展示元数据 |

一次按键从"按下"到"执行"的完整链路：

    用户按下 Ctrl+M
      → 渲染层 useCanvasKeyboard 的 window keydown 监听收到事件
        → findCommandByKeys(commands.listCommands(), 事件, executeContext) 找命中的命令
          （keys 匹配 + when 满足 + order 最小）
            → execute(id) → 你的 run(ctx) 执行 → toggleZoomed() 改模块级 ref
              → useZoomed() 的 computed 自动重算 → 徽标重渲染

你在插件里写的只有"注册命令"和"改状态"两件事，其余全是宿主的。

## 仓库里的真实出处

| 真实文件 | 对应示例 | 行为 |
| --- | --- | --- |
| `packages/plugins/plugin-mini-map/src/miniMapState.ts:7` | 步骤 ① | `export const miniMapVisible = ref(true)` + `setMiniMapVisible` / `toggleMiniMapVisible` / `useMiniMapVisible` —— 模块级 `ref` 是唯一事实源，不上架服务 |
| `packages/plugins/plugin-mini-map/src/miniMapPlugin.ts:32` | 初值 | `const initial = miniMapConfigFrom(ctx)` 后 `setMiniMapVisible(initial.miniMapVisible)` —— 设置项只管持久化 |
| `packages/plugins/plugin-mini-map/src/miniMapPlugin.ts:38` | 面板 → 状态同步 | `settings.onChange((key, v) => { if (key === 'miniMapVisible' && typeof v === 'boolean') setMiniMapVisible(v) })`，并用 `ctx.effect` 清理监听 |
| `packages/plugins/plugin-mini-map/src/miniMapPlugin.ts:44` | 状态 → 面板同步 | `syncVisibleToSettings(v)`：命令切换后把新值写回 settings，面板开关跟着变（两个方向都通） |
| `packages/plugins/plugin-mini-map/src/miniMapPlugin.ts:58` | 命令 | `ctx.commands.register({ id: 'mini-map:toggle', title: '切换小地图', keys: ['mod+m'], order: 80, icon: 'minimap', run: () => { const next = toggleMiniMapVisible(); syncVisibleToSettings(next) } })` |
| `packages/plugins/plugin-mini-map/src/MiniMapOverlay.vue:63` | 组件读取 | `const visible = useMiniMapVisible()` —— 组件读同一份模块级状态（不 `ctx.get` 服务） |
| `packages/engine/kernel/src/command.ts:13` | CommandDef 全字段 | `{ id, title?, run, keys?, when?, icon?, order?, … }` —— 快捷键只是命令上一个可选字段 |
| `packages/engine/kernel/src/command.ts:178` | `mod` 语义 | `mod = ctrl 或 meta 任一（跨平台）`，主键大小写不敏感 |
| `packages/engine/kernel/src/command.ts:223` | 同键冲突规则 | `when 不满足 = 让位`；`order 小的赢`（越小越优先） |
| `packages/engine/canvas-render/src/host/canvas-host/useCanvasKeyboard.ts:17` | 快捷键分发端 | `findCommandByKeys(commands.listCommands(), e, opts.executeContext())` —— 渲染层统一分发，插件不自己绑 keydown |
| `packages/plugins/plugin-mini-map/src/miniMapPlugin.ts:50` | 专用槽（配套） | 小地图本体注册在 `mini-map` 专用槽；`visible` 为 false 时组件自己隐藏 —— 显隐不靠卸载插件 |

## 常见坑

- **别自己 `window.addEventListener('keydown', …)`**。宿主统一分发命令快捷键；你自己绑会和宿主
  抢事件（输入框打字、别的插件命令都可能被你拦掉），卸载还得自己清理。正确做法：把按键写进命令的
  `keys`，分发交给宿主。
- **共享状态必须是响应式的**。命令改了 `zoomed.value`，但徽标读的是普通 JS 对象，
  Vue 不知道它变了。像 `miniMapState.ts` 那样用模块级 `ref`（或 `reactive`）持有共享状态，
  组件经 `useXxx()` 的 `computed` 读它；并且状态放在单独模块里，避免 index.ts ↔ 组件循环 import。
- **命令 id 撞名会响亮抛错**。内核 CommandRegistry 对重复 id 抛错，装配失败、插件进 FAILED。
  用 `插件名:动作` 命名（`my-zoom:toggle`）就不怕撞。
- **两个方向的同步都要写**。只写"面板改 → 状态变"不写"命令改 → 面板变"，用户按快捷键后
  面板开关和实际状态对不上。mini-map 两个方向都写了：`settings.onChange` 收面板的改动，
  `run` 里调 `syncVisibleToSettings` 把改动推回面板。
- **别忘了清 settings 监听**。`settings` 是宿主级服务，不会随插件卸载回收；用
  `ctx.effect(() => () => off.dispose())` 挂在插件 scope 上，热重载时旧监听才不会泄漏。
