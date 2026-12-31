/**
 * updateChecker —— 更新检查器（发布体系 Task 2）。
 *
 * 只提示不自动装（用户口径 2026-11-20）：
 * checkAll 汇总「已装插件 + server 自身」的最新版与本地版比对，
 * 有新版就列出来；装不装由用户在插件管理页手动决定。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compareVersions, createUpdateChecker } from '../updater/checker.js'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-checker-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('compareVersions', () => {
  it('1.2.0 < 1.3.0', () => expect(compareVersions('1.2.0', '1.3.0')).toBe(-1))
  it('1.0.0 = 1.0.0', () => expect(compareVersions('1.0.0', '1.0.0')).toBe(0))
  it('2.0.0 > 1.9.9', () => expect(compareVersions('2.0.0', '1.9.9')).toBe(1))
  it('1.0.0-beta 与 1.0.0（有后缀按小处理）', () => {
    const r = compareVersions('1.0.0-beta', '1.0.0')
    expect(r).toBe(-1)
  })
  it('1.0.0-beta.1 < 1.0.0-beta.2（预发布段逐段比）', () => expect(compareVersions('1.0.0-beta.1', '1.0.0-beta.2')).toBe(-1))
  it('坏版本号 abc 与 0.0.1（NaN 兜底按 0，不误判「大于一切」）', () => expect(compareVersions('abc', '0.0.1')).toBe(-1))
})

/** 假 npmClient：packument 恒返回 latest=2.0.0 */
const fakeClient = (latestMap: Record<string, string>) => ({
  packument: async (name: string) => ({
    name,
    'dist-tags': { latest: latestMap[name] ?? '0.0.0' },
    versions: { [latestMap[name] ?? "0.0.0"]: { version: latestMap[name] ?? "0.0.0", tarball: "x" } },
    time: {},
  }),
})

describe('createUpdateChecker', () => {
  it('从插件落盘 package.json 读 plume.title 带进报告（不在代码里硬编码名字）', async () => {
    const rec = path.join(dir, '.npm-installed.json')
    await fs.writeFile(rec, JSON.stringify({ '@plume-canvas/plugin-node-image': { pkg: '@plume-canvas/plugin-node-image', version: '0.1.7', installedAt: '2026-01-01' } }))
    const pluginsDir = path.join(dir, 'plugins')
    const pkgDir = path.join(pluginsDir, 'plume-canvas__plugin-node-image')
    await fs.mkdir(pkgDir, { recursive: true })
    await fs.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@plume-canvas/plugin-node-image', plume: { title: '图片节点' } }))
    const checker = createUpdateChecker({
      npmClient: fakeClient({ '@plume-canvas/plugin-node-image': '0.1.8' }),
      installedRecordFile: rec,
      serverPkgName: '@plume-canvas/server',
      currentServerVersion: '0.1.0',
      builtinManifest: { plugins: { '@plume-canvas/plugin-node-image': 'latest' } },
      pluginsDir,
    })
    const report = await checker.checkAll()
    expect(report.plugins).toContainEqual({
      pkg: '@plume-canvas/plugin-node-image',
      local: '0.1.7',
      latest: '0.1.8',
      builtin: true,
      title: '图片节点',
    })
  })

  it('报告带上最新版的标题 / 描述 / 更新说明（plume.description 与 plume.changelog）', async () => {
    const rec = path.join(dir, '.npm-installed.json')
    await fs.writeFile(rec, JSON.stringify({ '@plume-canvas/plugin-node-image': { pkg: '@plume-canvas/plugin-node-image', version: '0.1.7', installedAt: '2026-01-01' } }))
    const pluginsDir = path.join(dir, 'plugins')
    const pkgDir = path.join(pluginsDir, 'plume-canvas__plugin-node-image')
    await fs.mkdir(pkgDir, { recursive: true })
    await fs.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({
      name: '@plume-canvas/plugin-node-image',
      plume: { title: '旧标题', description: '旧描述' },
    }))
    const checker = createUpdateChecker({
      npmClient: {
        packument: async (name: string) => ({
          name,
          'dist-tags': { latest: '0.1.8' },
          versions: {
            '0.1.8': {
              version: '0.1.8',
              tarball: 'x',
              plume: {
                title: '图片节点',
                description: '图片节点的最新说明',
                changelog: { '0.1.8': '新增裁剪预览\n修复透明图导出' },
              },
            },
          },
          time: {},
        }),
      },
      installedRecordFile: rec,
      serverPkgName: '@plume-canvas/server',
      currentServerVersion: '0.1.0',
      builtinManifest: { plugins: { '@plume-canvas/plugin-node-image': 'latest' } },
      pluginsDir,
    })
    const report = await checker.checkAll()
    expect(report.plugins[0]).toMatchObject({
      pkg: '@plume-canvas/plugin-node-image',
      local: '0.1.7',
      latest: '0.1.8',
      builtin: true,
      title: '图片节点',
      description: '图片节点的最新说明',
      changelog: '新增裁剪预览\n修复透明图导出',
    })
  })

  it('package.json 里没有 plume.title 时，报告不带 title（前端退回短包名，不编造）', async () => {
    const rec = path.join(dir, '.npm-installed.json')
    await fs.writeFile(rec, JSON.stringify({ 'plugin-a': { pkg: 'plugin-a', version: '1.0.0', installedAt: '2026-01-01' } }))
    const pluginsDir = path.join(dir, 'plugins')
    await fs.mkdir(path.join(pluginsDir, 'plugin-a'), { recursive: true })
    await fs.writeFile(path.join(pluginsDir, 'plugin-a', 'package.json'), JSON.stringify({ name: 'plugin-a', plume: {} }))
    const checker = createUpdateChecker({
      npmClient: fakeClient({ 'plugin-a': '2.0.0' }),
      installedRecordFile: rec,
      serverPkgName: '@plume-canvas/server',
      currentServerVersion: '0.1.0',
      builtinManifest: { plugins: {} },
      pluginsDir,
    })
    const report = await checker.checkAll()
    expect(report.plugins[0]?.title).toBeUndefined()
  })

  it('已装插件有新版 → 报告列出', async () => {
    const rec = path.join(dir, '.npm-installed.json')
    await fs.writeFile(rec, JSON.stringify({ 'plugin-a': { pkg: 'plugin-a', version: '1.0.0', installedAt: '2026-01-01' } }))
    const checker = createUpdateChecker({
      npmClient: fakeClient({ "plugin-a": "2.0.0" }),
      installedRecordFile: rec,
      serverPkgName: "@plume-canvas/server",
      currentServerVersion: "0.1.0",
      builtinManifest: { plugins: { "plugin-a": "latest" } },
    })
    const report = await checker.checkAll()
    expect(report.plugins).toContainEqual({ pkg: 'plugin-a', local: '1.0.0', latest: '2.0.0', builtin: true })
  })

  it('已是最新 → 不进报告', async () => {
    const rec = path.join(dir, '.npm-installed.json')
    await fs.writeFile(rec, JSON.stringify({ 'plugin-a': { pkg: 'plugin-a', version: '2.0.0', installedAt: '2026-01-01' } }))
    const checker = createUpdateChecker({
      npmClient: fakeClient({ "plugin-a": "2.0.0" }),
      installedRecordFile: rec,
      serverPkgName: "@plume-canvas/server",
      currentServerVersion: "0.1.0",
      builtinManifest: { plugins: {} },
    })
    const report = await checker.checkAll()
    expect(report.plugins).toEqual([])
  })

  it('server 有新版 → report.server 出现', async () => {
    const rec = path.join(dir, '.npm-installed.json')
    await fs.writeFile(rec, JSON.stringify({}))
    const checker = createUpdateChecker({
      npmClient: fakeClient({ "@plume-canvas/server": "0.2.0" }),
      installedRecordFile: rec,
      serverPkgName: "@plume-canvas/server",
      currentServerVersion: "0.1.0",
      builtinManifest: { plugins: {} },
    })
    const report = await checker.checkAll()
    expect(report.server).toEqual({ current: '0.1.0', latest: '0.2.0' })
  })

  it('packument 查失败的单项跳过，不炸整体', async () => {
    const rec = path.join(dir, '.npm-installed.json')
    await fs.writeFile(rec, JSON.stringify({ 'plugin-a': { pkg: 'plugin-a', version: '1.0.0', installedAt: '2026-01-01' } }))
    const badClient = {
      packument: async () => { throw new Error("network down") },
    }
    const checker = createUpdateChecker({
      npmClient: badClient,
      installedRecordFile: rec,
      serverPkgName: "@plume-canvas/server",
      currentServerVersion: "0.1.0",
      builtinManifest: { plugins: {} },
    })
    const report = await checker.checkAll()
    expect(report.plugins).toEqual([])
    expect(report.server).toBeUndefined()
  })
})
