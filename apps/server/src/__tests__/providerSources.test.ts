/**
 * 多来源 provider（用户 2026-12-03）：数据目录 + 插件自带 + 随包内置。
 *
 * 锁四件事：
 * 1. 三个位置都能被扫到，来源标记正确（user / plugin / builtin）；
 * 2. 同 id 冲突按「数据目录 > 插件 > 内置」只保留一个，其余记进 conflicts；
 * 3. 停用按平台 id 生效，且老配置里的 disabledFiles 仍能把文件关掉；
 * 4. 插件目录里没声明 plume.providers 时，默认扫 providers/*.js。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadProvidersFromSources, readProviderIdFromText } from '../providers/load'
import { emptyProviderConfig, type ProviderConfigFile } from '../providers/configStore'

let root: string

/** 内置来源的样本：文件名 shipped-file.js，导出 id 却是另一个 */
const SHIPPED_SOURCE = "\nexport const id = 'shipped-real-id'\nexport const actions = [{ id: 'shipped-real-id:gen', title: '内置模型', nodeTypes: ['audio'] }]\nexport async function submit() {\n  const cfg = typeof __mcProviderConfig === 'undefined' ? null : __mcProviderConfig\n  return { done: true, text: JSON.stringify(cfg) }\n}\n"


const P = (id: string, actionId = id + ':gen') => `
export const id = '${id}'
export const actions = [{ id: '${actionId}', title: '${id} 的模型', nodeTypes: ['image'] }]
export async function submit() { return { done: true } }
`

async function mk(...parts: string[]): Promise<string> {
  const dir = path.join(root, ...parts)
  await fs.mkdir(dir, { recursive: true })
  return dir
}

async function writePlugin(id: string, opts: { providers?: string[]; files?: Record<string, string>; title?: string }) {
  const dir = await mk('plugins', id)
  await fs.writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: '@plume-canvas/' + id, plume: { title: opts.title ?? id, ...(opts.providers ? { providers: opts.providers } : {}) } }),
  )
  const files = opts.files ?? {}
  const hasDefault = Object.keys(files).some((f) => f.startsWith('providers/'))
  if (!opts.providers && !hasDefault) return dir
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(dir, rel)
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, text)
  }
  return dir
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'provsrc-'))
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function cfgOf(patch: Partial<ProviderConfigFile> = {}): ProviderConfigFile {
  return { ...emptyProviderConfig(), ...patch }
}

describe('静态读平台 id', () => {
  it('认 id: 与 export const id = 两种写法', () => {
    expect(readProviderIdFromText("export default { id: 'abc', actions: [] }")).toBe('abc')
    expect(readProviderIdFromText("export const id = 'xyz'\nexport const actions = []")).toBe('xyz')
    expect(readProviderIdFromText('export const actions = []')).toBeUndefined()
  })

  /**
   * 静态读 id 时，不能把提示词模板的 id 当成平台 id。
   *
   * 真出过：seed-audio-volc.js 里先出现 templates 的 `id: 'seed-audio-volc:tpl-ref'`，
   * 正则抓到它，装载器就拿这个假 id 去注入账号配置 ——
   * 用户填的方舟 Key 注到了不存在的平台下，provider 里读到的账号是空的，
   * 界面报「还没填 Key」，但设置页明明有值。
   */
  it('跳过 actions / templates / fields 里的 id', () => {
    const src = [
      "const action = {",
      "  id: 'seed-audio-volc:generate',",
      "  templates: [{ id: 'seed-audio-volc:tpl-ref', name: 'x' }],",
      "  fields: [{ key: 'format' }],",
      "}",
      "export default { id: 'seed-audio-volc', actions: [action] }",
    ].join('\n')
    expect(readProviderIdFromText(src)).toBe('seed-audio-volc')
  })

})

describe('多来源扫描', () => {
  /**
   * 内置 / 插件来源的 provider：文件名和平台 id 常常不一样。
   *
   * 这里锁住一个真出过的问题：静态读到的 id 一旦和导出 id 不一致，
   * 装载器虽然会重判冲突，却没有用真实 id 重新注入账号配置 ——
   * 于是平台上明明填了 Key，provider 里 __mcProviderConfig.accounts 还是空数组，
   * 界面报「还没填 Key」，用户只能猜。
   */
  it('静态 id 与导出 id 不一致时，也要按真实 id 注入账号配置', async () => {
    const builtinDir = await mk('builtin')
    await fs.writeFile(path.join(builtinDir, 'shipped-file.js'), SHIPPED_SOURCE)
    const config = cfgOf({
      platforms: { 'shipped-real-id': { accounts: [{ id: 'main', name: '主号', default: true }] } },
      config: { 'shipped-real-id.apiKey': 'k-real' },
    })
    const r = await loadProvidersFromSources({ userDir: await mk('empty-providers'), builtinDir, config })
    const p = r.providers.find((x) => x.id === 'shipped-real-id')
    expect(p).toBeTruthy()
    const out = await p!.submit(p!.actions[0]!, {
      canvasId: 'c', nodeId: 'n', actionId: 'shipped-real-id:gen', prompts: [], resources: [],
    })
    expect('done' in out).toBe(true)
    if ('done' in out) {
      const cfg = JSON.parse(String(out.text))
      expect(cfg.accounts).toHaveLength(1)
      expect(cfg.byId.main.apiKey).toBe('k-real')
    }
  })

  it('三个位置都扫到，来源与归属正确', async () => {
    const userDir = await mk('providers')
    await fs.writeFile(path.join(userDir, 'mine.js'), P('mine'))
    await writePlugin('plugin-a', { files: { 'providers/from-plugin.js': P('from-plugin') }, title: '插件 A' })
    const builtinDir = await mk('builtin')
    await fs.writeFile(path.join(builtinDir, 'shipped.js'), P('shipped'))

    const r = await loadProvidersFromSources({
      userDir,
      pluginRoots: { global: path.join(root, 'plugins') },
      builtinDir,
      config: cfgOf(),
    })
    expect(r.failures).toEqual([])
    expect(r.providers.map((p) => p.id).sort()).toEqual(['from-plugin', 'mine', 'shipped'])
    const byId = new Map(r.sources.map((s) => [s.id, s]))
    expect(byId.get('mine')?.origin).toBe('user')
    expect(byId.get('mine')?.deletable).toBe(true)
    expect(byId.get('from-plugin')?.origin).toBe('plugin')
    expect(byId.get('from-plugin')?.deletable).toBe(false)
    expect(byId.get('from-plugin')?.owner).toMatchObject({ kind: 'plugin', id: 'plugin-a', title: '插件 A' })
    expect(byId.get('shipped')?.origin).toBe('builtin')
    expect(byId.get('shipped')?.deletable).toBe(false)
  })

  it('同 id 冲突：数据目录优先，插件与内置被跳过并记录', async () => {
    const userDir = await mk('providers')
    await fs.writeFile(path.join(userDir, 'same.js'), P('same', 'same:user'))
    await writePlugin('plugin-b', { files: { 'providers/same.js': P('same', 'same:plugin') } })
    const builtinDir = await mk('builtin')
    await fs.writeFile(path.join(builtinDir, 'same.js'), P('same', 'same:builtin'))

    const r = await loadProvidersFromSources({
      userDir,
      pluginRoots: { global: path.join(root, 'plugins') },
      builtinDir,
      config: cfgOf(),
    })
    expect(r.providers).toHaveLength(1)
    expect(r.providers[0]!.actions[0]!.id).toBe('same:user')
    expect(r.conflicts.map((c) => c.origin).sort()).toEqual(['builtin', 'plugin'])
    expect(r.conflicts.every((c) => c.kept === 'user' && c.id === 'same')).toBe(true)
  })

  it('插件没声明 plume.providers 时默认扫 providers/*.js', async () => {
    await writePlugin('plugin-c', { files: { 'providers/a.js': P('a'), 'providers/b.js': P('b') } })
    const r = await loadProvidersFromSources({
      userDir: await mk('providers'),
      pluginRoots: { global: path.join(root, 'plugins') },
      config: cfgOf(),
    })
    expect(r.providers.map((p) => p.id).sort()).toEqual(['a', 'b'])
  })

  it('声明了 plume.providers 就只扫列出来的文件，越界路径被忽略', async () => {
    await writePlugin('plugin-d', {
      providers: ['custom/only.js', '../escape.js', '/abs.js'],
      files: { 'custom/only.js': P('only'), 'providers/other.js': P('other') },
    })
    const r = await loadProvidersFromSources({
      userDir: await mk('providers'),
      pluginRoots: { global: path.join(root, 'plugins') },
      config: cfgOf(),
    })
    expect(r.providers.map((p) => p.id)).toEqual(['only'])
  })
})

describe('停用', () => {
  it('按平台 id 停用：不装载，但留在 disabledSources 里', async () => {
    const userDir = await mk('providers')
    await fs.writeFile(path.join(userDir, 'off.js'), P('off'))
    const r = await loadProvidersFromSources({
      userDir,
      config: cfgOf({ disabledPlatforms: ['off'] }),
    })
    expect(r.providers).toEqual([])
    expect(r.disabledSources.map((s) => s.id)).toEqual(['off'])
  })

  it('老配置的 disabledFiles 仍能把同名文件关掉（升级不丢开关）', async () => {
    const userDir = await mk('providers')
    await fs.writeFile(path.join(userDir, 'legacy.js'), P('legacy'))
    const r = await loadProvidersFromSources({
      userDir,
      config: cfgOf({ disabledFiles: ['legacy.js'] }),
    })
    expect(r.providers).toEqual([])
    expect(r.disabledSources.map((s) => s.id)).toEqual(['legacy'])
  })

  it('停用插件自带的平台也不会碰别的来源', async () => {
    await writePlugin('plugin-e', { files: { 'providers/z.js': P('z') } })
    const builtinDir = await mk('builtin')
    await fs.writeFile(path.join(builtinDir, 'z.js'), P('z'))
    const r = await loadProvidersFromSources({
      userDir: await mk('providers'),
      pluginRoots: { global: path.join(root, 'plugins') },
      builtinDir,
      config: cfgOf({ disabledPlatforms: ['z'] }),
    })
    expect(r.providers).toEqual([])
    // 同一个 id 在多个来源里只列一行（否则管理页会出现两条一模一样的「已停用」）
    expect(r.disabledSources.map((s) => s.id)).toEqual(['z'])
    expect(r.disabledSources[0]!.origin).toBe('plugin')
  })
})
