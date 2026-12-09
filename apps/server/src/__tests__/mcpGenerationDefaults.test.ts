import { describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCanvasMcpServer } from '../mcp/server'
import { CanvasDocument } from '../mcp/canvasDoc'
import { CanvasStore } from '../store/canvasStore'
import { CanvasResourceStore } from '../store/canvasResources'
import { ProviderRegistry } from '../providers/registry'
import { resolveGenerationDefaults, type GenerationDefaultsView } from '../mcp/generationDefaults'

const imageDefaults: GenerationDefaultsView = {
  byType: { image: { actionId: 'test:image-a', values: { ratio: '1:1', count: 1, quality: 'high' } } },
  byAction: {},
}

describe('generation_create 默认参数', () => {
  it('默认值先铺底，AI 明确给的值覆盖默认值', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-generation-defaults-'))
    try {
      const doc = new CanvasDocument(new CanvasStore(dir), new CanvasResourceStore(dir))
      const registry = new ProviderRegistry()
      registry.add({
        id: 'test-provider',
        actions: [{ id: 'test:image', title: '图片动作', nodeTypes: ['image'] }],
        async submit() {
          return { done: true }
        },
      })
      const jobs: Array<Record<string, unknown>> = []
      const tasks = {
        async createJob(input: Record<string, unknown>) {
          jobs.push(input)
          return { id: 'job-1', status: 'running' }
        },
        getJob() {
          return undefined
        },
      }
      const server = createCanvasMcpServer(
        doc,
        registry,
        tasks as never,
        undefined,
        () => doc,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (actionId, kind) =>
          resolveGenerationDefaults(
            {
              byType: { image: { actionId: 'test:image', values: { ratio: '1:1', count: 1, quality: 'high' } } },
              byAction: {},
            },
            actionId,
            kind,
          ),
      )
      const reg = (server as unknown as {
        _registeredTools: Record<string, { handler: (a: unknown, e?: unknown) => Promise<{ content: Array<{ text: string }> }> }>
      })._registeredTools
      const res = await reg.generation_create!.handler(
        {
          canvasId: 'default',
          nodeId: 'node-1',
          actionId: 'test:image',
          prompt: '猫',
          values: { count: 4 },
        },
        { signal: new AbortController().signal },
      )
      expect(JSON.parse(res.content[0]!.text)).toMatchObject({ ok: true, jobId: 'job-1' })
      expect(jobs[0]?.values).toEqual({ ratio: '1:1', count: 4, quality: 'high' })
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('AI 换了一个动作时，不套另一个模型的类型默认参数', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-generation-defaults-'))
    try {
      const doc = new CanvasDocument(new CanvasStore(dir), new CanvasResourceStore(dir))
      const registry = new ProviderRegistry()
      registry.add({
        id: 'test-provider',
        actions: [
          { id: 'test:image-a', title: '动作 A', nodeTypes: ['image'] },
          { id: 'test:image-b', title: '动作 B', nodeTypes: ['image'] },
        ],
        async submit() {
          return { done: true }
        },
      })
      const jobs: Array<Record<string, unknown>> = []
      const tasks = {
        async createJob(input: Record<string, unknown>) {
          jobs.push(input)
          return { id: 'job-1', status: 'running' }
        },
        getJob() {
          return undefined
        },
      }
      const server = createCanvasMcpServer(
        doc,
        registry,
        tasks as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (actionId, kind) => resolveGenerationDefaults(imageDefaults, actionId, kind),
      )
      const reg = (server as unknown as {
        _registeredTools: Record<string, { handler: (a: unknown, e?: unknown) => Promise<{ content: Array<{ text: string }> }> }>
      })._registeredTools
      const res = await reg.generation_create!.handler(
        {
          nodeId: 'node-1',
          actionId: 'test:image-b',
          prompt: '猫',
        },
        { signal: new AbortController().signal },
      )
      expect(JSON.parse(res.content[0]!.text)).toMatchObject({ ok: true })
      expect(jobs[0]?.values).toBeUndefined()
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('AI 换了动作时，不把节点上旧模型的 barValues 串过去', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-generation-defaults-'))
    try {
      const doc = new CanvasDocument(new CanvasStore(dir), new CanvasResourceStore(dir))
      await doc.batchNodes({
        add: [
          {
            id: 'node-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: {
              barValues: {
                actionId: 'test:image-a',
                negativePrompt: '旧模型才有的参数',
                duration: 8,
              },
            },
          },
        ],
      })
      const before = await doc.read()
      expect(before.nodes.find((node) => node.id === 'node-1')?.data?.barValues).toEqual({
        actionId: 'test:image-a',
        negativePrompt: '旧模型才有的参数',
        duration: 8,
      })
      const registry = new ProviderRegistry()
      registry.add({
        id: 'test-provider',
        actions: [
          { id: 'test:image-a', title: '动作 A', nodeTypes: ['image'] },
          { id: 'test:image-b', title: '动作 B', nodeTypes: ['image'] },
        ],
        async submit() {
          return { done: true }
        },
      })
      const jobs: Array<Record<string, unknown>> = []
      const tasks = {
        async createJob(input: Record<string, unknown>) {
          jobs.push(input)
          return { id: 'job-1', status: 'running' }
        },
        getJob() {
          return undefined
        },
      }
      const server = createCanvasMcpServer(
        doc,
        registry,
        tasks as never,
        undefined,
        () => doc,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (actionId, kind) => resolveGenerationDefaults(imageDefaults, actionId, kind),
      )
      const reg = (server as unknown as {
        _registeredTools: Record<string, { handler: (a: unknown, e?: unknown) => Promise<{ content: Array<{ text: string }> }> }>
      })._registeredTools
      const res = await reg.generation_create!.handler(
        {
          canvasId: 'default',
          nodeId: 'node-1',
          actionId: 'test:image-b',
          prompt: '猫',
          values: { ratio: '1:1' },
        },
        { signal: new AbortController().signal },
      )
      expect(JSON.parse(res.content[0]!.text)).toMatchObject({ ok: true })
      expect(jobs[0]?.values).toEqual({ ratio: '1:1' })
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('省略 actionId 时按目标节点类型使用默认模型', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-generation-defaults-'))
    try {
      const doc = new CanvasDocument(new CanvasStore(dir), new CanvasResourceStore(dir))
      await doc.batchNodes({
        add: [{ id: 'node-1', type: 'image', position: { x: 0, y: 0 }, data: {} }],
      })
      const registry = new ProviderRegistry()
      registry.add({
        id: 'test-provider',
        actions: [{ id: 'test:image-a', title: '动作 A', nodeTypes: ['image'] }],
        async submit() {
          return { done: true }
        },
      })
      const jobs: Array<Record<string, unknown>> = []
      const tasks = {
        async createJob(input: Record<string, unknown>) {
          jobs.push(input)
          return { id: 'job-1', status: 'running' }
        },
        getJob() {
          return undefined
        },
      }
      const server = createCanvasMcpServer(
        doc,
        registry,
        tasks as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (actionId, kind) =>
          resolveGenerationDefaults(
            {
              byType: { image: { actionId: 'test:image-a', values: { ratio: '16:9' } } },
              byAction: {},
            },
            actionId,
            kind,
          ),
      )
      const reg = (server as unknown as {
        _registeredTools: Record<string, { handler: (a: unknown, e?: unknown) => Promise<{ content: Array<{ text: string }> }> }>
      })._registeredTools
      const res = await reg.generation_create!.handler(
        {
          nodeId: 'node-1',
          prompt: '猫',
        },
        { signal: new AbortController().signal },
      )
      const body = JSON.parse(res.content[0]!.text) as { ok: boolean; error?: string }
      expect(body, body.error).toMatchObject({ ok: true, jobId: 'job-1' })
      expect(jobs[0]).toMatchObject({ actionId: 'test:image-a', values: { ratio: '16:9' } })
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
