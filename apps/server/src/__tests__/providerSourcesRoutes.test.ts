/**
 * 多来源平台的管理接口（用户 2026-12-03）。
 *
 * 锁三件事：
 * 1. 随包自带的平台**不再复制**进数据目录，但照常出现在清单里、能开关能配账号；
 * 2. 插件自带的平台跟随插件目录出现，标成「插件 · 名字」；
 * 3. 只有数据目录里的能删；插件 / 随包返回 403 并说清原因。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCloudServer, type CloudServer } from '../server.js'

let dir = ''
let pluginsDir = ''
let srv: CloudServer

const P = (id: string) => `
export const id = '${id}'
export const config = [{ key: 'apiKey', label: '密钥', type: 'secret' }]
export const actions = [{ id: '${id}:gen', title: '${id} 模型', nodeTypes: ['image'] }]
export async function submit() { return { done: true } }
`

async function call(method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await srv.app.fetch(
    new Request('http://localhost' + url, {
      method,
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    }),
  )
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any }
}

async function rows(): Promise<any[]> {
  return (await call('GET', '/api/providers')).json.providers
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'provsrc-routes-'))
  pluginsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'provsrc-plugins-'))
  // 数据目录里只放用户自己的平台
  await fs.mkdir(path.join(dir, 'providers'), { recursive: true })
  await fs.writeFile(path.join(dir, 'providers', 'mine.js'), P('mine'))
  // 一个带平台的插件
  const pdir = path.join(pluginsDir, 'plugin-x')
  await fs.mkdir(path.join(pdir, 'providers'), { recursive: true })
  await fs.writeFile(
    path.join(pdir, 'package.json'),
    JSON.stringify({ name: '@plume-canvas/plugin-x', plume: { title: '插件 X', web: { entry: 'dist/web.js' } } }),
  )
  await fs.writeFile(path.join(pdir, 'providers', 'from-plugin.js'), P('from-plugin'))
  srv = await createCloudServer({ port: 0, dir, pluginsDir, watchProviders: false, agent: false })
})

afterEach(async () => {
  await srv.shutdown()
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  await fs.rm(pluginsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('多来源平台清单', () => {
  it('随包自带平台不再复制进数据目录，但照常出现在清单里', async () => {
    // 数据目录里只有用户自己的那个；随包的（web2api-*）不该被复制进来
    expect((await fs.readdir(path.join(dir, 'providers'))).sort()).toEqual(['mine.js'])
    const list = await rows()
    const shipped = list.find((r) => r.id === 'web2api-image')
    expect(shipped).toBeTruthy()
    expect(shipped.origin).toBe('builtin')
    expect(shipped.deletable).toBe(false)
    expect(shipped.enabled).toBe(true)
  })

  it('插件自带的平台出现在清单里，并标出来源插件', async () => {
    const row = (await rows()).find((r) => r.id === 'from-plugin')
    expect(row).toMatchObject({ origin: 'plugin', deletable: false })
    expect(row.owner).toMatchObject({ id: 'plugin-x', title: '插件 X' })
  })

  it('用户平台可以删；插件 / 随包返回 403 且说清原因', async () => {
    expect((await call('DELETE', '/api/providers/mine.js')).status).toBe(200)

    const plugin = await call('DELETE', '/api/providers/from-plugin.js')
    expect(plugin.status).toBe(403)
    expect(plugin.json.error).toContain('插件')

    const builtin = await call('DELETE', '/api/providers/web2api-image.js')
    expect(builtin.status).toBe(403)
    expect(builtin.json.error).toContain('随包自带')
  })

  it('插件 / 随包平台可以停用、可以配账号（只是不能删）', async () => {
    expect((await call('POST', '/api/providers/from-plugin.js/disable')).status).toBe(200)
    let list = await rows()
    expect(list.find((r) => r.id === 'from-plugin')).toMatchObject({ enabled: false, origin: 'plugin' })

    expect((await call('POST', '/api/providers/from-plugin.js/enable')).status).toBe(200)
    list = await rows()
    expect(list.find((r) => r.id === 'from-plugin')?.enabled).toBe(true)

    const saved = await call('PUT', '/api/providers/from-plugin.js/values', {
      platformId: 'from-plugin',
      shared: { apiKey: 'sk-plugin' },
      accountFields: ['apiKey'],
      accounts: [{ id: 'main', default: true, values: { apiKey: 'sk-plugin' } }],
    })
    expect(saved.status).toBe(200)
    const cfg = JSON.parse(await fs.readFile(path.join(dir, 'providers-config.json'), 'utf8'))
    expect(cfg.config['from-plugin.apiKey.[0]']).toBe('sk-plugin')

    // 停用后用平台 id 记住：文件还在、只是不装载
    await call('POST', '/api/providers/from-plugin.js/disable')
    const afterDisable = JSON.parse(await fs.readFile(path.join(dir, 'providers-config.json'), 'utf8'))
    expect(afterDisable.disabledPlatforms).toContain('from-plugin')
    // 同时也要能列出来（管理页要能看到「已停用」并恢复）
    expect((await rows()).find((r) => r.id === 'from-plugin')).toMatchObject({ enabled: false, origin: 'plugin' })
  })
})

describe('下单开关保护', () => {
  it('关掉的模型 / 停用的平台都不能下单，并说清原因', async () => {
    // 直接用默认画布（首次读取即存在），省掉建画布的形态依赖
    const canvasId = 'default'
    const added = await call('POST', '/api/canvas/nodes', {
      add: [{ type: 'image', data: {} }],
    })
    expect(added.status).toBe(200)
    const nodeId = added.json.added?.[0]
    expect(nodeId).toBeTruthy()

    // 先关掉这个模型
    expect(
      (await call('PUT', '/api/providers/model-disabled', { platformId: 'mine', disabled: ['mine:gen'] })).status,
    ).toBe(200)
    const blocked = await call('POST', '/api/jobs', { canvasId, nodeId, actionId: 'mine:gen' })
    expect(blocked.status).toBe(400)
    expect(blocked.json.error).toContain('已关闭')

    // 打开模型、停用平台 → 也不让下单
    await call('PUT', '/api/providers/model-disabled', { platformId: 'mine', disabled: [] })
    expect((await call('POST', '/api/providers/mine.js/disable')).status).toBe(200)
    const down = await call('POST', '/api/jobs', { canvasId, nodeId, actionId: 'mine:gen' })
    expect(down.status).toBe(400)
    expect(down.json.error).toContain('已停用')
  })
})
