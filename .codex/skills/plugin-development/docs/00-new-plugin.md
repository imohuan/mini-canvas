# 新建插件包

## 目录形状

```text
packages/plugins/plugin-my-thing/
  package.json
  tsconfig.json
  vite.config.ts
  vitest.config.ts
  src/
    index.ts            # 插件入口：name / inject / Config? / apply
    env.d.ts            # *.vue、vite/client 的类型垫片
    *.vue
    __tests__/*.test.ts
```

## package.json 必填项

```json
{
  "name": "@plume-canvas/plugin-my-thing",
  "type": "module",
  "plume": {
    "title": "界面上显示的名字",
    "description": "一句话说明它装完多出什么",
    "pluginName": "my-thing",
    "installable": true,
    "web": { "entry": "dist/web.js" },
    "changelog": { "0.1.0": "首个版本：做了什么" }
  },
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "scripts": {
    "build": "vite build",
    "test": "vitest run",
    "typecheck": "tsc --noEmit",
    "watch": "node scripts/watch.mjs"
  },
  "peerDependencies": { "vue": "^3.5.34" }
}
```

规则：

- `plume.pluginName` = 内核里的插件名，**必须和 `index.ts` 的 `export const name` 一致**，
  重装与卸载都按它找。不一致的典型症状是「装了两次、界面出现两份」。
- `installable: true` 表示能从清单 / 市场装卸。
- `plume.changelog` 按版本号写「这个版本更新了什么」，更新页会在描述下面单独一行展示；
  值可以是一段文字或字符串数组，按行拼起来。键写要发布的版本号。
- 是不是「自带件」不在插件 `package.json` 里写 `plume.builtin`：由项目在
  `apps/server/src/plugins/builtinPlugins.ts` 里登记（同一个插件在不同发行版可以归属不同）。
  宿主启动时只认这份项目清单。
- 有后台半时加 `"server": { "entry": "dist/server.js" }`，构建脚本要额外打单文件（见 docs/06）。

## vite.config.ts

照抄 `packages/plugins/plugin-node-audio/vite.config.ts`。三个要点：

```ts
plugins: [vue(), cssInjectedByJs()],
build: {
  lib: { entry: 'src/index.ts', name: 'PlumePluginMyThing', formats: ['umd'], fileName: () => 'web.js' },
  rollupOptions: {
    external: ['vue', '@vue-flow/core', '@plume-canvas/editor', '@plume-canvas/kernel',
      '@plume-canvas/plugin-sdk', '@plume-canvas/canvas-data', '@plume-canvas/canvas-render',
      '@plume-canvas/ui-kit'],
    output: { globals: { /* 与 external 一一对应 */ } },
  },
  cssCodeSplit: false,
}
```

- **必须 external**：这些包宿主只允许一份，打进插件会出双实例（Vue 双实例的表现是响应式失效）。
- `cssInjectedByJs()` 让 `.vue` 的样式随 JS 内联，宿主只加载一个文件。
- 依赖方向只能是 `kernel ← canvas-data ← canvas-render ← plugins`；
  插件**不许** `import` `plugin-theme-components` 或别的业务插件。

## 入口约定

```ts
export const name = 'my-thing'
export const inject = [] as string[]          // 硬依赖的服务名；缺了会停在 PENDING
export const Config = { /* 可选，见 docs/03 */ }
export function apply(ctx: Context, config?: MyConfig): void { /* 注册一切 */ }
export const myThingPlugin: PluginModule = { name, inject, Config, apply }
```

- 可选依赖（主题可能没装）用 `ctx.tryGet('xxx')`，不要写进 `inject`。
- 需要「服务晚于插件出现」时（例如 `nodeToolbar` 由宿主注入），
  用有限次数的 `setInterval` 重试 + `ctx.effect(() => clearInterval(timer))`，
  参考 `plugin-node-audio/src/nodeAudioPlugin.ts` 的 `registerToolbar`。
- dev 热重载出口（可选）：

```ts
if (import.meta.hot) {
  import.meta.hot.accept((mod) => {
    const api = (globalThis as { Plume?: { reloadPlugin(n: string, mod: unknown): void } }).Plume
    const next = mod as { myThingPlugin?: unknown } | undefined
    if (api && next?.myThingPlugin) api.reloadPlugin('my-thing', next.myThingPlugin)
  })
}
```

## 注册到宿主

| 宿主 | 怎么加 |
| --- | --- |
| 本地开发（`pnpm dev`） | `apps/web/src/dev-plugins.ts` 的 `DEV_PLUGIN_REGISTRY`，写 `kind` 与理由 |
| 发布形态 | 由 `cloud-server` 的 `plugin-catalog.json` 发现；包要有 `plume.web.entry` 且 `pnpm build` 过 |
| 调试单个插件 | 用热重载 watch（`.codex/skills/hot-reload-debug/SKILL.md`） |

