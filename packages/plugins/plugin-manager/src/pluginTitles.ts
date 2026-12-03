/**
 * 插件「给人看的名字」统一取法。
 *
 * 用户口径 2026-12-03：提示里不能出现 `@plume-canvas/plugin-node-image` 这种 npm 包名。
 * 名字只有一个来源 —— 插件自己的 package.json 里的 `plume.title`：
 * - 更新报告由后台读落盘的 package.json 生成，直接带 `title`；
 * - 清单 / 市场条目本来就带 `title`（后台同样从 package.json 取）。
 *
 * 所以这里不维护任何名字表：查不到 title 时才退回「去掉 @scope 的包名」，
 * 绝不会凭空编一个中文名。
 */

/** 只要条目里有 pkg / id / name 之一定位、有 title 可用，就能喂进来。 */
export interface TitleSource {
  id?: string
  name?: string
  pkg?: string
  title?: string
}

/**
 * 取插件**真实的 npm 包名**。
 *
 * 优先用清单里 package.json 的 `name`（`entry.pkg`）；老后台没这个字段时，
 * 才退回 `@plume-canvas/<目录名>`（本仓库自带件的命名约定）。
 *
 * 为什么不一律拼：目录名 ≠ 包名 —— 第三方用 `plume-canvas-xxx` 或自己的 scope 时，
 * 拼出来的包名在安装记录里查不到，更新会 404「无来源记录」（用户 2026-12-03 复查）。
 */
export function pluginPackageName(entry: TitleSource | undefined, fallbackId?: string): string {
  if (entry && typeof entry.pkg === 'string' && entry.pkg) return entry.pkg
  const id = (entry && typeof entry.id === 'string' && entry.id) || fallbackId || ''
  return id ? '@plume-canvas/' + id : ''
}

/**
 * 把包名 / 清单 id / 目录名统一成短名，用来互相比较。
 *
 * 三种写法：`@plume-canvas/plugin-node-video`、`plume-canvas__plugin-node-video`、
 * `plugin-node-video`。都归一到最后一种。
 */
export function pluginShortName(value: string): string {
   // 不用正则：避免转义层层嵌套（`@scope/name` → `name`）
  const withoutScope = value.replace(/^@[^/]+\//, '')
  return withoutScope.replace(/^plume-canvas__/, '')
}

/**
 * 取插件的显示名。
 *
 * @param pkg     包名 / 清单 id / 目录名，三种写法都行
 * @param sources 按优先级排好的候选来源（报告项、清单行、市场条目都能放）
 * @returns 条目里真实的 `title`；都没有时返回短包名
 */
export function pluginTitleOf(pkg: string, ...sources: Array<TitleSource | undefined>): string {
  const short = pluginShortName(pkg)
  for (const source of sources) {
    if (!source) continue
    const ids = [source.pkg, source.id, source.name].filter((v): v is string => typeof v === 'string' && v !== '')
    if (!ids.some((v) => pluginShortName(v) === short)) continue
    const title = typeof source.title === 'string' ? source.title.trim() : ''
    if (title) return title
  }
  return short
}
