/**
 * 真 NPM 只读端到端（网络可用时跑）：搜索端点 + packument 404 语义。
 * 不做安装（包未发布时 404 是预期；发布后由发布流程验证）。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCloudServer } from '../server.js'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-npmreal-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('NPM 路由 · 真 registry（只读）', () => {
  it('搜索端点连通且只回白名单前缀内的包（可能为空，但结构必须对）', async () => {
    const srv = await createCloudServer({ port: 0, dir, watchProviders: false })
    const res = await srv.app.fetch(new Request('http://x/api/npm-plugins/search?q=plume-canvas'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; results: Array<{ pkg: string }> }
    expect(body.ok).toBe(true)
    expect(Array.isArray(body.results)).toBe(true)
    // 过滤语义：所有结果的包名都在白名单前缀内（DEFAULT_PREFIXES：@plume-canvas/ 与 plume-canvas-；
    // 测试曾写 @imohuan/，但那不是路由白名单 —— 白名单见 npmPlugins.ts DEFAULT_PREFIXES）
    for (const r of body.results) {
      expect(r.pkg.startsWith('@plume-canvas/') || r.pkg.startsWith('plume-canvas-')).toBe(true)
    }
    await srv.shutdown()
  /**
   * 这个用例打的是**真实 npm registry**：候选池要发 4 路搜索（2 前缀 + 维护者 + 关键词），
   * 再对每个匹配到的包并发查 packument。实测单次端到端 8~19 秒，取决于外网快慢与机器负载
   * （2026-12-17 实测：本机直调 7.7 秒，测试进程里跑就超 30 秒）。
   *
   * 路由本身已经优化成并发（见 npmPlugins.ts candidateNames）；这里放宽时限只是承认
   * "它依赖外网"这个事实，不是替代码掩盖问题 —— 真断网时它照样会红。
   */
  }, 90_000)

  it('install 未发布的包 → 404（packument 查无此包）', async () => {
    const srv = await createCloudServer({ port: 0, dir, watchProviders: false })
    const res = await srv.app.fetch(new Request('http://x/api/npm-plugins/install', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ package: '@plume-canvas/plugin-not-exist-xyz', confirm: true }),
    }))
    expect(res.status).toBe(404)
    await srv.shutdown()
  }, 30_000)
})
