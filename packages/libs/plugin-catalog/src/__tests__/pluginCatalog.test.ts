/**
 * @plume-canvas/plugin-catalog 自身的单测：
 * 锁住纯解析函数与扫描规则；server / dev 两侧“结果一致”的契约测试在
 * apps/server/src/__tests__/pluginCatalogContract.test.ts。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildPluginCatalog,
  buildPluginManifest,
  catalogVersion,
  hasTopLevelExport,
  isSelfContainedEsm,
  parseModuleExport,
  parseNodeTypes,
  parseRequiresGlobals,
  parseUmdGlobalName,
} from '../index'

const tempDirs: string[] = []

async function makeRoot(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-catalog-unit-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

async function writeFile(abs: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(abs), { recursive: true })
  await fs.writeFile(abs, content, 'utf8')
}

const UMD_HEADER =
  '(function(e,t){t(e.PlumePluginDemo={},e.Vue,e.PlumeCore,e.hono)})(this,function(e){' +

describe('产物解析纯函数', () => {
  it('parseUmdGlobalName 能跳过前置样式并认出 PlumePlugin / MiniCanvasPlugin', () => {
    const css = '.x{color:red}'.repeat(200)
    expect(parseUmdGlobalName(css + ',(function(e){(e.PlumePluginHot={})})')).toBe('PlumePluginHot')
    expect(parseUmdGlobalName('(function(e){(e.MiniCanvasPluginOld={})})')).toBe('MiniCanvasPluginOld')
    expect(parseUmdGlobalName('export const name = "x"')).toBeUndefined()
  })

  it('isSelfContainedEsm：有顶层 export 且无裸模块名 import；注释里的 import 不算', () => {
    expect(isSelfContainedEsm("export const name = 'x'\nexport function apply() {}\n")).toBe(true)
    expect(isSelfContainedEsm("import { ref } from 'vue'\nexport const name = 'x'\n")).toBe(false)
    expect(isSelfContainedEsm("export * from '@plume-canvas/kernel'\n")).toBe(false)
    expect(isSelfContainedEsm("// import x from 'vue'\nexport const name = 'x'\n")).toBe(true)
    expect(isSelfContainedEsm("const s = \"import x from 'vue'\"\n")).toBe(false)
  })

  it('parseRequiresGlobals 只认 UMD 头里用到的已知全局', () => {
    const text = UMD_HEADER + 'e.apply=function(){};})'
    expect(parseRequiresGlobals(text)).toEqual(['Vue', 'PlumeCore'])
    expect(parseRequiresGlobals('export const name = "x"')).toEqual([])
  })

  it('parseNodeTypes 读出 nodes.register 的 type / label 对并去重', () => {
    const text =
      "e.nodes.register({type:'image',label:'图片',icon:x});" +
      'e.nodes.register({label:`文本`,type:`text`,order:1});' +
      "e.nodes.register({type:'image',label:'重复'});"
    expect(parseNodeTypes(text)).toEqual([
      { type: 'image', label: '图片' },
      { type: 'text', label: '文本' },
    ])
  })

  it('parseModuleExport 认出与提示词对得上的导出，或内联插件模块', () => {
    const tail = 'e.themeCanvasPlugin=BF;e.other=x;})'
    const text = 'var x=1;' + tail
    expect(parseModuleExport(text, ['theme-canvas'])).toBe('themeCanvasPlugin')
    const inline = 'e.inlinePlugin={name:"inline",inject:[],apply:function(){}};})'
    expect(parseModuleExport(inline)).toBe('inlinePlugin')
  })

  it('hasTopLevelExport 跳过注释和字符串里的 export', () => {
    expect(hasTopLevelExport("/* export const x = 1 */\nconst a = 'export const b'")).toBe(false)
    expect(hasTopLevelExport("export const name = 'x'\n")).toBe(true)
  })

  it('catalogVersion 内容相同同号，内容变化就变', () => {
    const base = [{ id: 'a', name: 'a', title: 'A', url: '/a.js', globalName: 'A', requiresGlobals: [], defaultInstalled: false }]
    expect(catalogVersion(base)).toBe(catalogVersion([...base]))
    expect(catalogVersion(base)).not.toBe(catalogVersion([{ ...base[0]!, builtin: true }]))
  })
})

describe('buildPluginCatalog / buildPluginManifest', () => {
  it('builtin 只来自 builtinDirs；包元数据里的旧 builtin 不生效', async () => {
    const root = await makeRoot()
    await writeFile(
      path.join(root, 'plugin-claimed', 'package.json'),
      JSON.stringify({
        name: '@plume-canvas/plugin-claimed',
        version: '1.0.0',
        plume: { pluginName: 'claimed', title: '自称自带', builtin: true, web: { entry: 'dist/web.js' } },
      }),
    )
    await writeFile(path.join(root, 'plugin-claimed', 'dist/web.js'), UMD_HEADER + 'e.apply=function(){}});})')

    await writeFile(
      path.join(root, 'plugin-real', 'package.json'),
      JSON.stringify({
        name: '@plume-canvas/plugin-real',
        version: '1.0.0',
        plume: { pluginName: 'real', title: '项目自带', web: { entry: 'dist/web.js' } },
      }),
    )
    await writeFile(path.join(root, 'plugin-real', 'dist/web.js'), UMD_HEADER + 'e.apply=function(){}});})')

    const catalog = await buildPluginCatalog({ pluginsRoot: root, builtinDirs: ['plugin-real'] })
    expect(catalog.ok).toBe(true)
    const claimed = catalog.plugins.find((p) => p.id === 'plugin-claimed')
    const real = catalog.plugins.find((p) => p.id === 'plugin-real')
    expect(claimed?.builtin).toBeUndefined()
    expect(real?.builtin).toBe(true)
    expect(real?.url).toBe('/plugins/plugin-real/dist/web.js')
    expect(real?.format).toBe('umd')
    expect(real?.globalName).toBe('PlumePluginDemo')
  })

  it('manifest 只收自包含 ESM；自带件除非 installable 否则跳过', async () => {
    const root = await makeRoot()
    await writeFile(
      path.join(root, 'plugin-esm', 'package.json'),
      JSON.stringify({ name: '@plume-canvas/plugin-esm', plume: { pluginName: 'esm', web: { entry: 'dist/web.js' } } }),
    )
    await writeFile(path.join(root, 'plugin-esm', 'dist/web.js'), "export const name = 'esm'\nexport function apply() {}\n")
    await writeFile(
      path.join(root, 'plugin-umd', 'package.json'),
      JSON.stringify({ name: '@plume-canvas/plugin-umd', plume: { pluginName: 'umd', web: { entry: 'dist/web.js' } } }),
    )
    await writeFile(path.join(root, 'plugin-umd', 'dist/web.js'), UMD_HEADER + 'e.apply=function(){}});})')
    await writeFile(
      path.join(root, 'plugin-builtin-esm', 'package.json'),
      JSON.stringify({ name: '@plume-canvas/plugin-builtin-esm', plume: { pluginName: 'be', web: { entry: 'dist/web.js' } } }),
    )
    await writeFile(path.join(root, 'plugin-builtin-esm', 'dist/web.js'), "export const name = 'be'\nexport function apply() {}\n")

    const manifest = await buildPluginManifest({ pluginsRoot: root, builtinDirs: ['plugin-builtin-esm'] })
    expect(manifest).toEqual([
      { id: 'plugin-esm', url: '/plugins/plugin-esm/web.js' },
    ])
  })
})
