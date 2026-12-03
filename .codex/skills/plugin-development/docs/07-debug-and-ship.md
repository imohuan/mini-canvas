# 调试与收尾

## 起服务（端口铁律）

```powershell
pnpm dev:server            # 后台 8865
pnpm dev                   # 前端 5288
```

只许这两个端口；被占就关进程再启，不要换号（vite strictPort 会直接报错）。

## 改一版立刻看到（热重载）

```powershell
pnpm -C packages/plugins/my-plugin watch --backend http://127.0.0.1:8865
```

完整的机制、为什么 front 必须指向刚构建的产物、常见 404，见
`.codex/skills/hot-reload-debug/SKILL.md` 与 `apps/docs/plugins/hot-reload.md`。

## 浏览器实测（只用 @Chrome）

1. `cua.getState()` 确认有 Chrome（extension）。
2. `cua.getBrowser({ id })` 绑定并 `nameSession('🔎 插件名字')`。
3. `cua.createBrowserTab(id, 'http://127.0.0.1:5288', { sessionName })`；
   超时先 `cua.listTabs()` 确认页真开了。
4. 等 load 后再等 2 秒（SPA 渲染晚于 load）。
5. 用语义定位点开节点 → 顶栏下拉 → 二级菜单，逐项截图；每步读回 URL / 截图再决定下一步。
6. 需要留给用户看的页面调 `markDeliverable()`；下轮还要用调 `markHandoff()`。

不要用 Playwright 代替真实浏览器目验。只有「要长期回归 + Chrome 已验证」才补 e2e。

### 外观类改动：必须量数字，不能只看「元素在不在」

2026-12-03 的两次返工都是「DOM 存在、但看起来不对」：
按钮外面多一个小胶囊、旁边按钮的 hover 底色是 32px 大圆角。

正确的检查方式（Chrome 里直接跑）：

```js
// 1) 顶栏是不是只有一个外框
document.querySelectorAll('.v2-slot--top .ntp-root').length   // 期望 1
document.querySelectorAll('.ntp-root .ntp-root').length       // 期望 0

// 2) 同排按钮的圆角 / 高度 / hover 底色是否一致
Array.from(document.querySelectorAll('.v2-slot--top button')).map((b) => ({
  title: b.getAttribute('title'),
  slot: b.getAttribute('data-slot'),          // 应该都是 'button'
  radius: getComputedStyle(b).borderRadius,   // 应该都一样，通常 8px
  height: b.getBoundingClientRect().height,
}))

// 3) 子菜单样式有没有真的生效（Teleport 出来的元素，scoped 样式选不中）
getComputedStyle(document.querySelector('[data-slot="dropdown-menu-sub-content"]')).maxHeight
```

再截一张图自己看一遍。用户报的是「看起来」的问题，只回「DOM 里有」等于没修。

## 单测写什么

- 纯函数（解析、提示词、错误翻译、地址判断）：必须单测。
- 装配：用假 ctx 断言「注册到哪个槽 / 哪个区域 / 没顶掉默认」。样例：
  `packages/plugins/plugin-seed-audio-tools/src/__tests__/toolbarWiring.test.ts`。
- 外观约束也值得写一条**读源码**的测试，成本低、能防回归：

  ```ts
  // 插进别人顶栏的入口组件，不能再套外框
  const src = readFileSync(new URL('../MyTopEntry.vue', import.meta.url), 'utf8')
  expect(src).not.toMatch(/class="[^"]*ntp-root/)
  ```

- 不要为了覆盖率去写「镜像实现的假测试」。

## 提交前清单

```powershell
pnpm -C packages/plugins/my-plugin typecheck
pnpm -C packages/plugins/my-plugin test
pnpm -C packages/plugins/my-plugin build
pnpm -C apps/web typecheck
pnpm -C apps/web test
```

另外自查：

- 没有 import `@plume-canvas/ui-kit`（业务插件禁止；主题与组件库自己除外）。
- 没有裸颜色（#fff / rgb(...)）；颜色一律 `var(--ui-*)`。
- 没有 `window.confirm/alert/prompt`。
- 每个 `setInterval` / `addEventListener` 都有对应清理，并登记进 `ctx.effect`。
- 新增插件如果 installable，**没有**混进 `apps/web/src/dev-plugins.ts`
  （`appPluginRegistry.test.ts` 会拦）。
- 插进顶栏的入口组件**没有** `.ntp-root`，并且写了一条测试守着。
- 下拉菜单里没有「只有一条选项」的多余层级；勾选项点了不关菜单。

## 常见坑对照

| 现象 | 原因 |
| --- | --- |
| 区域组件不出现 | region 写成了老词 / attach 的 type 拼错；或组件里自己 v-if 判成 false |
| 顶栏按钮把原有按钮顶掉 | 用了 `registerMode({ topBar })` 做整格替换；日常加按钮应注册进 `*.topToolbar` 插槽 |
| 设置页的开关点了没反应 | `settings.set` 的 key 没在 `Config` 里声明（会抛错） |
| 重装后界面没变 | 热重载上报的 front 指到了安装副本（用 watch 自己发的 dist 地址） |
| 插件装了两次 | `plume.pluginName` 与 `export const name` 不一致 |
| 删插件后按钮还在 | 自己 addEventListener 没清理；改用 `ctx.effect` |
| 打包后报 Failed to resolve module specifier | 后台半 external 了裸模块名；必须内联 |
| 顶栏按钮外面还有一个白色小方块 / 小胶囊 | 入口组件根元素套了 `.ntp-root`；插槽已提供外框，去掉它 |
| 自己的下拉按钮比同排按钮「圆得多」 | `data-slot` 被 `DropdownMenuTrigger as-child` 覆盖，`[data-slot='button']` 规则失效；到 ui-kit 修根因，不要在插件里硬写圆角 |
| 下拉点击一下就消失，没法多选 | 勾选写在 `@update:model-value`；改到 `@select` 里 `preventDefault()` 后再自己切换值 |
| 长列表铺满屏幕 / 被裁掉半行 | 列表没分栏；或 `max-height` 写在了 scoped 样式里（Teleport 元素选不中） |
| 顶栏插槽里的组件永远不显示 | 组件用了 `props.id`，但插槽只给 `nodeId`；改读 `nodeId` |
| 子菜单样式写了却没生效 | 子菜单根元素在 `body` 上，scoped 样式选不中；把面板根元素的样式写到非 scoped `<style>` |
| MCP 工具悬停卡片上一半参数没有说明 | `ctx.mcp.tool` 的 `input` 只写了类型；改成 `{ type, description }`，见 docs/06「参数一定要写说明」 |

