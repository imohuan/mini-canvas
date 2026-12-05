/**
 * MCP 配置回显边界：管理令牌与请求方 Agent id 永远不出现在 GET / 添加 / 删除的响应里。
 *
 * 真出过的风险：内置画布 MCP 的识别依赖 `builtinCanvasUrl`（开关关闭时为空），
 * 于是磁盘上遗留的 `canvas` 条目会被当成普通 MCP 原样回显 headers。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentConfigService } from './config.js'
import { agentRoot } from './agentPaths.js'
import { loadSystemConfig, writeSystemConfig } from './configTools.js'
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
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-mcp-redact-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('MCP 配置回显', () => {
  it('内置条目的 headers 永不出现在配置响应里（开关关闭也拦住）', async () => {
    const first = new AgentConfigService(dir, { kv: memoryKv() })
    await first.ensureBuiltinCanvasMcp('http://127.0.0.1:8865/mcp', {
      'x-admin-token': 'secret-token',
    })
    const live = await first.mcpServers()
    expect(live.find((m) => m.name === 'canvas')?.builtin).toBe(true)
    expect(JSON.stringify(live)).not.toContain('secret-token')
    expect(JSON.stringify(live)).not.toContain('x-agent-id')

    // 重启后内置开关关闭：新实例不知道 builtinCanvasUrl，仍不能把遗留令牌回显
    const disabled = new AgentConfigService(dir, { kv: memoryKv() })
    const afterRestart = await disabled.mcpServers()
    expect(JSON.stringify(afterRestart)).not.toContain('secret-token')
    expect(JSON.stringify(afterRestart)).not.toContain('x-agent-id')
  })

  it('普通 MCP 也剥掉敏感头，但保留用户自己的其它头', async () => {
    const svc = new AgentConfigService(dir, { kv: memoryKv() })
    await svc.mcpServers() // 先初始化 agent_state
    const root = agentRoot(dir)
    const cfg = await loadSystemConfig(root, 'canvas-agent')
    cfg.tools = {
      ...(cfg.tools ?? {}),
      mcpServers: [
        ...(cfg.tools?.mcpServers ?? []),
        {
          name: 'user-one',
          config: {
            type: 'http',
            url: 'http://127.0.0.1:9999/mcp',
            headers: {
              'x-admin-token': 'user-secret',
              'x-agent-id': '../evil',
              'x-custom': 'keep',
            },
          },
        },
      ],
    }
    await writeSystemConfig(root, cfg, 'canvas-agent')

    const rows = await svc.mcpServers()
    const user = rows.find((m) => m.name === 'user-one')
    const text = JSON.stringify(user)
    expect(text).not.toContain('user-secret')
    expect(text).not.toContain('../evil')
    expect((user?.config as { headers?: Record<string, unknown> }).headers).toEqual({ 'x-custom': 'keep' })
  })

  it('updateMcpServer 能改配置和名字，不撞同名', async () => {
    const svc = new AgentConfigService(dir, { kv: memoryKv() })
    await svc.addMcpServer({ name: 'one', kind: 'http', url: 'http://127.0.0.1:9001/mcp' })
    await svc.addMcpServer({ name: 'two', kind: 'http', url: 'http://127.0.0.1:9002/mcp' })

    await expect(
      svc.updateMcpServer({ name: 'two', originalName: 'one', kind: 'http', url: 'http://127.0.0.1:9003/mcp' }),
    ).rejects.toThrow(/已有同名/)

    const rows = await svc.updateMcpServer({
      name: 'one-new',
      originalName: 'one',
      kind: 'stdio',
      command: 'node',
      args: ['server.js'],
      permission: 'rw',
    })
    expect(rows.find((m) => m.name === 'one')).toBeUndefined()
    expect(rows.find((m) => m.name === 'one-new')).toMatchObject({
      permission: 'rw',
      config: { command: 'node', args: ['server.js'] },
    })
    expect(rows.find((m) => m.name === 'two')).toBeDefined()
    await expect(svc.updateMcpServer({ name: 'nope', kind: 'http', url: 'http://127.0.0.1:9004/mcp' })).rejects.toThrow(
      /没有名为/,
    )
  })
})
