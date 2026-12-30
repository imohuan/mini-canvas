/**
 * @plume-canvas/web 的装配清单。
 *
 * **dev 与 build 是两条路**（用户口径 2026-11-11）：
 * - dev：`dev-plugins.ts` 里直接 import 插件源码 —— 改完立刻热更，方便调插件；
 * - build：界面包不含任何插件，全部由 cloud-server 的清单在启动时装载（`remote-plugins.ts`）。
 *
 * 所以本文件（build 也会用到）刻意**不 import 任何 @plume-canvas/plugin-***；
 * 一旦这里出现插件 import，Rollup 就会把它们打进界面包，正是要避免的事。
 *
 * 插件是否「自带」由项目配置决定（cloud-server 的 `src/plugins/builtinPlugins.ts`），
 * 不由插件自己在 package.json 里写 `plume.builtin`。
 */
import type { CanvasNode, StorageAdapter } from '@plume-canvas/canvas-data'
import type { PluginModule } from '@plume-canvas/kernel'
import { LocalStorageAdapter } from '@plume-canvas/canvas-data'

/**
 * 兼容导出：这一版成品应用**没有静态插件清单**。
 * - dev：插件源码清单在 `dev-plugins.ts`，由 `resolveAppPlugins()` / `resolveCanvasPlugins()` 动态 import；
 * - build：界面包不含任何插件，启动时从 cloud-server 的 `/plugin-catalog.json` 装载（`remote-plugins.ts`）。
 *
 * 所以这里恒为空数组。新代码请用 `resolveAppPlugins()` / `resolveCanvasPlugins()`；
 * 保留该导出只为不破坏已发布的 `@plume-canvas/web` 调用方。
 */
export const APP_PLUGINS: PluginModule[] = []

/**
 * 判断「这一版界面是不是被 cloud-server 托管的」。
 *
 * 判据是服务端注入的 `<meta name="plume-host" content="cloud-server">`：
 * 看 URL / 端口都不准（dev 走代理、端口会顺延），由发页面的人自己声明最可靠。
 * 单测 / SSR 里没有 document，读不到就当「不是托管」（保持本地行为）。
 */
export const CLOUD_HOST_FLAG = 'plume-host'

/** 读 cloud-server 注入的宿主标记（读不到 = 不是它托管的） */
export function isCloudServerHosted(): boolean {
  if (typeof document === 'undefined') return false
  const meta = document.querySelector('meta[name="' + CLOUD_HOST_FLAG + '"]')
  return meta?.getAttribute('content') === 'cloud-server'
}

/**
 * 兼容导出：恒返回空数组。
 *
 * 「cloud-server 托管时把 cloud-client 当自带件」的真实逻辑在 `resolveAppPlugins()`：
 * dev 下经 `dev-plugins.ts` 的 `devHostedExtras()` 追加；build 下自带件由 cloud-server
 * 清单的 `builtinInstallIds` 装载（见 `remote-plugins.ts`）。
 */
export function builtinPluginsForUiHost(): PluginModule[] {
  return []
}

/**
 * 最终装载清单。
 *
 * **dev**：返回 `dev-plugins.ts` 里的全部插件 —— 直接读源码，改完立刻热更；
 * **build**：返回空数组。插件由 cloud-server 的清单在运行期装载，界面包里没有它们。
 *
 * dev 清单用**动态 import** 取，build 分支不会被 Rollup 追踪到那份模块。
 */
export async function resolveAppPlugins(): Promise<PluginModule[]> {
  if (!import.meta.env.DEV) return []
  const dev = await import('./dev-plugins')
  const hosted = isCloudServerHosted() ? dev.devHostedExtras() : []
  return [...dev.DEV_APP_PLUGINS, ...hosted]
}

/** dev 下的画布级插件（build 返回空；由 remote-plugins 装载） */
export async function resolveCanvasPlugins(): Promise<PluginModule[]> {
  if (!import.meta.env.DEV) return []
  const dev = await import('./dev-plugins')
  return dev.DEV_CANVAS_PLUGINS
}

/** 建一份成品应用默认的存储后端（本地 localStorage）。要换存储就换这里的实现。 */
export function createDefaultStorageAdapter(): StorageAdapter {
  return new LocalStorageAdapter()
}

/** 示例图片（首次打开的空画布塞一个 image 节点，让人一眼知道能干什么） */
export const SAMPLE_IMAGE_URL =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240">' +
      '<rect width="320" height="240" fill="#dbeafe"/>' + // 主题色白名单: 示例图的 SVG 内容色（节点素材，非界面外观）
      '<text x="160" y="118" font-family="sans-serif" font-size="20" fill="#1d4ed8" text-anchor="middle">v2 image 节点</text>' + // 主题色白名单: 同上
      '<text x="160" y="142" font-family="sans-serif" font-size="13" fill="#64748b" text-anchor="middle">data.url</text>' + // 主题色白名单: 同上
      '</svg>',
  )

/** 示例文本（首次打开的空画布塞一个 text 节点） */
export const SAMPLE_TEXT =
  '双击我输入内容\n\n· 从左右圆点可拖出连线\n· 拖动节点可移动\n· 点节点再按 Delete 删除'

/** 首次(存储为空)的默认画布 */
export function seedDefaultCanvas(): CanvasNode[] {
  return [
    { id: '1', type: 'text', position: { x: 120, y: 120 }, data: { text: SAMPLE_TEXT } },
    { id: '2', type: 'image', position: { x: 560, y: 160 }, data: { url: SAMPLE_IMAGE_URL } },
  ]
}

