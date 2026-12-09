/** MCP `ask`：无副作用，原样返回用户确认后的 values。 */
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCanvasMcpServer, listTools } from '../mcp/server'
import { CanvasDocument } from '../mcp/canvasDoc'
import { CanvasStore } from '../store/canvasStore'
import { CanvasResourceStore } from '../store/canvasResources'

async function withServer(fn: (call: (name: string, args: Record<string, unknown>) => Promise<any>) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-ask-'))
  try {
    const doc = new CanvasDocument(new CanvasStore(dir), new CanvasResourceStore(dir))
    const server = createCanvasMcpServer(doc)
    const reg = (server as unknown as {
      _registeredTools: Record<string, { handler: (a: unknown, e?: unknown) => Promise<{ content: Array<{ text: string }> }> }>
    })._registeredTools
    const call = async (name: string, args: Record<string, unknown>) => {
      const tool = reg[name]
      if (!tool) throw new Error('没有注册工具 ' + name)
      const res = await tool.handler(args, { signal: new AbortController().signal })
      return JSON.parse(res.content[0]!.text)
    }
    await fn(call)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

describe('ask 工具', () => {
  it('在工具清单里，且名字能被 SDK 合法拼接', () => {
    const names = listTools().map((t) => t.name)
    expect(names).toContain('ask')
    expect('mcp__canvas__ask').toMatch(/^[A-Za-z0-9_-]+$/)
  })

  it('确认后原样返回 values', async () => {
    await withServer(async (call) => {
      const r = await call('ask', {
        title: '确认参数',
        fields: [{ key: 'ratio', type: 'select', options: [{ label: '16:9', value: '16:9' }] }],
        values: { ratio: '16:9' },
      })
      expect(r).toEqual({ ok: true, values: { ratio: '16:9' } })
    })
  })

  it('取消返回结构化取消，而不是拒绝', async () => {
    await withServer(async (call) => {
      const r = await call('ask', { title: '要不要继续', cancelled: true })
      expect(r).toEqual({ ok: true, cancelled: true })
    })
  })
})

describe('render_ui 工具', () => {
  it('在工具清单里，并原样返回 HTML（无副作用）', async () => {
    expect(listTools().map((t) => t.name)).toContain('render_ui')
    await withServer(async (call) => {
      const r = await call('render_ui', { title: '观察卡', html: '<b>hi</b>' })
      expect(r).toEqual({ ok: true, title: '观察卡', html: '<b>hi</b>' })
    })
  })
})
