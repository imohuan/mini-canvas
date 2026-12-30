/**
 * catalog —— 「插件管理」要的清单：扫插件目录，生成「浏览器能装哪些插件、各自的 js 地址」。
 *
 * 扫描/解析/字段计算统一放在 @plume-canvas/plugin-catalog（与 apps/web 的 dev 插件共用同一套规则）。
 * 本文件只保留 cloud-server 侧的薄包装：注入项目自带清单（builtinPlugins.ts 的 BUILTIN_PLUGINS）、
 * 保留旧公开 API（类型、解析辅助函数、版本哈希与后台产物读取），调用方无需改签名。
 *
 * 与静态层 /plugin-manifest.json 的分工（别混）：
 *
 * | 清单 | 给谁用 | 收录什么 | 加载方式 |
 * | --- | --- | --- | --- |
 * | /plugin-manifest.json | 画布应用自己（历史外部装载路径） | **ESM** 产物（能被 import 进去） | import(data:text/javascript) |
 * | /plugin-catalog.json（本文件） | 「插件管理」插件（用户手动装卸） | **UMD** / 自包含 **ESM** 产物 | script src / import(data:) |
 */
import {
  buildPluginCatalog as buildPluginCatalogShared,
  catalogVersion as catalogVersionShared,
  readServerArtifact as readServerArtifactShared,
  type PluginCatalog,
  type PluginCatalogEntry,
} from '@plume-canvas/plugin-catalog'
import { BUILTIN_PLUGINS } from './builtinPlugins.js'
import type { PluginRoots } from './pluginRoots.js'

export {
  KNOWN_GLOBALS,
  isSelfContainedEsm,
  parseModuleExport,
  parseNodeTypes,
  parseRequiresGlobals,
  parseUmdGlobalName,
} from '@plume-canvas/plugin-catalog'
export type { PluginCatalog, PluginCatalogEntry } from '@plume-canvas/plugin-catalog'

/**
 * 扫插件目录，生成插件管理要的清单。
 *
 * 入参可以是**单个目录**（兼容旧调用），也可以是两级根（全局优先、随包兜底）。
 * 是否自带由项目内置清单（BUILTIN_PLUGINS）决定，不读插件 package.json 的 plume.builtin。
 */
export async function buildPluginCatalog(
  pluginsDir: string | PluginRoots | undefined,
): Promise<PluginCatalog> {
  return buildPluginCatalogShared({
    pluginsRoot: pluginsDir,
    builtinDirs: BUILTIN_PLUGINS.map((e) => e.dir),
  })
}

/** 清单内容版本号：委托共享实现（server 侧保留旧导出名） */
export function catalogVersion(entries: PluginCatalogEntry[]): number {
  return catalogVersionShared(entries)
}

/** 读插件包的**后台产物**（dist/server.js 或声明的入口）并算 sha256：委托共享实现 */
export async function readServerArtifact(
  pkgDir: string,
  pkgName: string,
  permissions: unknown,
  declaredEntry?: string,
): Promise<PluginCatalogEntry['server']> {
  return readServerArtifactShared(pkgDir, pkgName, permissions, declaredEntry)
}
