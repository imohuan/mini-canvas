/**
 * 共享技能接口（HTTP 面）：挂载 / 清单 / 删除。
 *
 * 为什么只锁这三条：多 Agent 的目录链接逻辑在 sharedSkillLink.test 里钉死，
 * 这里锁「路由 → 服务」这一层不漂移（名字、返回形状、错误码）。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { agentRoutes } from '../routes/agent.js'
import { AgentConfigService } from './config.js'
import type { AgentKvPort } from '../ports.js'

function memoryKv(): AgentKvPort {
  const data = new Map<string, unknown>()
  return {
    async get<T>(type: string, key: string) {
      return data.get(type + '/' + key) as T | undefined
    },
    async set(type: string, key: string, value: unknown) {
      data.set(type + '/' + key, value)
    },
  }
}

let dir: string
let config: AgentConfigService
let app: Hono

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-shared-api-'))
  config = new AgentConfigService(dir, { kv: memoryKv() })
  app = agentRoutes(config, { getPolicy: () => ({ enabled: false, rules: [] }) } as never)
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

async function seedShared(name: string): Promise<void> {
  const root = path.join(dir, 'skills', name)
  await fs.mkdir(root, { recursive: true })
  await fs.writeFile(
    path.join(root, 'SKILL.md'),
    '---\nname: ' + name + '\ndescription: "共享技能: 描述带冒号"\n---\n\n# 包',
    'utf8',
  )
}

describe('共享技能接口', () => {
  it('GET /api/agent/skills/shared：列共享库；description 去掉 YAML 引号', async () => {
    await seedShared('seedance-2.0')
    const res = await app.request('http://localhost/api/agent/skills/shared')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; skills: Array<{ name: string; description: string }> }
    expect(body.ok).toBe(true)
    expect(body.skills[0]).toMatchObject({ name: 'seedance-2.0', description: '共享技能: 描述带冒号' })
  })

  it('POST /api/agent/skills/link：挂到当前 Agent（返回的 sharedDir 指向共享库）', async () => {
    await seedShared('seedance-2.0')
    const res = await app.request('http://localhost/api/agent/skills/link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'seedance-2.0' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; skills: Array<{ sharedDir?: string }> }
    expect(body.ok).toBe(true)
    expect(body.skills[0].sharedDir).toContain(path.join('skills', 'seedance-2.0'))
  })

  it('DELETE /api/agent/skills/shared/:name：共享目录与 Agent 目录链接一起消失', async () => {
    await seedShared('seedance-2.0')
    await app.request('http://localhost/api/agent/skills/link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'seedance-2.0' }),
    })
    const res = await app.request('http://localhost/api/agent/skills/shared/seedance-2.0', { method: 'DELETE' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; removed: string }
    expect(body).toMatchObject({ ok: true, removed: 'seedance-2.0' })
    await expect(fs.access(path.join(dir, 'skills', 'seedance-2.0'))).rejects.toThrow()
  })

  it('不存在的技能：POST link 返回 400（消息里带名字）', async () => {
    const res = await app.request('http://localhost/api/agent/skills/link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'nope' }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { ok: boolean; error: string }
    expect(body.ok).toBe(false)
    expect(body.error).toContain('nope')
  })
})
