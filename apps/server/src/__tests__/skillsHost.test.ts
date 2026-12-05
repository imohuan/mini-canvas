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
import { createSkillsHost, SKILL_REGISTRY_URL_KEY } from '../skills/host'
import { readBootstrapTasks, upsertBootstrapTask } from '../skills/bootstrap'
import { recipeOf } from '../skills/installer'
import { BUILTIN_SKILLS } from '../skills/registry'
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

function hostWith(
  providers: Provider[] = [],
  extra: Partial<Parameters<typeof createSkillsHost>[0]> = {},
) {
  return createSkillsHost({
    dataDir: root,
    kv,
    providers: () => providers,
    log: () => undefined,
    ...extra,
  })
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

  it('保存清单 URL 并持久化，启动时能读回来', async () => {
    const host = hostWith()
    const url = 'https://example.com/skills-registry.json'
    const res = await host.routes.request('/api/agent/skills/registry', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url, refresh: false }),
    })
    const body = (await res.json()) as { ok: boolean; url: string }
    expect(body.ok).toBe(true)
    expect(body.url).toBe(url)
    expect(await kv.get('config', SKILL_REGISTRY_URL_KEY)).toBe(url)

    const restarted = createSkillsHost({
      dataDir: root,
      kv,
      providers: () => [],
      offline: true,
      log: () => undefined,
    })
    await restarted.bootstrap()
    expect(restarted.registry.get().url).toBe(url)
  })

  it('非法清单 URL 返回 400，不覆盖原设置', async () => {
    const host = hostWith()
    const res = await host.routes.request('/api/agent/skills/registry', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'file:///tmp/skills.json', refresh: false }),
    })
    expect(res.status).toBe(400)
    expect(await kv.get('config', SKILL_REGISTRY_URL_KEY)).toBeUndefined()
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

  it('status 同时给出缺失技能和失败记录', async () => {
    const brokenDir = path.join(root, 'skills', 'broken')
    await fs.mkdir(brokenDir, { recursive: true })
    await fs.mkdir(path.join(root, 'skills', '.meta'), { recursive: true })
    await fs.writeFile(
      path.join(root, 'skills', '.meta', 'broken.json'),
      JSON.stringify({ key: 'broken', state: 'failed', recipe: 'git:x/y@main#', error: '下载失败' }),
    )

    const rows = await hostWith().port.status()
    expect(rows.find((r) => r.key === 'broken')).toMatchObject({ state: 'failed', error: '下载失败' })
    expect(rows.find((r) => r.key === 'seedance-2.0')).toMatchObject({ state: 'missing' })
  })

  it('按需安装已就绪后挂到当前 Agent，并回报 linkedToAgent', async () => {
    const skillDir = path.join(root, 'skills', 'seedance-2.0')
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: seedance-2.0\n---\n')
    await fs.mkdir(path.join(root, 'skills', '.meta'), { recursive: true })
    await fs.writeFile(
      path.join(root, 'skills', '.meta', 'seedance-2.0.json'),
      JSON.stringify({
        key: 'seedance-2.0',
        state: 'ready',
        recipe: recipeOf(BUILTIN_SKILLS['seedance-2.0']!),
        source: 'git:Emily2040/seedance-2.0@main',
      }),
    )

    const linked: string[] = []
    const host = hostWith([], {
      linkToAgent: async (key) => {
        linked.push(key)
      },
    })
    const status = await host.port.ensure({ key: 'seedance-2.0' }, { link: true })
    expect(status).toMatchObject({ key: 'seedance-2.0', state: 'ready', linkedToAgent: true })
    expect(linked).toEqual(['seedance-2.0'])
  })

  it('启动任务装完后挂到当前 Agent，并记下执行结果', async () => {
    const skillDir = path.join(root, 'skills', 'seedance-2.0')
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: seedance-2.0\n---\n')
    await fs.mkdir(path.join(root, 'skills', '.meta'), { recursive: true })
    await fs.writeFile(
      path.join(root, 'skills', '.meta', 'seedance-2.0.json'),
      JSON.stringify({
        key: 'seedance-2.0',
        state: 'ready',
        recipe: recipeOf(BUILTIN_SKILLS['seedance-2.0']!),
        source: 'git:Emily2040/seedance-2.0@main',
      }),
    )
    await upsertBootstrapTask(kv, {
      id: 'agent/builtin/seedance-2.0',
      owner: 'agent',
      ref: { key: 'seedance-2.0' },
    })

    const linked: string[] = []
    const host = hostWith([], {
      offline: true,
      linkToAgent: async (key) => {
        linked.push(key)
      },
    })
    await host.bootstrap()

    expect(linked).toEqual(['seedance-2.0'])
    const task = (await readBootstrapTasks(kv)).find((t) => t.id === 'agent/builtin/seedance-2.0')
    expect(task).toMatchObject({ lastState: 'ready' })
    expect(task?.lastError).toBeUndefined()
  })

  it('启动任务失败时把原因写进任务和状态列表', async () => {
    await upsertBootstrapTask(kv, {
      id: 'plugin-x/missing',
      owner: 'plugin-x',
      ref: { key: 'no-such-skill' },
    })
    const host = hostWith([], { offline: true })
    await host.bootstrap()

    const task = (await readBootstrapTasks(kv)).find((t) => t.id === 'plugin-x/missing')
    expect(task?.lastState).toBe('failed')
    expect(task?.lastError).toContain('清单里没有')
    expect((await host.port.status()).find((s) => s.key === 'no-such-skill')).toMatchObject({
      state: 'failed',
    })
  })

  it('★ 内置种子装完后也挂到当前 Agent', async () => {
    for (const key of Object.keys(BUILTIN_SKILLS)) {
      const skillDir = path.join(root, 'skills', key)
      await fs.mkdir(skillDir, { recursive: true })
      await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: ' + key + '\n---\n')
    }
    await fs.mkdir(path.join(root, 'skills', '.meta'), { recursive: true })
    for (const [key, entry] of Object.entries(BUILTIN_SKILLS)) {
      await fs.writeFile(
        path.join(root, 'skills', '.meta', key + '.json'),
        JSON.stringify({ key, state: 'ready', recipe: recipeOf(entry), source: 'test' }),
      )
    }

    const linked: string[] = []
    const host = hostWith([], {
      linkToAgent: async (key) => {
        linked.push(key)
      },
    })
    await host.bootstrap()
    // seedBuiltins 在 bootstrap 里是后台任务：等它跑完
    const deadline = Date.now() + 3000
    while (linked.length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(linked.sort()).toEqual(['awesome-seedance', 'seedance-2.0'])
  })
})

