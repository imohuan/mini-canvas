/**
 * dev 静态注册表：DEV_PLUGIN_REGISTRY。
 *
 * 验收要求（docs/问题整理/18-…）：
 * - 自带归属的唯一事实源是 server 的 BUILTIN_PLUGINS，dev 清单不能漏装（含托管附加）；
 * - installable 不混进静态注册表（除显式登记的 DEV_STATIC_INSTALLABLE）；
 * - 插件 package.json 不再声明 builtin 字段，归属只看 BUILTIN_PLUGINS。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { DEV_APP_PLUGINS, DEV_CANVAS_PLUGINS, DEV_PLUGIN_REGISTRY, devHostedExtras } from '../dev-plugins'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGINS_DIR = path.resolve(HERE, '../../../../packages/plugins')
const SERVER_BUILTIN_FILE = path.resolve(HERE, '../../../../apps/server/src/plugins/builtinPlugins.ts')

/**
 * 同时具备两种身份的插件：既能从市场安装，又要在 dev 里静态装配。
 *
 * - hot-reload：发布版从市场装；仓库 dev 直接装源码，改一行就热更，省一次构建安装。
 * - seed-audio-tools：发布版从市场装；dev 静态装配方便改完立刻热更。
 * - align-arrange：发布版从市场装；dev 静态装配是为了改完立刻热更、
 *   能在 Chrome 里实测 Ctrl+方向键的紧凑排列（2026-12-12 用户报「快捷键没反应」时，
 *   插件没进 dev 清单就根本没法在本地复现和验证）。
 *
 * 两者都不进 build 产物（build 只走 cloud-server 清单），所以不会双份加载。
 * 新增名单项必须在这里写清「为什么两边都要」，否则守卫就形同虚设。
 */
const DEV_STATIC_INSTALLABLE = new Set(['hot-reload', 'seed-audio-tools', 'align-arrange'])

/** 自带归属的唯一事实源是 server 的 BUILTIN_PLUGINS；这里只读它核对 dev 侧是否漏装。 */
function readServerBuiltinDirs(): string[] {
  const text = readFileSync(SERVER_BUILTIN_FILE, 'utf-8')
  return [...text.matchAll(/\bdir:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!)
}

interface Pkg {
  name?: string
  plume?: { pluginName?: string; builtin?: boolean; installable?: boolean }
}

function readPackages(): Array<{ dir: string; pkg: Pkg }> {
  const out: Array<{ dir: string; pkg: Pkg }> = []
  for (const dir of readdirSync(PLUGINS_DIR)) {
    if (dir.startsWith('_') || dir.startsWith('.')) continue
    const file = path.join(PLUGINS_DIR, dir, 'package.json')
    try {
      out.push({ dir, pkg: JSON.parse(readFileSync(file, 'utf-8')) as Pkg })
    } catch {
      /* 没有 package.json 的目录不是插件 */
    }
  }
  return out
}

describe('DEV_PLUGIN_REGISTRY（dev 静态清单）', () => {
  it('APP_PLUGINS / CANVAS_PLUGINS 都由注册表派生（顺序也一致）', () => {
    expect(DEV_APP_PLUGINS).toEqual(
      DEV_PLUGIN_REGISTRY.filter((e) => e.kind === 'app').map((e) => e.plugin),
    )
    expect(DEV_CANVAS_PLUGINS).toEqual(
      DEV_PLUGIN_REGISTRY.filter((e) => e.kind === 'canvas').map((e) => e.plugin),
    )
  })

  it('注册表无重名，且每条都有理由', () => {
    const names = DEV_PLUGIN_REGISTRY.map((e) => (e.plugin as { name?: string }).name)
    expect(names.every(Boolean)).toBe(true)
    expect(new Set(names).size).toBe(names.length)
    for (const entry of DEV_PLUGIN_REGISTRY) {
      expect(entry.reason.trim().length, JSON.stringify(entry.plugin)).toBeGreaterThan(0)
    }
  })

  it('builtin 插件全都登记；installable 插件不混进静态注册表（归属只看 server BUILTIN_PLUGINS）', () => {
    const builtinDirs = new Set(readServerBuiltinDirs())
    const registered = new Set(
      DEV_PLUGIN_REGISTRY.map((e) => (e.plugin as { name?: string }).name),
    )
    const hostedNames = new Set(
      devHostedExtras().map((p) => (p as { name?: string }).name),
    )
    for (const { dir, pkg } of readPackages()) {
      const mc = pkg.plume ?? {}
      const pluginName = mc.pluginName
      if (!pluginName) continue
      if (builtinDirs.has(dir)) {
        // 主题拆成了两个独立包：dir（包目录名）与 plume.pluginName 不同，
        // 两边都按 pluginName 核对（theme-components / theme-canvas 都在注册表里）。
        const themeSplit = dir === 'plugin-theme-components' || dir === 'plugin-theme-canvas'
        if (!themeSplit) {
          expect(
            registered.has(pluginName) || hostedNames.has(pluginName),
            dir + ' 在 BUILTIN_PLUGINS 里但没登记（静态注册表或托管附加）',
          ).toBe(true)
        }
      }
      if (mc.installable === true && !builtinDirs.has(dir)) {
        if (DEV_STATIC_INSTALLABLE.has(pluginName)) continue
        expect(registered.has(pluginName), dir + ' 是 installable，不该进静态注册表').toBe(false)
      }
    }
  })

  it('server BUILTIN_PLUGINS 里的插件都在 dev 清单（静态注册表或托管附加）里', () => {
    const dirs = readServerBuiltinDirs()
    expect(dirs.length, '没有读到 server BUILTIN_PLUGINS，判据可能写错了').toBeGreaterThan(10)
    const byDir = new Map(readPackages().map(({ dir, pkg }) => [dir, pkg]))
    const staticNames = new Set(
      DEV_PLUGIN_REGISTRY.map((e) => (e.plugin as { name?: string }).name),
    )
    const hostedNames = new Set(
      devHostedExtras().map((p) => (p as { name?: string }).name),
    )
    for (const dir of dirs) {
      const pkg = byDir.get(dir)
      expect(pkg, 'BUILTIN_PLUGINS 里的目录找不到包：' + dir).toBeTruthy()
      const pluginName = pkg?.plume?.pluginName
      expect(pluginName, dir + ' 缺 plume.pluginName').toBeTruthy()
      expect(
        staticNames.has(pluginName!) || hostedNames.has(pluginName!),
        dir + '（' + pluginName + '）不在 dev 静态清单 / 托管附加里',
      ).toBe(true)
    }
  })

  it('server BUILTIN_PLUGINS 是自带归属的唯一来源；包元数据不再声明 builtin', () => {
    const dirs = readServerBuiltinDirs()
    expect(dirs.length, '没有读到 server BUILTIN_PLUGINS，判据可能写错了').toBeGreaterThan(10)
    const packages = readPackages()
    const byDir = new Map(packages.map(({ dir, pkg }) => [dir, pkg]))
    // 自带归属不看插件自己的 package.json：全仓插件都不再声明 plume.builtin
    for (const { dir, pkg } of packages) {
      expect(pkg.plume?.builtin, dir + ' 不应再声明 plume.builtin（归属只看 BUILTIN_PLUGINS）').toBeUndefined()
    }
    for (const dir of dirs) {
      // cloud-client 在 server 清单里是自带件，但 dev 的 /plugin-manifest.json 契约仍要求它
      // 作为可加载 ESM 出现（见 devPluginRoutes.test.ts），所以 package.json 保留 installable。
      if (dir === 'plugin-cloud-client') continue
      const mc = byDir.get(dir)?.plume ?? {}
      expect(mc.installable, dir + ' 不该再声明 plume.installable').toBeUndefined()
    }
  })

  it('快捷键包登记的是设置页那一件（完整插件不在静态清单里）', () => {
    const names = DEV_PLUGIN_REGISTRY.map((e) => (e.plugin as { name?: string }).name)
    expect(names).toContain('shortcut-settings')
    expect(names).not.toContain('shortcut-manager')
  })

  it('默认主题的两件都在注册表里（theme-components 常驻、theme-canvas 画布级）', () => {
    const names = new Set(DEV_PLUGIN_REGISTRY.map((e) => (e.plugin as { name?: string }).name))
    expect(names.has('theme-components')).toBe(true)
    expect(names.has('theme-canvas')).toBe(true)
  })
})
