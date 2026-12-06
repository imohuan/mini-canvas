# 画布媒体压缩与 Provider 参考图输入改造 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让画布只加载压缩后的图片变体、不再首帧解码原图；同时让 provider 通过 `mediaInput` 和 `ctx.media` 自行选择原图 URL、压缩后的 data URL 或本地路径。

**Architecture:** 服务端用 `sharp` 按需生成 WebP 显示变体并写入缓存；图片节点在云端资源地址后追加 `?variant=display&max=&q=`，只有编辑、裁剪、导出才使用原图。Provider 契约新增 `mediaInput`，默认行为不变（仍收 data URL）；声明 `url` 的 provider 收到 `url + previewUrl`，并在提交上下文里拿到 `ctx.media` 做压缩和格式转换。

**Tech Stack:** TypeScript、Hono、Vue 3、sharp、Vitest、pnpm workspace。

**Spec:** 本文档「设计摘要」一节（同一文件，执行者读完本摘要后直接按任务执行）。

## 设计摘要

实测证据：

- 画布 `f0303a41fc584a03` 有 19 个节点，其中 18 个图片节点。
- 资源目录 58 个文件、75.9 MB；最大单图 11.5 MB，存在 `16114×7741` 这类超大尺寸。
- 刷新一次实际下载并解码原图约 36.3 MB，另有大量 `HEAD` 请求。
- 画布实际显示的是 160px 缩略图，被拉伸到 420px 左右，所以既卡又糊。
- 当前设置 `imageTier2Zoom=2`、`imageTier3Zoom=2`，导致正常缩放永远落入第三档。

已确认的决定：

1. 原图永远保留；显示和参考图使用派生变体，不改写原文件。
2. 画布显示走服务端 `sharp` 生成的 WebP 变体，不再由浏览器首帧解码原图。
3. 图片插件新增「画布显示最大边」设置，默认 1080；缩小时继续用 512 / 160 两档。
4. Provider 参考图默认仍收 data URL；新 provider 可声明 `mediaInput: 'url'`。
5. 声明 `url` 的 provider 收到 `url`（原图）和 `previewUrl`（压缩后地址）。
6. Provider 通过 `ctx.media` 自行决定：data URL、压缩 data URL、本地路径或可访问 URL。
7. 远程 web2api 仍然需要 Base64，但拿到的是压缩后的几百 KB，而不是 16 MB 原图。

非目标：

- 不把 `GET /api/canvases/:id/resources/:name` 改成永远返回压缩图。
- 不改 `BaseNode.vue`、`MovingHandle.vue`、`BaseTitle.vue`、`CustomEdge.vue`、`ConnectionLine.vue`、`DefaultBackground.vue`。
- 不在本计划里重做视频裁剪、抽帧和音频链路；视频显示变体作为后续独立计划。
- 不改本地 IndexedDB 资源库的存储格式；没有云端变体时继续走现有浏览器缩略图兜底。
- 不改已有动作 id、参数 key 和 provider 文件位置。

## 设置界面视觉规范（2026-12-06 修订）

交互原型：`packages/plugins/plugin-node-image/prototype/tier-timeline.html`

这份 HTML **只作为交互参考，不是最终视觉稿**。搬进设置页时必须按下面几条做：

1. 视觉真源是项目现有的设置组件和主题 token，不是原型里的深色页面、固定橙色 / 黄色 / 蓝色。
2. 外层用 `ShadcnSettingsSection` 的卡片；行距、字号、圆角、控件高度跟随设置页现有规则。
3. 控件从 `@plume-canvas/ui-kit` 取：`Slider`、`NumberField`、`Button`；不手搓原生滑块和输入框。
4. 颜色只读 `--ui-*`，禁止写死 hex。三档不再用蓝 / 橙 / 紫撞色：未选中的区间用 `--ui-accent` 的低透明度（亮色 10% / 18% / 26%，暗色 22% / 30% / 38%）与 `--ui-panel` 混合；选中的整段用实色 `--ui-accent`，文字用 `--ui-on-accent`。
5. 三档标签（低清 / 中清 / 高清）直接写在轨道色块里，点色块就切换档位；尺寸和区间放进可访问名称与下方详情，不再单独做一排切换卡，也不在底部重复一排总览卡。
6. 轨道是 32px 高的分段条，三段按对数刻度分色；只有中 / 高两个 14×38px 竖向手柄可以拖动。刻度只显示最小缩放、`0.5× / 1× / 2×` 和最大缩放，首尾自动左右对齐。
7. 删除预览插画、「对比原图」、白色游标和拖动预览点。详情头部只显示「当前档位 + 生效区间 + 估算解码内存」。
8. 手柄光标必须是 `pointer`，拖动时 `grabbing`；禁止 `ew-resize` / `col-resize` 这类双向箭头。
9. 不新增页面级背景、字体、圆角、按钮样式。亮色、暗色、五档控件尺寸、760px 设置正文和窄窗口都要正常。
10. 设置项继续即时保存，不搬原型里的「保存配置」按钮；也不新增第二套保存状态。
11. 旧的 7 行原始字段不再直接铺在卡片里；数值编辑收进当前档位的属性面板（最大显示边、压缩质量、切换阈值）。
12. 三档按缩放从低到高排列：`160 → 512 → 1080`。低档固定从画布 `minZoom` 开始；中档阈值写 `Tier3Zoom`，高档阈值写 `Tier2Zoom`。
13. 尺寸统一显示为「最大边」一个值。中 / 低档同时写 `Width` 和 `Height`，不让用户再分别理解宽和高。
14. 压缩质量第一版共用 `ThumbQuality`，不新增三份质量字段。

## Global Constraints

- 所有面向用户的文字用中文，短句、直接。
- 原始资源只读，不删除、不覆盖、不重命名。
- 派生地址必须是同源相对路径，不写死 `127.0.0.1` 或端口。
- 只允许画布资源、上传资产和本服务同源地址；禁止任意本地路径、目录穿越和外部域名 SSRF。
- 图片变体最大边限制在 256–4096，质量限制在 40–95。
- 参考图默认最大边 2048，默认质量 82；原图始终保留。
- 图片显示默认最大边 1080；第二档 512；第三档 160；缩略图质量 80。
- 正常画布模式下，云端图片首帧不得请求原图。
- GIF、SVG、AVIF 等暂不保证变体生成；失败时回退原图，不显示破图。
- 修改文件只能用 `apply_patch`。
- 每个任务只暂存本任务改到的文件，禁止 `git add -A`。

## Review Focus

- 透明 PNG 转 WebP 后仍然保留透明区域，不出现黑底或白底。
- `16114×7741` 这类超大图不会把服务端内存打爆；sharp 必须限制输入像素和并发。
  验收实测：1.25 亿像素图缩放耗时 857 ms、进程内存约 66 MB，因此上限从 1 亿改为 3 亿。
- `slot-*` 资源内容变化后，旧变体不能继续命中；缓存键必须包含源文件大小和修改时间。
- 远程 provider 拿不到相对 URL 时，`ctx.media.toDataUrl` 必须仍返回可用的压缩 data URL。
- 旧 provider 不声明 `mediaInput` 时行为完全不变，仍然收到原来的 data URL。
- 路径穿越、外部域名、非法资源名必须被拒绝，不能读到画布目录之外。

---

### Task 1: 服务端图片变体生成与缓存

**Files:**
- Modify: `apps/server/package.json`
- Create: `apps/server/src/media/imageVariant.ts`
- Create: `apps/server/src/media/variantCache.ts`
- Modify: `apps/server/src/routes/canvases.ts`
- Test: `apps/server/src/__tests__/imageVariant.test.ts`
- Test: `apps/server/src/__tests__/canvasVariantRoute.test.ts`

**Interfaces:**
- Consumes: `CanvasResourceStore.read`、`CanvasResourceStore.stat`、`mimeFromName`、`sniffMimeFromHead`
- Produces:
  - `normalizeVariantOptions(query: { max?: string; q?: string; format?: string }): { maxSide: number; quality: number; format: 'webp' | 'jpeg' | 'png' }`
  - `variantCacheKey(input: { canvasId: string; sourceName: string; sourceSize: number; sourceMtimeMs: number; maxSide: number; quality: number; format: string }): string`
  - `isWithinInputLimit(width: number, height: number): boolean`（上限 100,000,000 像素）
  - `renderImageVariant(bytes: Uint8Array, opts: { maxSide: number; quality: number; format: 'webp' | 'jpeg' | 'png' }): Promise<{ bytes: Uint8Array; mime: string; width: number; height: number } | undefined>`
  - `class VariantCache { read(canvasId, key): Promise<Uint8Array | undefined>; write(canvasId, key, bytes): Promise<void> }`
  - Route: `GET /api/canvases/:id/resources/:name?variant=display&max=1080&q=82&format=webp`

- [ ] **Step 1: 写失败测试**

```ts
// apps/server/src/__tests__/imageVariant.test.ts
import { describe, it, expect } from 'vitest'
import sharp from 'sharp'
import { normalizeVariantOptions, variantCacheKey, renderImageVariant } from '../media/imageVariant'

it('夹取非法参数', () => {
  expect(normalizeVariantOptions({ max: '99999', q: '200' })).toEqual({
    maxSide: 4096, quality: 95, format: 'webp',
  })
  expect(normalizeVariantOptions({ max: '1', q: '1' })).toEqual({
    maxSide: 256, quality: 40, format: 'webp',
  })
})

it('缓存键包含源文件版本', () => {
  const base = { canvasId: 'c1', sourceName: 'a.png', sourceSize: 10, sourceMtimeMs: 1, maxSide: 1080, quality: 82, format: 'webp' }
  expect(variantCacheKey(base)).not.toBe(variantCacheKey({ ...base, sourceMtimeMs: 2 }))
  expect(variantCacheKey(base)).not.toBe(variantCacheKey({ ...base, maxSide: 512 }))
})

it('把 4000×3000 缩到最大边 1080 的 WebP', async () => {
  const png = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#f00' } }).png().toBuffer()
  const out = await renderImageVariant(new Uint8Array(png), { maxSide: 1080, quality: 82, format: 'webp' })
  expect(out?.mime).toBe('image/webp')
  expect(Math.max(out!.width, out!.height)).toBe(1080)
  expect(out!.bytes.byteLength).toBeLessThan(png.byteLength)
})

it('透明 PNG 转 WebP 后仍然有 alpha', async () => {
  const png = await sharp({
    create: { width: 10, height: 10, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).png().toBuffer()
  const out = await renderImageVariant(new Uint8Array(png), { maxSide: 512, quality: 82, format: 'webp' })
  expect(out?.mime).toBe('image/webp')
  expect((await sharp(out!.bytes).metadata()).hasAlpha).toBe(true)
})

it('超过输入像素上限的图直接拒绝，不进解码', () => {
  expect(isWithinInputLimit(16114, 7741)).toBe(true)
  expect(isWithinInputLimit(30000, 20000)).toBe(false)
  expect(isWithinInputLimit(4000, 3000)).toBe(true)
})
```

```ts
// apps/server/src/__tests__/canvasVariantRoute.test.ts
it('同一张图第二次请求命中缓存，原图路由不变', async () => {
  // 用 canvasesRoutes 直接 app.request，先上传一张 1200×800 PNG，
  // 第一次 GET ?variant=display&max=512&q=82 返回 image/webp，
  // 第二次 GET 返回相同 ETag；不带 query 的原图 GET 仍返回 image/png 且字节完全一致。
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm -C apps/server exec vitest run src/__tests__/imageVariant.test.ts src/__tests__/canvasVariantRoute.test.ts`
Expected: FAIL，提示 `normalizeVariantOptions` 或 `renderImageVariant` 不存在。

- [ ] **Step 3: 加 sharp 依赖**

Run: `pnpm add sharp -C apps/server`
Expected: `apps/server/package.json` 的 `dependencies` 出现 `sharp`，锁文件更新。

- [ ] **Step 4: 实现 `imageVariant.ts`**

`renderImageVariant` 先读元信息并用 `isWithinInputLimit(width, height)` 判断；超过上限直接返回 `undefined`。然后用 `sharp(bytes, { limitInputPixels: 300_000_000, sequentialRead: true })`，先 `.rotate()` 处理 EXIF 方向，再 `.resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })`，最后按 format 输出：

- webp：`.webp({ quality, alphaQuality: 100, effort: 4 })`
- jpeg：`.jpeg({ quality, mozjpeg: true })`
- png：`.png({ compressionLevel: 8 })`

输入像素超过限制、格式不支持、sharp 抛错时返回 `undefined`，由路由回退原图。

- [ ] **Step 5: 实现 `variantCache.ts`**

缓存目录：`<dataRoot>/cache/media-variants/<canvasId>/`，文件名 `<key>.<format>`。
写入用临时文件 + rename。每次写入后若目录总大小超过 1 GB，按修改时间删除最旧文件直到低于上限。

- [ ] **Step 6: 接入资源路由**

在 `apps/server/src/routes/canvases.ts` 的 GET handler 里，读取 `variant` 查询参数：

- 不是 `display` → 走原来的原图逻辑。
- 是 `display` → 先 `resources.stat` 拿到源文件大小和 mtime，算缓存键。
- 命中缓存 → 直接返回缓存字节。
- 未命中 → 读原图字节，调 `renderImageVariant`，写缓存后返回。
- `renderImageVariant` 返回 `undefined` → 返回原图字节，加响应头 `x-variant-fallback: 1`，
  并且 `cache-control: no-store`（回退是临时状态，修好变体后不能被浏览器继续用旧字节）。
- 返回头：`content-type` 按变体格式，`etag: "v-<key>"`，`cache-control` 对内容哈希源用 `public, max-age=31536000, immutable`，对 `slot-*` 用 `private, max-age=0, must-revalidate`。

- [ ] **Step 7: 运行测试确认通过**

Run: `pnpm -C apps/server exec vitest run src/__tests__/imageVariant.test.ts src/__tests__/canvasVariantRoute.test.ts`
Expected: PASS。

- [ ] **Step 8: 类型检查并提交**

Run: `pnpm -C apps/server typecheck`
Expected: 无错误。

```bash
git add apps/server/package.json pnpm-lock.yaml \
  apps/server/src/media/imageVariant.ts apps/server/src/media/variantCache.ts \
  apps/server/src/routes/canvases.ts \
  apps/server/src/__tests__/imageVariant.test.ts apps/server/src/__tests__/canvasVariantRoute.test.ts
git commit -m "feat(server): add cached image display variants"
```

---

### Task 2: 图片节点改用显示变体，首帧不再加载原图

**Files:**
- Create: `packages/plugins/plugin-node-image/src/displayVariant.ts`
- Modify: `packages/plugins/plugin-node-image/src/thumbTier.ts`
- Modify: `packages/plugins/plugin-node-image/src/nodeImagePlugin.ts`
- Modify: `packages/plugins/plugin-node-image/src/ImageContent.vue`
- Test: `packages/plugins/plugin-node-image/src/__tests__/displayVariant.test.ts`
- Modify: `packages/plugins/plugin-node-image/src/__tests__/imageThumbTier.test.ts`
- Modify: `packages/plugins/plugin-node-image/src/__tests__/imageContentRender.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `?variant=display&max=&q=&format=webp`
- Produces:
  - `displayVariantUrl(src: string, opts: { maxSide: number; quality: number }): string | undefined`
  - `displayMaxSideFor(tier: ThumbTier, cfg: ThumbTierConfig): number`
  - `ThumbTierConfig.displayMaxSide: number`，默认 1080
  - 设置项 `imageDisplayMaxSide`
  - `repairLegacyTierZooms(prefix: string, get: (key: string) => unknown, set: (key: string, value: number) => void): boolean`

- [ ] **Step 1: 写失败测试**

```ts
// displayVariant.test.ts
it('给云端画布资源追加变体参数', () => {
  expect(displayVariantUrl('/api/canvases/c1/resources/abc.png?x=1', { maxSide: 1080, quality: 80 }))
    .toBe('/api/canvases/c1/resources/abc.png?variant=display&max=1080&q=80&format=webp')
})

it('本地 blob / data 地址不改变', () => {
  expect(displayVariantUrl('blob:http://x/1', { maxSide: 1080, quality: 80 })).toBeUndefined()
  expect(displayVariantUrl('data:image/png;base64,AAA', { maxSide: 1080, quality: 80 })).toBeUndefined()
})
```

```ts
// imageContentRender.test.ts 新增
it('云端资源首帧直接用变体地址，不出现原图 src', async () => {
  const html = await render('n1', {
    url: '/api/canvases/c1/resources/abc.png',
    imageWidth: 4000,
    imageHeight: 3000,
  })
  const tag = imgTag(html)
  expect(tag).toContain('variant=display')
  expect(tag).toContain('max=1080')
  expect(tag).not.toContain('src="/api/canvases/c1/resources/abc.png"')
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm -C packages/plugins/plugin-node-image exec vitest run src/__tests__/displayVariant.test.ts src/__tests__/imageContentRender.test.ts`
Expected: FAIL，提示 `displayVariantUrl` 不存在，或 `<img>` 仍是原图地址。

- [ ] **Step 3: 实现 `displayVariant.ts`**

只认 `/api/canvases/<id>/resources/<name>` 形态（允许带同源 origin）。去掉原 query 后重新拼：

```ts
`${origin}/api/canvases/${canvasId}/resources/${name}?variant=display&max=${maxSide}&q=${quality}&format=webp`
```

`displayMaxSideFor` 规则：第一档返回 `cfg.displayMaxSide`，第二档返回 `Math.max(tier2Width, tier2Height)`，第三档返回 `Math.max(tier3Width, tier3Height)`。

- [ ] **Step 4: 扩展档位配置**

`DEFAULT_THUMB_TIERS` 增加 `displayMaxSide: 1080`。
`resolveThumbTiers` 读取 `prefix + 'DisplayMaxSide'`，范围 256–4096。
`thumbTargetFor(1)` 返回 `{ width: cfg.displayMaxSide, height: cfg.displayMaxSide }`，不再返回 `null`。
`thumbTierFields` 增加 `imageDisplayMaxSide`，group 用 `节点/缩略图`，默认 1080。
同时改掉 `thumbTier.ts` 顶部「第 1 档 = 原图」的注释：第一档现在是「画布显示变体」，只有编辑/导出才用原图。

- [ ] **Step 5: 改 `ImageContent.vue` 显示路径**

新增：

```ts
const variantSrc = computed(() => {
  if (editing.value) return ''
  return displayVariantUrl(imageUrl.value, {
    maxSide: displayMaxSideFor(tier.value, tierCfg.value),
    quality: Math.round(tierCfg.value.quality * 100),
  }) ?? ''
})
const displaySrc = computed(() =>
  editing.value
    ? imageUrl.value
    : variantSrc.value || tierImage.value?.url || (variantSrc.value ? '' : imageUrl.value),
)
```

规则：

- 云端资源有变体地址时，`<img>` 只用变体地址。
- 变体地址为空（本地 blob/data）时，保持现有 `tierImage` / 原图兜底。
- 编辑、裁剪、绘制时用原图。
- 变体请求失败一次时，`variantFailed=true` 并回退原图；换图后重置。
- 没有可显示地址且 `imageUrl` 非空时，显示一行「图片加载中…」，不挂空 `<img>`。

- [ ] **Step 6: 跳过变体已覆盖的浏览器缩略图生成**

在现有 `watch([tier, imageUrl, editing, ...])` 开头加：

```ts
if (variantSrc.value) {
  tierImage.value = null
  return
}
```

这样云端资源不再为了第一档解码原图；本地资源仍走原来的 `ThumbCache`。

- [ ] **Step 7: 修正尺寸写回条件**

`onImgLoad` 里把 `showingOriginal` 改成：

```ts
const showingOriginal = editing.value || displaySrc.value === imageUrl.value
```

只有真的加载了原图才写 `imageWidth/imageHeight`。变体图的 naturalWidth 是缩小后的值，不能当原图尺寸。

- [ ] **Step 8: 修正坏的档位阈值**

在 `thumbTier.ts` 增加：

```ts
export function repairLegacyTierZooms(prefix: string, get: (key: string) => unknown, set: (key: string, value: number) => void): boolean
```

当 `tier2Zoom >= 1.9` 且 `tier3Zoom >= 1.9` 时，写回默认 `0.45` / `0.3`，返回 `true`；否则不动。
在 `nodeImagePlugin.ts` 的 `apply(ctx)` 开头调用一次，把 `settings.get/set` 传进去。

- [ ] **Step 9: 运行测试确认通过**

Run: `pnpm -C packages/plugins/plugin-node-image exec vitest run src/__tests__/displayVariant.test.ts src/__tests__/imageThumbTier.test.ts src/__tests__/imageContentRender.test.ts`
Expected: PASS。

- [ ] **Step 10: 类型检查并提交**

Run: `pnpm -C packages/plugins/plugin-node-image typecheck`
Expected: 无错误。

```bash
git add packages/plugins/plugin-node-image/src/displayVariant.ts \
  packages/plugins/plugin-node-image/src/thumbTier.ts \
  packages/plugins/plugin-node-image/src/nodeImagePlugin.ts \
  packages/plugins/plugin-node-image/src/ImageContent.vue \
  packages/plugins/plugin-node-image/src/__tests__/displayVariant.test.ts \
  packages/plugins/plugin-node-image/src/__tests__/imageThumbTier.test.ts \
  packages/plugins/plugin-node-image/src/__tests__/imageContentRender.test.ts
git commit -m "feat(image): render canvas images through display variants"
```

---

### Task 3: 资源字节解析与 `ctx.media` 基础能力

**Files:**
- Modify: `apps/server/src/tasks/resourceResolver.ts`
- Modify: `apps/server/src/store/canvasResources.ts`
- Modify: `apps/server/src/store/assetStore.ts`
- Create: `apps/server/src/tasks/mediaApi.ts`
- Test: `apps/server/src/__tests__/resourceResolverBytes.test.ts`
- Test: `apps/server/src/__tests__/mediaApi.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `renderImageVariant`
- Produces:
  - `makeResolveResourceBytes(deps): (canvasId: string, ref: string) => Promise<{ bytes: Uint8Array; name: string } | undefined>`
  - `CanvasResourceStore.localPath(canvasId: string, name: string): string | undefined`
  - `AssetStore.localPath(name: string): string | undefined`
  - `createMediaApi(input: { canvasId: string; resolveBytes: ...; canvasResources: CanvasResourceStore; assetStore: AssetStore; dataRoot: string; baseUrl?: () => string | undefined }): ProviderMediaApi`

- [ ] **Step 1: 写失败测试**

```ts
// resourceResolverBytes.test.ts
it('画布资源返回字节和文件名', async () => {
  const saved = await canvasResources.save('c1', PNG, '.png')
  const got = await resolveBytes('c1', saved.url)
  expect(got?.name).toBe(saved.hashName)
  expect(got?.bytes).toEqual(PNG)
})

it('别的画布 / 路径穿越 / 外部域名返回 undefined', async () => {
  expect(await resolveBytes('c1', '/api/canvases/c2/resources/abc.png')).toBeUndefined()
  expect(await resolveBytes('c1', '/api/canvases/c1/resources/../x.png')).toBeUndefined()
  expect(await resolveBytes('c1', 'https://evil.example.com/a.png')).toBeUndefined()
})
```

```ts
// mediaApi.test.ts
it('toDataUrl 压缩到最大边', async () => {
  const api = createMediaApi({ canvasId: 'c1', resolveBytes, ... })
  const url = await api.toDataUrl('/api/canvases/c1/resources/big.png', { maxSide: 512, quality: 80 })
  expect(url.startsWith('data:image/webp;base64,')).toBe(true)
  const bytes = Buffer.from(url.split(',')[1], 'base64')
  expect((await sharp(bytes).metadata()).width).toBe(512)
})

it('toLocalPath 不处理时返回原文件路径', async () => {
  expect(await api.toLocalPath('/api/canvases/c1/resources/a.png')).toBe(
    path.join(dataRoot, 'canvases', 'c1', 'resources', 'a.png'),
  )
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm -C apps/server exec vitest run src/__tests__/resourceResolverBytes.test.ts src/__tests__/mediaApi.test.ts`
Expected: FAIL，提示 `makeResolveResourceBytes` / `localPath` / `createMediaApi` 不存在。

- [ ] **Step 3: 拆出字节解析**

把 `makeResolveResourceUrl` 内部的「读画布资源 / 读资产 / 同源自请求」逻辑抽成 `makeResolveResourceBytes`，返回 `{ bytes, name }`。
`makeResolveResourceUrl` 改为调用它并转 data URL，现有测试必须继续通过。

- [ ] **Step 4: 增加安全路径方法**

`CanvasResourceStore.localPath`：校验 `canvasId` 和资源名后返回 `path.join(root, 'canvases', canvasId, 'resources', name)`。
`AssetStore.localPath`：同样只认白名单文件名，返回资产目录内的绝对路径。
两者都不创建文件、不读文件。

- [ ] **Step 5: 实现 `mediaApi.ts`**

```ts
interface ProviderMediaOptions {
  maxSide?: number
  quality?: number
  format?: 'webp' | 'jpeg' | 'png'
}

interface ProviderMediaApi {
  toDataUrl(ref: string, opts?: ProviderMediaOptions): Promise<string>
  toLocalPath(ref: string, opts?: ProviderMediaOptions): Promise<string | undefined>
  toUrl(ref: string, opts?: ProviderMediaOptions & { absolute?: boolean }): string | undefined
  info(ref: string): Promise<{ width?: number; height?: number; bytes?: number; mime?: string } | undefined>
}
```

行为：

- `toDataUrl`：解析不到字节 → 抛 `无法读取参考素材: <ref>`；图片且有 `maxSide/quality/format` → `renderImageVariant` 后转 data URL；否则原字节转 data URL。
- `toLocalPath`：无处理参数且是画布资源/资产 → 返回原文件绝对路径；有处理参数 → 把变体字节写入 `<dataRoot>/cache/provider-refs/<key>.<ext>` 并返回该路径。
- `toUrl`：画布资源返回相对变体 URL；`absolute: true` 时用注入的 `baseUrl()` 拼绝对地址；其他来源返回原 ref。
- `info`：图片用 `imageSizeFromBytes` 和 `mimeFromName`；解析不到返回 `undefined`。

- [ ] **Step 6: 运行测试确认通过**

Run: `pnpm -C apps/server exec vitest run src/__tests__/resourceResolver.test.ts src/__tests__/resourceResolverBytes.test.ts src/__tests__/mediaApi.test.ts`
Expected: PASS，旧 `resourceResolver` 行为不变。

- [ ] **Step 7: 类型检查并提交**

Run: `pnpm -C apps/server typecheck`
Expected: 无错误。

```bash
git add apps/server/src/tasks/resourceResolver.ts \
  apps/server/src/store/canvasResources.ts apps/server/src/store/assetStore.ts \
  apps/server/src/tasks/mediaApi.ts \
  apps/server/src/__tests__/resourceResolverBytes.test.ts apps/server/src/__tests__/mediaApi.test.ts
git commit -m "feat(server): add provider media byte API"
```

---

### Task 4: Provider 契约新增 `mediaInput` 与运行上下文

**Files:**
- Modify: `apps/server/src/providers/types.ts`
- Modify: `apps/server/src/tasks/taskManager.ts`
- Modify: `apps/server/src/server.ts`
- Test: `apps/server/src/__tests__/taskManagerMediaInput.test.ts`

**Interfaces:**
- Consumes: Task 3 的 `createMediaApi`
- Produces:
  - `type ProviderMediaInput = 'dataUrl' | 'url' | 'both'`
  - `Provider.mediaInput?: ProviderMediaInput`
  - `Provider.previewMaxSide?: number`
  - `JobInput.resources[].previewUrl?: string`
  - `JobInput.resources[].dataUrl?: string`（仅 `both` 过渡模式使用）
  - `ProviderRunContext { media: ProviderMediaApi }`
  - `Provider.submit(action, input, signal?, ctx?)`
  - `ActionRunContext { action, input?, media? }`

- [ ] **Step 1: 写失败测试**

```ts
// taskManagerMediaInput.test.ts
it('旧 provider 没声明 mediaInput 时仍收到 data URL', async () => {
  const provider: Provider = {
    id: 'legacy',
    actions: [ACTION],
    async submit(_action, input) {
      seen = input.resources?.[0]?.url
      return { done: true }
    },
  }
  await manager.createJob({
    canvasId: 'c1', nodeId: 'n1', actionId: ACTION.id,
    resources: [{ kind: 'image', url: '/api/canvases/c1/resources/a.png' }],
  })
  expect(seen).toBe('data:image/png;base64,AAA')
})

it('mediaInput=url 时给原图和 previewUrl，不提前转 Base64', async () => {
  const provider: Provider = {
    id: 'modern',
    mediaInput: 'url',
    previewMaxSide: 2048,
    actions: [ACTION],
    async submit(_action, input, _signal, ctx) {
      seen = input.resources?.[0]
      seenDataUrl = await ctx!.media.toDataUrl(input.resources![0]!.url!, { maxSide: 512, quality: 80 })
      return { done: true }
    },
  }
  // 断言 seen.url 是原相对地址、seen.previewUrl 带 variant=display，
  // 且 resolveResourceUrl 没有被调用。
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm -C apps/server exec vitest run src/__tests__/taskManagerMediaInput.test.ts`
Expected: FAIL，提示 `previewUrl` 或 `mediaInput` 不存在。

- [ ] **Step 3: 扩展 provider 类型**

在 `providers/types.ts` 增加 `ProviderMediaInput`、`ProviderMediaApi`、`ProviderRunContext`、`previewUrl`、`mediaInput`、`previewMaxSide`。
`Provider.submit` 增加可选第四参数 `ctx?: ProviderRunContext`。
`ActionDef.submit` 的入参增加 `media?: ProviderMediaApi`。

- [ ] **Step 4: 改 `TaskManager` 的输入准备**

把 `resolveInput` 改成按 provider 声明分流：

- `mediaInput` 缺省或 `'dataUrl'`：保持现状，`url` 转 data URL。
- `'url'`：保留原 `url`；能拼出画布资源变体时加 `previewUrl`；不调用 `resolveResourceUrl`。
- `'both'`：保留原 `url` 和 `previewUrl`，额外加 `dataUrl` 字段给旧代码过渡。

`previewMaxSide` 缺省 2048。

- [ ] **Step 5: 注入运行上下文**

在 `TaskDeps` 增加 `mediaFor?: (canvasId: string) => ProviderMediaApi`。
调用 provider 时传：

```ts
const media = this.deps.mediaFor?.(job.canvasId)
action.submit
  ? action.submit({ action, input, ...(media ? { media } : {}) }, signal)
  : provider.submit(action, input, signal, media ? { media } : undefined)
```

- [ ] **Step 6: 在 server 装配**

在 `apps/server/src/server.ts` 的 `TaskManager` deps 里加 `mediaFor`，用 Task 3 的 `createMediaApi`，传入 `canvasId`、`resolveBytes`、`canvasResources`、`assetStore`、`dataRoot`、`baseUrl`。

- [ ] **Step 7: 运行测试确认通过**

Run: `pnpm -C apps/server exec vitest run src/__tests__/taskManager.test.ts src/__tests__/taskManagerMediaInput.test.ts`
Expected: PASS，旧任务测试全部通过。

- [ ] **Step 8: 类型检查并提交**

Run: `pnpm -C apps/server typecheck`
Expected: 无错误。

```bash
git add apps/server/src/providers/types.ts \
  apps/server/src/tasks/taskManager.ts apps/server/src/server.ts \
  apps/server/src/__tests__/taskManagerMediaInput.test.ts
git commit -m "feat(provider): add mediaInput and media context"
```

---

### Task 5: 三个 web2api provider 改用压缩参考图

**Files:**
- Modify: `apps/server/providers/web2api-image.js`
- Modify: `apps/server/providers/web2api-video.js`
- Modify: `apps/server/providers/web2api-audio.js`
- Modify: `apps/server/src/__tests__/dataProviderWeb2api.test.ts`

**Interfaces:**
- Consumes: Task 4 的 `mediaInput`、`previewUrl`、`ctx.media.toDataUrl`
- Produces: web2api 三个 provider 的 `mediaInput: 'url'`、`previewMaxSide: 2048`，以及配置项 `referenceMaxSide`、`referenceQuality`

- [ ] **Step 1: 写失败测试**

```ts
it('web2api 图片参考素材使用压缩后的 data URL', async () => {
  const p = await load('web2api-image.js')
  const action = p.actions.find((a) => a.nodeTypes?.includes('image'))!
  let sent: any
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({ id: 't1' }), { status: 200 })
  }
  await p.submit(action, {
    canvasId: 'c1', nodeId: 'n1', actionId: action.id,
    resources: [{ kind: 'image', url: '/api/.../a.png', previewUrl: '/api/.../a.png?variant=display&max=2048&q=82' }],
    values: {},
  }, undefined, {
    media: {
      toDataUrl: async () => 'data:image/webp;base64,SMALL',
    },
  } as any)
  expect(sent.params.referenceImages).toEqual(['data:image/webp;base64,SMALL'])
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm -C apps/server exec vitest run src/__tests__/dataProviderWeb2api.test.ts`
Expected: FAIL，`referenceImages` 仍是原图或测试拿不到 `ctx`。

- [ ] **Step 3: 给三个 provider 加声明与配置**

每个 provider 顶层加：

```js
mediaInput: 'url',
previewMaxSide: 2048,
```

配置项增加：

```js
{ key: 'referenceMaxSide', label: '参考图最大边', type: 'number', default: 2048, min: 512, max: 4096, step: 128,
  description: '发给平台前把参考图缩到这条边以内。原图不会被修改。' },
{ key: 'referenceQuality', label: '参考图质量', type: 'number', default: 82, min: 40, max: 95, step: 1,
  description: '参考图压缩质量。数字大更清楚，请求体更大。' },
```

- [ ] **Step 4: 改 `attachRefs` 为异步**

`attachRefs(action, input, params, ctx)`：

- 优先用 `r.previewUrl`，没有再用 `r.url`。
- 调 `await ctx.media.toDataUrl(ref, { maxSide, quality, format: 'webp' })`。
- `ctx` 或 `toDataUrl` 不存在时回退 `r.url`，不破坏旧运行方式。
- 保留 16 个图片、3 个音频的截断规则。

`buildParams` 改为 async，`submit` 里 `await buildParams(...)`。

- [ ] **Step 5: 运行测试确认通过**

Run: `pnpm -C apps/server exec vitest run src/__tests__/dataProviderWeb2api.test.ts`
Expected: PASS，且原有 `referenceImages` 形态测试更新为压缩后的值。

- [ ] **Step 6: 类型检查并提交**

Run: `pnpm -C apps/server typecheck`
Expected: 无错误。

```bash
git add apps/server/providers/web2api-image.js \
  apps/server/providers/web2api-video.js \
  apps/server/providers/web2api-audio.js \
  apps/server/src/__tests__/dataProviderWeb2api.test.ts
git commit -m "feat(web2api): compress reference images before upload"
```

---

### Task 6: 去掉内容寻址资源的重复 HEAD

**Files:**
- Modify: `packages/plugins/plugin-cloud-client/src/cloudResourceAdapter.ts`
- Test: `packages/plugins/plugin-cloud-client/src/__tests__/cloudResourceAdapter.test.ts`

**Interfaces:**
- Consumes: 现有 `isRequestableUrl`、`parseCloudResourceId`、`CONTENT_NAME_RE`
- Produces: `resolveResource` 对 16 位内容哈希资源直接返回 URL，不再 `HEAD`

- [ ] **Step 1: 写失败测试**

```ts
it('内容寻址资源不查 HEAD，直接返回地址', async () => {
  let heads = 0
  const adapter = createCloudResourceAdapter({
    resourceExists: async () => { heads++; return true },
  } as never, 'c1')
  expect(await adapter.resolveResource('c1/0123456789abcdef.png')).toBe(
    '/api/canvases/c1/resources/0123456789abcdef.png',
  )
  expect(heads).toBe(0)
})

it('slot 资源仍然查 HEAD', async () => {
  let heads = 0
  const adapter = createCloudResourceAdapter({
    resourceExists: async () => { heads++; return true },
  } as never, 'c1')
  expect(await adapter.resolveResource('slot-thumb-1')).toBe(
    '/api/canvases/c1/resources/slot-thumb-1.webp',
  )
  expect(heads).toBe(1)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm -C packages/plugins/plugin-cloud-client exec vitest run src/__tests__/cloudResourceAdapter.test.ts`
Expected: FAIL，内容寻址资源仍触发 HEAD。

- [ ] **Step 3: 改 `resolveResource`**

`parseCloudResourceId` 拿到 `hashName` 后：

- `CONTENT_NAME_RE.test(hashName)` → 直接返回 URL。
- 否则（`slot-*`）保留 `HEAD` 存在性检查。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm -C packages/plugins/plugin-cloud-client exec vitest run src/__tests__/cloudResourceAdapter.test.ts`
Expected: PASS。

- [ ] **Step 5: 类型检查并提交**

Run: `pnpm -C packages/plugins/plugin-cloud-client typecheck`
Expected: 无错误。

```bash
git add packages/plugins/plugin-cloud-client/src/cloudResourceAdapter.ts \
  packages/plugins/plugin-cloud-client/src/__tests__/cloudResourceAdapter.test.ts
git commit -m "perf(cloud): skip HEAD for content-addressed resources"
```

---

### Task 7: 文档、全量验证与浏览器实测

**Files:**
- Modify: `apps/docs/plugins/index.md`（补图片节点显示变体说明）
- Modify: `apps/docs/cloud-server/provider-settings.md`（补 `mediaInput`、`ctx.media`、参考图上限）
- No code changes

**Interfaces:**
- Consumes: Task 1–6 的全部产物
- Produces: 用户可见的配置说明和验收证据

- [ ] **Step 1: 更新文档**

在图片节点文档写清：

- 「画布显示最大边」默认 1080，只影响画布显示，不影响原图、导出和下载。
- 编辑、裁剪、绘制时自动使用原图。
- 第二档 / 第三档仍然可配。

在 provider 文档写清：

- `mediaInput` 三种取值和默认行为。
- `url` 与 `previewUrl` 分别是什么。
- `ctx.media.toDataUrl` / `toLocalPath` / `toUrl` / `info` 的用途。
- 参考图默认最大边 2048、质量 82，原图不改。

- [ ] **Step 2: 跑全量相关测试**

Run:

```bash
pnpm -C apps/server test
pnpm -C packages/plugins/plugin-cloud-client test
pnpm -C packages/plugins/plugin-node-image test
pnpm -C apps/server typecheck
pnpm -C packages/plugins/plugin-cloud-client typecheck
pnpm -C packages/plugins/plugin-node-image typecheck
```

Expected: 全部 PASS，无类型错误。

- [ ] **Step 3: 启动本地服务**

Run:

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Users\Administrator\Desktop\启动plume-canvas-server.ps1" -Port 8865
```

Expected: 8865 端口可访问，画布页能打开。

- [ ] **Step 4: 用 Chrome 实测这张画布**

用 `cua_repl` + Chrome 打开：

`http://127.0.0.1:8865/#/canvas/f0303a41fc584a03`

在页面里执行并记录：

```js
performance.getEntriesByType('resource')
  .filter((e) => /\/api\/canvases\/.*\/resources\//.test(e.name))
  .map((e) => ({ url: e.name, bytes: e.transferSize, initiator: e.initiatorType }))
```

验收：

- 原图 PNG 的 GET 数量为 0（允许 1 次失败回退，但正常情况必须是 0）。
- 变体请求返回 `image/webp`，自然宽度不超过当前设置的最大边。
- 100% 缩放时不再出现 160px 图片被放大。
- 拖拽、缩放保持约 60fps。
- 页面控制台无资源 404、无 sharp 报错。

- [ ] **Step 5: 验证 provider 请求**

在画布上放一张 10 MB 以上的参考图，提交一次图片生成任务，打开 provider 调用记录：

```bash
ls .plume/provider-calls
```

验收：

- `referenceImages` 仍是 `data:` 开头。
- Base64 解码后的图片最大边不超过 2048。
- 请求体大小从原来的十几 MB 降到 1 MB 以内或接近。
- 原图文件仍在画布资源目录，字节未变。

- [ ] **Step 6: 清理临时文件并提交文档**

删除本次验证产生的临时日志、截图和测试目录。

```bash
git add apps/docs/plugins/index.md apps/docs/cloud-server/provider-settings.md
git commit -m "docs: document canvas media variants and provider media input"
```

---

### Task 8: 设置界面交互式档位时间轴

**Files:**
- Create: `packages/plugins/plugin-theme-components/src/components/settings/tierTimeline.ts`
- Create: `packages/plugins/plugin-theme-components/src/components/settings/TierTimelineSettings.vue`
- Modify: `packages/plugins/plugin-theme-components/src/components/settings/tierSection.ts`
- Modify: `packages/plugins/plugin-theme-components/src/components/settings/settings/SettingsContent.vue`
- Modify: `packages/plugins/plugin-theme-components/src/components/settings/PluginSettingsContent.vue`
- Modify: `packages/plugins/plugin-node-image/src/thumbTier.ts`
- Test: `packages/plugins/plugin-theme-components/src/components/settings/__tests__/tierTimeline.test.ts`
- Test: `packages/plugins/plugin-theme-components/src/components/settings/__tests__/tierSection.test.ts`

**Interfaces:**
- Consumes: 设置页现有的 `SettingsPanelSource`、`ShadcnSettingsSection`、`Slider`、`NumberField`。
- Produces:
  - `DisplayMaxSide` 设置字段，默认 `1080`，范围 `256–4096`。
  - `tierTimelineModel(prefix, get, minZoom)`：返回三档尺寸、阈值、质量和区间。
  - `TierTimelineSettings.vue`：替换旧的只读三卡预览。

- [ ] **Step 1: 补设置字段**

在 `thumbTier.ts` 的 `ThumbTierConfig`、`DEFAULT_THUMB_TIERS`、`resolveThumbTiers`、
`thumbTierFields`、`thumbTierKeys` 里加入 `displayMaxSide` / `DisplayMaxSide`。
默认 `1080`，范围 `256–4096`，归到「节点/缩略图」。

- [ ] **Step 2: 写纯逻辑模型**

`tierTimeline.ts` 只做取值、排序、夹取和格式化，不碰 Vue：

- 低档最大边 = `max(Tier3Width, Tier3Height)`
- 中档最大边 = `max(Tier2Width, Tier2Height)`
- 高档最大边 = `DisplayMaxSide`
- 低档阈值 = 画布 `minZoom`（默认 `0.2`）
- 中档阈值 = `Tier3Zoom`
- 高档阈值 = `Tier2Zoom`
- 阈值必须满足 `minZoom < 中档阈值 < 高档阈值 <= 3`
- 质量共用 `ThumbQuality`

旧配置 `Tier2Zoom >= 1.9 && Tier3Zoom >= 1.9` 时，模型按 `0.45 / 0.3` 展示，
后续由 Task 2 的 `repairLegacyTierZooms` 写回。

- [ ] **Step 3: 画时间轴**

`TierTimelineSettings.vue` 用设置卡片内部的样式画：

- 横向轨道 = 画布缩放 `minZoom – 3.00×`，按对数刻度排。
- 三角形 = 中 / 高档切换点；拖动时写 `Tier3Zoom` / `Tier2Zoom`。
- 低档三角形固定在 `minZoom`，不能拖。
- 选中档位的区间用 `--ui-accent` 描边和浅底高亮。
- 白色游标只用于「预览缩放」，不写设置。
- 三档颜色分别用 `--ui-info`、`--ui-warn`、`--ui-accent`；不写死 hex。

- [ ] **Step 4: 属性面板与三档总览**

选中一档后显示：

- 最大边：`Slider + NumberField`，范围 `64–4096`，步进 `16`。
- 压缩质量：`Slider + NumberField`，共用 `ThumbQuality`，范围 `1–100`。
- 切换阈值：中 / 高档可改；低档禁用并显示「固定从最小缩放开始」。
- 估算解码内存：`最大边² × 4 / 1024 / 1024` MB。
- 一个跟随主题的示例预览，不加载外部图片。
- 下方三张紧凑总览卡：低清 / 中清 / 高清，点卡片等同点三角形。

- [ ] **Step 5: 接入设置页**

`SettingsContent.vue` 在 `tierSectionSpec(section.key)` 命中时渲染
`TierTimelineSettings`，不再渲染该 section 的原始 7 行字段。
非分档 section 保持原样。

`PluginSettingsContent.vue` 的 `SETTINGS_TIER_PREVIEW` 改为提供新组件，
旧的 `TierTierPreview.vue` 删除，避免两套预览同时存在。

- [ ] **Step 6: 补测试**

至少覆盖：

- 三档排序和阈值夹取。
- 旧坏配置 `2 / 2` 不会把两个三角形叠在一起。
- 改低 / 中 / 高档最大边时写入正确的 key。
- 改阈值只写 `Tier3Zoom` / `Tier2Zoom`。
- 分档 section 不再渲染原始字段行。

- [ ] **Step 7: 类型检查与测试**

Run:

```bash
pnpm -C packages/plugins/plugin-theme-components test
pnpm -C packages/plugins/plugin-theme-components typecheck
pnpm -C packages/plugins/plugin-node-image test
pnpm -C packages/plugins/plugin-node-image typecheck
pnpm -C apps/web typecheck
```

Expected: 全部 PASS，无类型错误。

- [ ] **Step 8: Chrome 实测**

在 `http://localhost:5288` 打开画布，进入「设置 → 画布 → 节点」：

- 亮色、暗色各看一次。
- 760px 正文和窄窗口各看一次。
- 拖动中 / 高档三角形，确认区间和属性面板同步。
- 改最大边、质量、阈值，刷新页面确认设置真的保存。
- 确认旧字段行不再出现，页面没有第二套保存按钮。

- [ ] **Step 9: 提交**

只暂存本任务文件，禁止 `git add -A`。

```bash
git add packages/plugins/plugin-theme-components/src/components/settings/tierTimeline.ts \
  packages/plugins/plugin-theme-components/src/components/settings/TierTimelineSettings.vue \
  packages/plugins/plugin-theme-components/src/components/settings/tierSection.ts \
  packages/plugins/plugin-theme-components/src/components/settings/settings/SettingsContent.vue \
  packages/plugins/plugin-theme-components/src/components/settings/PluginSettingsContent.vue \
  packages/plugins/plugin-node-image/src/thumbTier.ts \
  packages/plugins/plugin-theme-components/src/components/settings/__tests__/tierTimeline.test.ts \
  packages/plugins/plugin-theme-components/src/components/settings/__tests__/tierSection.test.ts
git commit -m "feat(settings): replace image tier fields with interactive timeline"
```

---

## 执行结果（2026-12-06）

- 已完成：显示变体、`ctx.media`、provider `mediaInput`、预览图压缩、内容寻址资源跳过 HEAD、超大图上限与回退不缓存。
- 本机 Chrome 实测（缓存已禁用，画布 `f0303a41fc584a03`）：
  - 20% 档 14 张图全部请求 `?variant=display&max=160`，全部 200 / `image/webp`，原图请求 0 次，总计约 190 KB。
  - 100% 档 14 张图全部请求 `?variant=display&max=1080`，全部 200 / `image/webp`，原图请求 0 次；图片自然尺寸最大边均 ≤ 1080。
  - 缩放手势下 rAF 平均 17.1 ms（约 58fps），p95 16.8 ms；空闲 16.6 ms。
  - 控制台无资源 404、无 sharp 报错；只剩 `cloud-client` 轮询 `Failed to fetch`（离线/缓存禁用环境，与本次改动无关）。
- 服务端直接请求：12 MB 原图 `?max=512` 返回 512×512 WebP 约 105 KB；16114×7741 大图返回 512×246 WebP 约 4.3 KB；原图字节不变。
- 测试：媒体相关用例全绿；`apps/server` 全量 1223 条中 1221 条通过，2 条失败为既有的 `agentChatTask` 流式时序用例（相关代码本次未改）；三个包 typecheck 全绿。

---

## 后续独立计划（不在本次范围）

1. 视频显示变体：服务端用 ffmpeg 抽一张不超过 `videoDisplayMaxSide` 的海报，画布只加载海报，点播放才加载视频。
2. 本地 IndexedDB 资源库的变体缓存：没有 cloud-server 时也能跨会话复用压缩图。
3. Provider 参考视频/音频的压缩策略：视频抽首帧或转码，音频保持原样。

