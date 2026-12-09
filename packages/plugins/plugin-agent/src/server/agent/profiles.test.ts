/**
 * 多 Agent 配置：默认值、画布绑定、切换后的目录选择。
 *
 * 这些行为错了不会报错，只会「切了配置，读写的还是原来那套」—— 所以用单测钉住。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentProfileSelection, isSafeAgentId } from './profiles.js'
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
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-profiles-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('AgentProfileSelection', () => {
  it('没有存过配置 = 用内置 canvas-agent；画布没绑定也回落它', async () => {
    const sel = new AgentProfileSelection(dir, memoryKv())
    await sel.load()
    expect(sel.activeId).toBe('canvas-agent')
    expect(sel.agentIdForCanvas('a')).toBe('canvas-agent')
  })

  it('画布绑定生效；解除绑定后跟随全局默认', async () => {
    const kv = memoryKv()
    const sel = new AgentProfileSelection(dir, kv)
    await sel.load()
    await sel.bindCanvas('canvas-a', 'writer')
    expect(sel.agentIdForCanvas('canvas-a')).toBe('writer')
    expect(sel.agentIdForCanvas('canvas-b')).toBe('canvas-agent')
    await sel.bindCanvas('canvas-a', null)
    expect(sel.agentIdForCanvas('canvas-a')).toBe('canvas-agent')
  })

  it('切全局默认会影响没绑定的画布，不影响已绑定的', async () => {
    const sel = new AgentProfileSelection(dir, memoryKv())
    await sel.load()
    await sel.bindCanvas('bound', 'pinned')
    await sel.setActive('writer')
    expect(sel.agentIdForCanvas('free')).toBe('writer')
    expect(sel.agentIdForCanvas('bound')).toBe('pinned')
  })

  it('重启后配置仍然记得（KV 是真身）', async () => {
    const kv = memoryKv()
    const first = new AgentProfileSelection(dir, kv)
    await first.load()
    await first.setActive('writer')
    await first.bindCanvas('c1', 'writer')

    const second = new AgentProfileSelection(dir, kv)
    await second.load()
    expect(second.activeId).toBe('writer')
    expect(second.agentIdForCanvas('c1')).toBe('writer')
  })

  it('非法 id 一律拒绝（防路径穿越）', async () => {
    expect(isSafeAgentId('writer')).toBe(true)
    expect(isSafeAgentId('../evil')).toBe(false)
    expect(isSafeAgentId('a/b')).toBe(false)
    const sel = new AgentProfileSelection(dir, memoryKv())
    await expect(sel.create('../evil')).rejects.toThrow(/只能用字母/)
  })

  it('列出的配置带「是否已初始化」：目录在但没有 system_config 不能算配好', async () => {
    const agents = path.join(dir, 'agent', 'projects', 'plume-canvas', 'agents')
    await fs.mkdir(path.join(agents, 'empty', 'agent_state'), { recursive: true })
    const sel = new AgentProfileSelection(dir, memoryKv())
    const list = await sel.list()
    expect(list.find((p) => p.id === 'empty')).toMatchObject({ initialized: false })
  })
})
