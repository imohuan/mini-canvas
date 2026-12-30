/**
 * 插件清单共享实现的契约测试。
 *
 * 锁两件事：
 * 1. @plume-canvas/plugin-catalog 的 builder 覆盖所有关键规则：
 *    - 入口解析：优先 plume.web.entry（含自定义入口名 / ./ 前缀归一化），
 *      没声明才按 dist 排序扫描并排除 server.js / plugin-server.js（hot-reload 场景）；
 *    - 自带归属只来自 builtinDirs，package.json 里的旧 builtin 字段不再被读取；
 *    - installable 非自带件、server 产物与 sha256、moduleExport、nodeTypes、format 都算出来；
 *    - 外部 ESM 清单的地址解析（dist 内相对路径 / dist 外保留插件相对路径 / 扁平单文件）。
 * 2. server（cloud-server）与 dev（apps/web catalogPlugin.mjs）两个包装器对同一夹具目录
 *    产出完全等价的 catalog 与 manifest —— 防止两侧再次漂移。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildPluginCatalog,
  buildPluginManifest,
  type PluginCatalog,
  type PluginManifestEntry,
} from '@plume-canvas/plugin-catalog'
import { buildPluginCatalog as serverBuildPluginCatalog } from '../plugins/catalog'
import { buildManifest as serverBuildManifest } from '../static'
// @ts-expect-error -- apps/web 的 vite 插件是纯 .mjs（无类型声明），按真实运行时形状断言
import { buildCatalog as devBuildCatalogRaw, buildManifest as devBuildManifestRaw } from '../../../web/catalogPlugin.mjs'

const devBuildCatalog = devBuildCatalogRaw as (pluginsDir: string) => Promise<PluginCatalog>
const devBuildManifest = devBuildManifestRaw as (pluginsDir: string) => Promise<PluginManifestEntry[]>

const tempDirs: string[] = []

async function makeRoot(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-catalog-contract-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

interface FixturePlugin {
  pkg?: Record<string, unknown>
  /** 相对插件目录的文件路径 → 内容 */
  files: Record<string, string>
}

async function writePlugin(root: string, dirName: string, fixture: FixturePlugin): Promise<void> {
  const pkgDir = path.join(root, dirName)
  await fs.mkdir(pkgDir, { recursive: true })
  if (fixture.pkg) {
    await fs.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify(fixture.pkg))
  }
  for (const [rel, content] of Object.entries(fixture.files)) {
    const abs = path.join(pkgDir, rel)
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, content)
  }
}

const UMD = (global: string, opts: { extraScript?: string; args?: string } = {}): string =>
  '(function(e,t){t(e.' +
  global +
  '={}' +
  (opts.args ? ',' + opts.args : '') +
  ')})(this,function(e){e.name="fixture";e.apply=function(){}' +
  (opts.extraScript ?? '') +
  '})'

const ESM_PLUGIN = (name: string): string =>
  "export const name = '" + name + "'\nexport function apply() {}\n"

describe('@plume-canvas/plugin-catalog 共享 builder 契约', () => {
  it('入口解析 / builtin 归属 / installable / server / nodeTypes / moduleExport', async () => {
    const root = await makeRoot()
    await writePlugin(root, 'plugin-hot', {
      pkg: {
        name: '@plume-canvas/plugin-hot',
        version: '1.0.0',
        plume: {
          title: '热重载',
          description: '热重载说明',
          pluginName: 'hot',
          web: { entry: 'dist/web.js' },
          server: { entry: 'dist/server.js' },
          serverPermissions: ['net'],
        },
      },
      files: {
        // 明确的 web 入口：dist 里同时有 server.js，不能被排序第一的后台半抢走
        'dist/web.js': UMD('PlumePluginHot', {
          args: 'e.Vue',
          extraScript:
            ';var x={name:"hot",inject:[],apply:function(){}};e.hotPlugin=x;' +
            "e.nodes.register({type:'hot',label:'热'})",
        }),
        'dist/server.js': 'export const name = "hot"\nexport function apply() {}\n',
      },
    })
    await writePlugin(root, 'plugin-custom', {
      pkg: {
        name: '@plume-canvas/plugin-custom',
        version: '2.0.0',
        plume: { pluginName: 'custom', title: '自定义入口', web: { entry: './build/custom.js' } },
      },
      files: { 'build/custom.js': UMD('PlumePluginCustom') },
    })
    await writePlugin(root, 'plugin-fallback', {
      pkg: { name: '@plume-canvas/plugin-fallback', plume: { pluginName: 'fallback', title: '兜底扫描' } },
      files: {
        // 没声明 web.entry：dist 排序扫描，排除 server.js，取 a.js（不是后创建的 z.js）
        'dist/z.js': UMD('PlumePluginZ'),
        'dist/server.js': 'export const name = "fallback-server"\n',
        'dist/a.js': UMD('PlumePluginA'),
      },
    })
    await writePlugin(root, 'plugin-builtin-x', {
      pkg: {
        name: '@plume-canvas/plugin-builtin-x',
        plume: { pluginName: 'builtin-x', title: '自带件', web: { entry: 'dist/web.js' } },
      },
      files: { 'dist/web.js': UMD('PlumePluginBuiltinX') },
    })
    await writePlugin(root, 'plugin-builtin-unbuilt', {
      pkg: {
        name: '@plume-canvas/plugin-builtin-unbuilt',
        plume: { pluginName: 'builtin-unbuilt', title: '未构建自带件', web: { entry: 'dist/missing.js' } },
      },
      files: {},
    })
    await writePlugin(root, 'plugin-builtin-installable', {
      pkg: {
        name: '@plume-canvas/plugin-builtin-installable',
        plume: {
          pluginName: 'builtin-installable',
          title: '自带可装卸',
          installable: true,
          web: { entry: 'dist/web.js' },
        },
      },
      files: { 'dist/web.js': ESM_PLUGIN('builtin-installable') },
    })
    await writePlugin(root, 'plugin-claims-builtin', {
      pkg: {
        name: '@plume-canvas/plugin-claims-builtin',
        // 旧元数据里的 builtin 字段：共享 builder 不再读取，归属只看 builtinDirs
        plume: { pluginName: 'claims-builtin', title: '旧标记', builtin: true, web: { entry: 'dist/web.js' } },
      },
      files: { 'dist/web.js': UMD('PlumePluginClaims') },
    })
    await writePlugin(root, 'plugin-installable', {
      pkg: {
        name: '@plume-canvas/plugin-installable',
        plume: { pluginName: 'installable', title: '可安装件', installable: true, web: { entry: 'dist/web.js' } },
      },
      files: { 'dist/web.js': ESM_PLUGIN('installable') },
    })
    await writePlugin(root, 'plugin-out-entry', {
      pkg: {
        name: '@plume-canvas/plugin-out-entry',
        plume: { pluginName: 'out-entry', title: 'dist 外入口', installable: true, web: { entry: 'build/entry.js' } },
      },
      files: { 'build/entry.js': ESM_PLUGIN('out-entry') },
    })
    await fs.writeFile(path.join(root, 'handwritten.js'), ESM_PLUGIN('handwritten'))

    const builtinDirs = ['plugin-builtin-x', 'plugin-builtin-unbuilt', 'plugin-builtin-installable']
    const catalog = await buildPluginCatalog({ pluginsRoot: root, builtinDirs })
    expect(catalog.ok).toBe(true)
    expect(typeof catalog.version).toBe('number')
    expect(catalog.plugins.map((p) => p.id)).toEqual([
      'plugin-builtin-installable',
      'plugin-builtin-unbuilt',
      'plugin-builtin-x',
      'plugin-claims-builtin',
      'plugin-custom',
      'plugin-fallback',
      'plugin-hot',
      'plugin-installable',
      'plugin-out-entry',
    ])

    const byId = new Map(catalog.plugins.map((p) => [p.id, p]))
    const hot = byId.get('plugin-hot')!
    expect(hot).toMatchObject({
      name: 'hot',
      pkg: '@plume-canvas/plugin-hot',
      title: '热重载',
      description: '热重载说明',
      url: '/plugins/plugin-hot/dist/web.js',
      format: 'umd',
      globalName: 'PlumePluginHot',
      moduleExport: 'hotPlugin',
      requiresGlobals: ['Vue'],
      defaultInstalled: false,
      version: '1.0.0',
      nodeTypes: [{ type: 'hot', label: '热' }],
    })
    expect(hot.builtin).toBeUndefined()
    expect(hot.server?.url).toBe('/plugins/plugin-hot/dist/server.js')
    expect(hot.server?.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(hot.server?.permissions).toEqual(['net'])

    const custom = byId.get('plugin-custom')!
    expect(custom.url).toBe('/plugins/plugin-custom/build/custom.js')
    expect(custom.format).toBe('umd')
    expect(custom.globalName).toBe('PlumePluginCustom')

    const fallback = byId.get('plugin-fallback')!
    expect(fallback.url).toBe('/plugins/plugin-fallback/dist/a.js')
    expect(fallback.globalName).toBe('PlumePluginA')
    expect(fallback.server).toBeUndefined()

    expect(byId.get('plugin-builtin-x')?.builtin).toBe(true)
    const unbuilt = byId.get('plugin-builtin-unbuilt')!
    expect(unbuilt.builtin).toBe(true)
    expect(unbuilt.url).toBe('')
    const builtinInstallable = byId.get('plugin-builtin-installable')!
    expect(builtinInstallable.builtin).toBe(true)
    expect(builtinInstallable.format).toBe('esm')

    // 包元数据写 builtin: true 不算数（没在 builtinDirs 里）
    expect(byId.get('plugin-claims-builtin')?.builtin).toBeUndefined()

    // installable 非自带件：格式识别为自包含 ESM，不算自带
    const installable = byId.get('plugin-installable')!
    expect(installable.builtin).toBeUndefined()
    expect(installable.format).toBe('esm')
    expect(installable.globalName).toBe('')
    expect(installable.requiresGlobals).toEqual([])

    // ---- 外部 ESM 清单：同一套入口解析 ----
    const manifest = await buildPluginManifest({ pluginsRoot: root, builtinDirs })
    expect(manifest).toEqual([
      { id: 'handwritten', url: '/plugins/handwritten.js' },
      { id: 'plugin-builtin-installable', url: '/plugins/plugin-builtin-installable/web.js' },
      { id: 'plugin-installable', url: '/plugins/plugin-installable/web.js' },
      { id: 'plugin-out-entry', url: '/plugins/plugin-out-entry/build/entry.js' },
    ])
  })
})

describe('server 与 dev 包装器对同一夹具产出等价清单', () => {
  it('catalog 与 manifest 两侧完全一致（含自带件、声明入口、扁平单文件）', async () => {
    const root = await makeRoot()
    // 真实 BUILTIN_PLUGINS 里的目录：dev 包装器从 builtinPlugins.ts 读、server 包装器从常量传
    await writePlugin(root, 'plugin-clipboard', {
      pkg: {
        name: '@plume-canvas/plugin-clipboard',
        version: '0.1.4',
        plume: { pluginName: 'clipboard', title: '复制粘贴', web: { entry: 'dist/web.js' } },
      },
      files: { 'dist/web.js': UMD('PlumePluginClipboard') },
    })
    await writePlugin(root, 'plugin-cloud-client', {
      pkg: {
        name: '@plume-canvas/plugin-cloud-client',
        version: '0.1.5',
        plume: {
          pluginName: 'cloud-client',
          title: '云端连接',
          installable: true,
          defaultInstalled: false,
          web: { entry: 'dist/plugin-cloud-client.js' },
        },
      },
      files: { 'dist/plugin-cloud-client.js': ESM_PLUGIN('cloud-client') },
    })
    await writePlugin(root, 'plugin-esm-out', {
      pkg: {
        name: '@plume-canvas/plugin-esm-out',
        plume: { pluginName: 'esm-out', title: 'ESM 可装卸', installable: true, web: { entry: 'dist/esm.js' } },
      },
      files: { 'dist/esm.js': ESM_PLUGIN('esm-out') },
    })
    await writePlugin(root, 'plugin-hot-reload', {
      pkg: {
        name: '@plume-canvas/plugin-hot-reload',
        plume: {
          pluginName: 'hot-reload',
          title: '热重载',
          installable: true,
          web: { entry: 'dist/web.js' },
          server: { entry: 'dist/server.js' },
        },
      },
      files: {
        'dist/web.js': UMD('PlumePluginHotReload'),
        'dist/server.js': 'export const name = "hot-reload"\nexport function apply() {}\n',
      },
    })
    await fs.writeFile(path.join(root, 'extra.js'), ESM_PLUGIN('extra'))

    const serverCatalog = await serverBuildPluginCatalog(root)
    const devCatalog = await devBuildCatalog(root)
    expect(devCatalog).toEqual(serverCatalog)

    const catalogById = new Map(serverCatalog.plugins.map((p) => [p.id, p]))
    expect(serverCatalog.plugins.map((p) => p.id)).toEqual([
      'plugin-clipboard',
      'plugin-cloud-client',
      'plugin-esm-out',
      'plugin-hot-reload',
    ])
    expect(catalogById.get('plugin-clipboard')?.builtin).toBe(true)
    expect(catalogById.get('plugin-cloud-client')?.builtin).toBe(true)
    expect(catalogById.get('plugin-esm-out')?.builtin).toBeUndefined()
    // hot-reload 的 dist 同时有 web.js（UMD 前端）与 server.js（ESM 后台半）：选 web.js
    const hot = catalogById.get('plugin-hot-reload')!
    expect(hot.url).toBe('/plugins/plugin-hot-reload/dist/web.js')
    expect(hot.format).toBe('umd')
    expect(hot.globalName).toBe('PlumePluginHotReload')
    expect(hot.server?.url).toBe('/plugins/plugin-hot-reload/dist/server.js')

    const serverManifest = await serverBuildManifest(root)
    const devManifest = await devBuildManifest(root)
    expect(devManifest).toEqual(serverManifest)
    // 自带件（非 installable）不进外部清单；installable 的自带件 cloud-client 保留；
    // UMD 的 hot-reload 不进；扁平单文件与 ESM 可装卸件进
    expect(serverManifest).toEqual([
      { id: 'extra', url: '/plugins/extra.js' },
      { id: 'plugin-cloud-client', url: '/plugins/plugin-cloud-client/plugin-cloud-client.js' },
      { id: 'plugin-esm-out', url: '/plugins/plugin-esm-out/esm.js' },
    ])
  })
})
