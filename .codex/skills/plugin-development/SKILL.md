---
name: plugin-development
description: 在 plume-canvas（羽画）里从零写一个插件：怎么建包、往节点上/下/左/右挂 UI、注册节点类型、发命令、读设置、存资源、加后台半、调试与收尾。也用来查「某个位置该用哪个 API」「按钮外观为什么和别人不一样」。适用于 packages/plugins 下任意新插件或改插件。
metadata:
  short-description: 写 plume-canvas 插件时照着做
---

# 写 plume-canvas 插件

这份技能只讲**动手时要知道的东西**：哪个 API 放哪、什么绝对不能做。
正式说明在 `apps/docs/`，但那份是给用户看的；这里按「我要做 X」组织，直接给签名和真实文件路径。

## 先选一条路

| 你要做的事 | 读哪篇 |
| --- | --- |
| 新建一个插件包（目录、package.json、vite、单测） | [docs/00-new-plugin.md](./docs/00-new-plugin.md) |
| 在节点上/下/左/右加按钮或面板 | [docs/01-node-regions.md](./docs/01-node-regions.md) |
| 加节点类型（内容 / 端口 / 标题） | [docs/02-node-type.md](./docs/02-node-type.md) |
| 加设置页、存 Key、读用户配置 | [docs/03-settings.md](./docs/03-settings.md) |
| 发命令、加菜单项、绑定快捷键 | [docs/04-commands.md](./docs/04-commands.md) |
| 存/取图片音频视频、建下游节点、连线 | [docs/05-media.md](./docs/05-media.md) |
| 加后台半（路由 / MCP 工具 / 后台文件） | [docs/06-server.md](./docs/06-server.md) |
| 下拉菜单、分层菜单、勾选项怎么不关菜单 | [docs/08-menus.md](./docs/08-menus.md) |
| 调试、热重载、Chrome 实测、提交前检查 | [docs/07-debug-and-ship.md](./docs/07-debug-and-ship.md) |

## 七条铁律（先记这几条，能省掉九成返工）

1. **内容走 props，能力走上下文**。区域组件只收 `{ id, type?, data }`（顶栏插槽里是
   `{ nodeId, data, slotItem }`）；要写节点用 `ctx.get('doc')`，要弹通知用 `ctx.tryGet('notify')`。
   不要在区域组件里 `import` 别的插件的内部模块。
2. **写节点只有一个入口**：`doc.updateNode(id, { data })`（进历史、可撤销、自动落盘）。
   派生缓存（缩略图、波形）用 `doc.updateNodeRuntime`（落盘、不进撤销栈）。
3. **UI 组件按名取**：`useUiComponent('Button')`。不 import 组件库、不写原生 `select`/弹窗、
   不写 `window.confirm` / `alert` / `prompt`（有测试会拦）。
4. **每种副作用都要能被卸载**：用 `ctx.effect(() => off)` 登记；`ctx.nodes.*` / `ctx.slots.register` /
   `ctx.commands.register` 会自动回收，但你自己 `setInterval` / `window.addEventListener` 必须手动收。
5. **前台包只做 UI 与浏览器能力；要密钥、要跨域、要长任务才加后台半**。后台半的产物必须是单文件、
   零第三方依赖（宿主用 `data:` URL 加载，解析不了裸模块名）。
6. **顶栏只有一个外框**。要往已有顶栏加按钮，注册进它的 `*.topToolbar` 插槽；
   插件组件自己**不再套** `.ntp-root`。两样一起犯的结果就是「按钮外面多一个小胶囊」
   （2026-12-03 用户连续两次截图报的同一个问题）。
7. **菜单层级能省就省**。点开以后只有一条选项的菜单是多余的：直接打开真正的操作面板。
   列表超过 8 项要分栏 + 限高，不能铺满屏幕。

## 五个真实样板

- 只改顶栏、加设置页、直连第三方 API：`packages/plugins/plugin-seed-audio-tools/`。
- 顶栏插槽的正确写法（内置按钮 + 插件条目同排）：`packages/plugins/plugin-node-image/src/ImageToolbarShell.vue`。
- 加节点类型 + 命令 + 媒体创建器：`packages/plugins/plugin-node-audio/`。
- 带后台路由 + MCP 工具：`packages/plugins/plugin-node-ui/`（看 `src/server.ts`）。
- 热重载协议与 watch 脚本：`.codex/skills/hot-reload-debug/SKILL.md`。

## 最小骨架（复制就能跑）

顶栏插件（与内置按钮同排、不另起胶囊）：

```ts
// 文件：packages/plugins/my-plugin/src/index.ts
import type { Context, PluginModule } from '@plume-canvas/plugin-sdk'
import { markRaw } from 'vue'
import MyTopEntry from './MyTopEntry.vue'

export const name = 'my-plugin'
export const inject = [] as string[]

export function apply(ctx: Context): void {
  ctx.slots.register('video.topToolbar', {
    id: 'my-plugin/entry',   // 必须是 owner/name 形式
    order: 500,              // 内置：上传 100 / 剪辑 200 / 裁剪 300
    component: markRaw(MyTopEntry),
  })
}

export const myPlugin: PluginModule = { name, inject, apply }
```

条目组件只画按钮，根元素**不要**写 `.ntp-root`：

```vue
<!-- 文件：packages/plugins/my-plugin/src/MyTopEntry.vue -->
<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <Button variant="ghost" size="icon-sm" type="button" title="我的工具">
        <ToolbarIcon :icon="ICON" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start">…</DropdownMenuContent>
  </DropdownMenu>
</template>
```

装进开发宿主：`apps/web/src/dev-plugins.ts` 的 `DEV_PLUGIN_REGISTRY` 加一条；
**`installable` 的插件不要混进来**（有测试拦，见 `appPluginRegistry.test.ts`）。

## 验证顺序

```powershell
pnpm -C packages/plugins/my-plugin typecheck
pnpm -C packages/plugins/my-plugin test
pnpm -C packages/plugins/my-plugin build
pnpm -C apps/web typecheck        # 动到 apps/web 时
```

然后起 `pnpm dev:server`（8865）与 `pnpm dev`（5288），用 @Chrome 实测一遍（方法见 docs/07）。
**外观类改动必须看图确认**，不能只看 DOM 是否存在。

