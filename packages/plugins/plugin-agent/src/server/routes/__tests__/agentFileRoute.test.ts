/**
 * /api/agent/file —— 工具卡片取图片字节（用户口径 2026-12-01）。
 *
 * 这条路由是「能看缩略图」的前提，也是唯一一条把本机文件发给浏览器的新通道，
 * 所以两头都要钉住：Agent 数据根里的图片能取到；根外、非图片、缺 file 的一律拒绝。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentRoutes } from '../agent.js'
import { ensureScenarioAssets } from '../../agent/testModel.js'

let dir: string
let app: ReturnType<typeof agentRoutes>

/** 只测取图路由：配置 / 运行时用不到，传空壳即可 */
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-file-'))
  app = agentRoutes({ dataDir: dir } as never, {} as never)
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

async function get(query: string): Promise<Response> {
  return app.request('http://localhost/api/agent/file' + query)
}

describe('/api/agent/file', () => {
  it('Agent 数据根里的 PNG 能取到，且 content-type 是 image/png', async () => {
    const { image } = await ensureScenarioAssets(dir)
    const res = await get('?path=' + encodeURIComponent(image))
    expect(res.status).toBe(200)
    expect(String(res.headers.get('content-type'))).toContain('image/png')
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect(bytes.length).toBeGreaterThan(100)
  })

  it('数据根之外的图片一律拒绝（含 .. 绕行）', async () => {
    const outside = path.join(dir, '..', 'outside.png')
    const res = await get('?path=' + encodeURIComponent(outside))
    expect(res.status).toBe(400)
  })

  it('非图片扩展名拒绝（不能拿它读源码 / 配置）', async () => {
    const { dir: scenario } = await ensureScenarioAssets(dir)
    const res = await get('?path=' + encodeURIComponent(path.join(scenario, 'notes.md')))
    expect(res.status).toBe(400)
  })

  it('文件不存在时 404', async () => {
    const missing = path.join(dir, 'agent', 'nothing.png')
    const res = await get('?path=' + encodeURIComponent(missing))
    expect(res.status).toBe(404)
  })
})
