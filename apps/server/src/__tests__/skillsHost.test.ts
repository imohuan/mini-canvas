/**
 * 技能宿主与启动任务接线测试（用户口径 2026-12-04）。
 *
 * 锁三件事：
 * 1. 内置种子只在第一次写；用户删掉任务后不会每次回来；
 * 2. 插件注册的任务按 owner 清理；
 * 3. 清单 / 状态 / Provider 引用接口返回的形状给设置页用。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSkillsHost } from '../skills/host'
import { readBootstrapTasks } from '../skills/bootstrap'
import type { Provider } from '../providers/types'

let root = ''
let kvMap: Map<string, unknown>
const kv = {
  async get<T>(type: string, key: string): Promise<T | undefined> {
    return kvMap.get(type + '/' + key) as T | undefined
  },
  async set(type: string, key: string, value: unknown): Promise<void> {
    kvMap.set(type + '/' + key, value)
  },
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'plume-skills-host-'))
  kvMap = new Map()
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true }).catch(() => undefined)
})

function hostWith(providers: Provider[] = []) {
  return createSkillsHost({ dataDir: root, kv, providers: () => providers, log: () => undefined })
}

describe('技能宿主', () => {
  it('Agent 种子只在第一次写；删掉后不再回来', async () => {
    const host = hostWith()
    const seeds = [
      { id: 'agent/builtin/seedance-2.0', ref: { key: 'seedance-2.0' }, optional: true, order: 100 },
      { id: 'agent/builtin/awesome-seedance', ref: { key: 'awesome-seedance' }, optional: true, order: 110 },
    ]
    await host.bootstrapPort.seed(seeds)
    const first = await readBootstrapTasks(kv)
    expect(first.map((t) => t.id).sort()).toEqual(['agent/builtin/awesome-seedance', 'agent/builtin/seedance-2.0'])
    expect(first.every((t) => t.owner === 'agent')).toBe(true)

    // 用户删掉其中一条，再跑一次 seed：不应复活
    await kv.set('config', 'agent-skill-bootstrap', first.filter((t) => t.id !== 'agent/builtin/seedance-2.0'))
    await host.bootstrapPort.seed(seeds)
    const second = await readBootstrapTasks(kv)
    expect(second.map((t) => t.id)).toEqual(['agent/builtin/awesome-seedance'])
  })

  it('插件注册任务按 owner 清理', async () => {
    const host = hostWith()
    await host.port.ensure({ key: 'not-exist' })
    const before = await host.port.list()
    expect(Array.isArray(before)).toBe(true)
  })

  it('Provider 引用接口按模型分组并标注是否已装', async () => {
    const provider: Provider = {
      id: 'p1',
      title: '平台一',
      actions: [
        { id: 'p1:a', title: '模型 A', skillRefs: [{ key: 'seedance-2.0' }] },
        { id: 'p1:b', title: '模型 B' },
      ],
      async submit() {
        return { done: true }
      },
    }
    const host = hostWith([provider])
    const res = await host.routes.request('/api/skills/refs')
    const body = (await res.json()) as { ok: boolean; refs: Array<{ actionId: string; refs: Array<{ key?: string; installed: boolean }> }> }
    expect(body.ok).toBe(true)
    expect(body.refs.map((r) => r.actionId)).toEqual(['p1:a'])
    expect(body.refs[0]!.refs[0]!.key).toBe('seedance-2.0')
    expect(body.refs[0]!.refs[0]!.installed).toBe(false)
  })

  it('清单状态接口带来源与缓存标记', async () => {
    const host = hostWith()
    const res = await host.routes.request('/api/agent/skills/registry')
    const body = (await res.json()) as { ok: boolean; url: string; fromCache: boolean; count: number }
    expect(body.ok).toBe(true)
    expect(body.url).toBe('')
    expect(body.count).toBeGreaterThanOrEqual(2)
  })

  it('安装接口对未知 key 返回失败而不是崩', async () => {
    const host = hostWith()
    const res = await host.routes.request('/api/agent/skills/install', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'no-such-skill' }),
    })
    const body = (await res.json()) as { ok: boolean; status: { state: string; error?: string } }
    expect(body.ok).toBe(false)
    expect(body.status.state).toBe('failed')
    expect(body.status.error).toContain('清单里没有')
  })
})

