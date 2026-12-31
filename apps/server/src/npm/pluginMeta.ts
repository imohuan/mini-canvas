/**
 * pluginMeta —— 插件 package.json 里 `plume` 段的公共读取规则。
 *
 * 目前三处都要读同一份元数据：
 * - `/api/npm-plugins/browse` / `search`：把最新版的描述与更新说明带给市场与「可更新」页；
 * - `/api/updates` 更新检查器：把最新版的标题 / 描述 / 更新说明写进报告；
 * - `/api/npm-plugins/install` / `update`：安装记录与安装响应里带上描述 / 更新说明。
 *
 * ## 更新说明的写法
 *
 * 写在插件 package.json 的 `plume.changelog` 里，按版本号记录「这个版本改了什么」：
 *
 * ```json
 * "plume": {
 *   "changelog": {
 *     "0.1.24": "修复……\n新增……"
 *   }
 * }
 * ```
 *
 * 也兼容数组写法 `[{ "version": "0.1.24", "notes": "..." }]` 与 `plume.releaseNotes` 别名，
 * 值可以是字符串或字符串数组（数组按行拼起来）。读不到就返回 undefined，绝不编造。
 */

/** 版本号 → 该版本的更新说明（已 trim，空说明会被丢掉） */
export type PluginChangelog = Record<string, string>

function asText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const text = value.trim()
    return text || undefined
  }
  if (Array.isArray(value)) {
    const lines = value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean)
    return lines.length > 0 ? lines.join('\n') : undefined
  }
  return undefined
}

/** 把 `plume.changelog` 的几种写法归一成「版本号 → 说明」 */
export function normalizeChangelog(raw: unknown): PluginChangelog {
  const out: PluginChangelog = {}
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue
      const item = entry as Record<string, unknown>
      const version = typeof item.version === 'string' ? item.version.trim() : ''
      if (!version) continue
      const text = asText(item.notes ?? item.text ?? item.description ?? item.changes)
      if (text) out[version] = text
    }
    return out
  }
  if (raw && typeof raw === 'object') {
    for (const [version, value] of Object.entries(raw as Record<string, unknown>)) {
      const key = version.trim()
      if (!key) continue
      const text = asText(value)
      if (text) out[key] = text
    }
  }
  return out
}

/** 取某个版本的更新说明；兼容 `1.2.3` / `v1.2.3` 两种键写法 */
export function changelogOf(plume: unknown, version: string | undefined): string | undefined {
  if (!version || !plume || typeof plume !== 'object') return undefined
  const p = plume as Record<string, unknown>
  const map = normalizeChangelog(p.changelog ?? p.releaseNotes)
  return map[version] ?? map['v' + version] ?? map[version.replace(/^v/, '')]
}

/** 读 `plume.title`（没有就不猜） */
export function plumeTitleOf(plume: unknown): string | undefined {
  if (!plume || typeof plume !== 'object') return undefined
  const title = (plume as Record<string, unknown>).title
  return typeof title === 'string' && title.trim() ? title.trim() : undefined
}

/**
 * 读插件说明：优先 `plume.description`（作者写的中文功能介绍），
 * 没写才回落 npm 顶层 description。
 */
export function plumeDescriptionOf(plume: unknown, fallback?: unknown): string | undefined {
  if (plume && typeof plume === 'object') {
    const desc = (plume as Record<string, unknown>).description
    if (typeof desc === 'string' && desc.trim()) return desc.trim()
  }
  return asText(fallback)
}
