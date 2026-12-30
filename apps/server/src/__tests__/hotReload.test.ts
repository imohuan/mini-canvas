/**
 * 后台插件热装/热卸（闭环的真正最后一环）。
 *
 * 背景：原先后台半要"重启生效"。用户从 NPM 装完、界面立刻就用，不该被要求重启。
 * 内核 installPlugin/uninstallPlugin 本就支持运行期动作，路由代理也现查注册场，
 * 唯一障碍是 Hono 路由表冻死 —— 靠 start 时的 catch-all 兜底解决。
 *
 * 本测试钉住：同一进程内装完立刻可调、卸完立刻失效。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServerFramework } from '../serverFramework/index.js'
import {
  bindHotLoadedTracking,
  hotInstallServerPlugin,
  hotLoadedNames,
  hotUninstallServerPlugin,
} from '../serverFramework/hotLoad.js'

/** 种子插件：热装只认目录布局与产物，不依赖仓库里任何一个真实插件 */
const SEED_PLUGIN = [
  'export const name = "seed"',
  'export function apply(ctx) {',
  '  ctx.routes.get("/api/seed/meta", (c) => c.json({ name: "seed" }))',
  '}',
].join('\n')

let dir: string
let serverDir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-hot-'))
  serverDir = path.join(dir, 'server-plugins')
  await fs.mkdir(serverDir, { recursive: true })
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('后台插件热装/热卸（不重启）', () => {
  it('装完立刻可调、卸完立刻失效', async () => {
    const host = createServerFramework({ root: dir, hotFallback: true })
    await host.start()
    expect((await host.app.fetch(new Request('http://x/api/seed/meta'))).status).toBe(404)
    // 新布局：<插件根>/<目录名>/dist/server.js
    await fs.mkdir(path.join(serverDir, 'seed-plugin', 'dist'), { recursive: true })
    await fs.writeFile(path.join(serverDir, 'seed-plugin', 'dist', 'server.js'), SEED_PLUGIN, 'utf8')
    // id = 插件目录名（热装按该目录找 dist/server.js）
    const inst = await hotInstallServerPlugin(host.ctx, serverDir, 'seed-plugin')
    expect(inst.ok, inst.error).toBe(true)
    const meta = await host.app.fetch(new Request('http://x/api/seed/meta'))
    expect(meta.status).toBe(200)
    expect(((await meta.json()) as { name: string }).name).toBe('seed')
    const un = hotUninstallServerPlugin(host.ctx, 'seed-plugin')
    expect(un.ok, un.error).toBe(true)
    expect((await host.app.fetch(new Request('http://x/api/seed/meta'))).status).toBe(404)
    host.stop()
  }, 30_000)

  it('启动装载的插件（非热装）也能按 id 推出真名并卸掉', async () => {
    // 场景：服务启动时从目录扫进来（hotLoaded 里没有它），卸载只能从 id 现推真名。
    // 落盘 id 是 plume-canvas__plugin-seed、真名是 seed —— 不推就摘不掉（实测：卸完后台还在跑）。
    const host = createServerFramework({ root: dir, hotFallback: true })
    await host.start()
    // 模拟"启动装载"：直接登记（不走 hotInstallServerPlugin，故 hotLoaded 为空）
    host.ctx.installPlugin({ name: 'seed', apply: () => {} } as never)
    // 卸：靠 id 推名（plume-canvas__plugin-seed → seed）摘掉
    const un = hotUninstallServerPlugin(host.ctx, 'plume-canvas__plugin-seed')
    expect(un.ok, '应能从包名推出真名并卸载').toBe(true)
    host.stop()
  }, 30_000)

  it('★ 更新已加载的后台插件：同名热替换成功，路由切到新版', async () => {
    const host = createServerFramework({ root: dir, hotFallback: true })
    await host.start()
    const dirOfPlugin = path.join(serverDir, 'seed-plugin', 'dist')
    await fs.mkdir(dirOfPlugin, { recursive: true })
    const file = path.join(dirOfPlugin, 'server.js')
    const source = (version: string) =>
      [
        'export const name = "seed"',
        'export function apply(ctx) {',
        `  ctx.routes.get("/api/seed/meta", (c) => c.json({ version: "${version}" }))`,
        '}',
      ].join('\n')
    await fs.writeFile(file, source('v1'), 'utf8')
    const first = await hotInstallServerPlugin(host.ctx, serverDir, 'seed-plugin')
    expect(first.ok, first.error).toBe(true)
    const meta1 = (await (await host.app.fetch(new Request('http://x/api/seed/meta'))).json()) as { version: string }
    expect(meta1.version).toBe('v1')

    await fs.writeFile(file, source('v2'), 'utf8')
    const second = await hotInstallServerPlugin(host.ctx, serverDir, 'seed-plugin')
    expect(second.ok, second.error).toBe(true)
    expect(second.name).toBe('seed')
    const res = await host.app.fetch(new Request('http://x/api/seed/meta'))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { version: string }).version).toBe('v2')
    host.stop()
  }, 30_000)

  it('★ 热替换失败时回滚旧插件（线上路由不丢）', async () => {
    const host = createServerFramework({ root: dir, hotFallback: true })
    await host.start()
    const dirOfPlugin = path.join(serverDir, 'seed-plugin', 'dist')
    await fs.mkdir(dirOfPlugin, { recursive: true })
    const file = path.join(dirOfPlugin, 'server.js')
    await fs.writeFile(file, SEED_PLUGIN, 'utf8')
    const first = await hotInstallServerPlugin(host.ctx, serverDir, 'seed-plugin')
    expect(first.ok, first.error).toBe(true)

    await fs.writeFile(
      file,
      ['export const name = "seed"', 'export function apply() { throw new Error("v2 启动失败") }'].join('\n'),
      'utf8',
    )
    const bad = await hotInstallServerPlugin(host.ctx, serverDir, 'seed-plugin')
    expect(bad.ok).toBe(false)
    expect(String(bad.error)).toContain('v2 启动失败')
    // 旧插件被回滚：路由仍在、返回旧内容
    const res = await host.app.fetch(new Request('http://x/api/seed/meta'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ name: 'seed' })
    host.stop()
  }, 30_000)

  it('★ 热装走 file URL：依赖 import.meta.url 的模块能加载（createRequire / fileURLToPath）', async () => {
    const host = createServerFramework({ root: dir, hotFallback: true })
    await host.start()
    // 放在仓库工作目录下（Vitest 会拦截 root 之外的 file URL 动态 import —— 那里走数据 URL 退化路径）
    const localRoot = await fs.mkdtemp(path.join(process.cwd(), '.tmp-hot-meta-'))
    try {
      const dirOfPlugin = path.join(localRoot, 'meta-plugin', 'dist')
      await fs.mkdir(dirOfPlugin, { recursive: true })
      const file = path.join(dirOfPlugin, 'server.js')
      await fs.writeFile(
        file,
        [
          'import { createRequire } from "node:module"',
          'import { fileURLToPath } from "node:url"',
          'const requireFromHere = createRequire(import.meta.url)',
          'const here = fileURLToPath(import.meta.url)',
          'export const name = "meta"',
          'export function apply(ctx) {',
          '  ctx.routes.get("/api/meta/where", (c) => c.json({ here, hasRequire: typeof requireFromHere === "function" }))',
          '}',
        ].join('\n'),
        'utf8',
      )
      const inst = await hotInstallServerPlugin(host.ctx, localRoot, 'meta-plugin')
      expect(inst.ok, inst.error).toBe(true)
      const res = await host.app.fetch(new Request('http://x/api/meta/where'))
      expect(res.status).toBe(200)
      const body = (await res.json()) as { here: string; hasRequire: boolean }
      expect(body.hasRequire).toBe(true)
      expect(path.resolve(body.here)).toBe(path.resolve(file))
    } finally {
      host.stop()
      await fs.rm(localRoot, { recursive: true, force: true })
    }
  }, 30_000)

  it('★ 热装状态按宿主隔离，stop 后清空（不跨实例串）', async () => {
    const h1 = createServerFramework({ root: dir, hotFallback: true })
    const h2 = createServerFramework({ root: dir, hotFallback: true })
    const sink1: string[] = []
    const sink2: string[] = []
    bindHotLoadedTracking(h1.ctx, sink1)
    bindHotLoadedTracking(h2.ctx, sink2)
    await h1.start()
    await h2.start()
    await fs.mkdir(path.join(serverDir, 'seed-plugin', 'dist'), { recursive: true })
    await fs.writeFile(path.join(serverDir, 'seed-plugin', 'dist', 'server.js'), SEED_PLUGIN, 'utf8')
    const inst = await hotInstallServerPlugin(h1.ctx, serverDir, 'seed-plugin')
    expect(inst.ok, inst.error).toBe(true)
    expect(hotLoadedNames(h1.ctx)).toEqual(['seed'])
    expect(hotLoadedNames(h2.ctx)).toEqual([])
    expect(sink1).toContain('seed')
    expect(sink2).toEqual([])
    h1.stop()
    expect(hotLoadedNames(h1.ctx)).toEqual([])
    expect(sink1).toEqual([])
    expect(sink2).toEqual([])
    h2.stop()
  }, 30_000)
})
