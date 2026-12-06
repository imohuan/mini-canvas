import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CanvasStore } from '../store/canvasStore'
import { CanvasResourceStore } from '../store/canvasResources'
import { CanvasDocument } from '../mcp/canvasDoc'
import { ProviderRegistry } from '../providers/registry'
import { HistoryStore } from '../tasks/history'
import { TaskManager } from '../tasks/taskManager'
import type { ActionDef, JobInput, Provider, ProviderRunContext } from '../providers/types'
import type { ProviderMediaApi } from '../tasks/mediaApi'

let root: string
let tasksRef: TaskManager | undefined

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-media-input-'))
})

afterEach(async () => {
  await tasksRef?.dispose()
  tasksRef = undefined
  await fs.rm(root, { recursive: true, force: true })
})

const ACTION: ActionDef = { id: 'p:gen', title: '测试生成', nodeTypes: ['image'], tool: 't/x' }
const RESOURCE_URL = '/api/canvases/default/resources/aaaaaaaaaaaaaaaa.png'

async function waitFor(cond: () => boolean, ms = 2000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (cond()) return true
    await new Promise((r) => setTimeout(r, 5))
  }
  return cond()
}

async function setup(provider: Provider, media?: ProviderMediaApi) {
  const doc = new CanvasDocument(new CanvasStore(root), new CanvasResourceStore(root))
  const registry = new ProviderRegistry()
  registry.add({ ...provider, actions: [ACTION] })
  let resolveCalls = 0
  const tasks = new TaskManager({
    doc,
    registry,
    history: new HistoryStore(root),
    resolveResourceUrl: async () => {
      resolveCalls++
      return 'data:image/png;base64,AAA'
    },
    ...(media ? { mediaFor: () => media } : {}),
    now: () => 1_000_000,
    sleep: async () => undefined,
  })
  registry.getAction(ACTION.id)!.pollIntervalMs = 0
  tasksRef = tasks
  await doc.batchNodes({ add: [{ type: 'image', id: 'n1' }] })
  return { tasks, calls: () => resolveCalls }
}

describe('Provider mediaInput', () => {
  it('没声明 mediaInput 时仍收到 data URL', async () => {
    let seen: JobInput | undefined
    const provider: Provider = {
      id: 'legacy',
      actions: [ACTION],
      async submit(_action, input) {
        seen = input
        return { done: true }
      },
    }
    const { tasks } = await setup(provider)
    const job = await tasks.createJob({
      canvasId: 'default',
      nodeId: 'n1',
      actionId: ACTION.id,
      resources: [{ kind: 'image', url: RESOURCE_URL }],
    })
    expect('error' in job).toBe(false)
    await waitFor(() => seen !== undefined)
    expect(seen?.resources?.[0]?.url).toBe('data:image/png;base64,AAA')
  })

  it('mediaInput=url 时给原图 url 和 previewUrl，不提前转 Base64', async () => {
    let seen: JobInput | undefined
    let seenDataUrl = ''
    const provider: Provider = {
      id: 'modern',
      mediaInput: 'url',
      previewMaxSide: 1024,
      actions: [ACTION],
      async submit(_action, input, _signal, ctx: ProviderRunContext | undefined) {
        seen = input
        seenDataUrl = await ctx!.media.toDataUrl(input.resources![0]!.url!, { maxSide: 512, quality: 80 })
        return { done: true }
      },
    }
    const media: ProviderMediaApi = {
      toDataUrl: async () => 'data:image/webp;base64,SMALL',
      toLocalPath: async () => undefined,
      toUrl: () => undefined,
      info: async () => undefined,
    }
    const { tasks, calls } = await setup(provider, media)
    const job = await tasks.createJob({
      canvasId: 'default',
      nodeId: 'n1',
      actionId: ACTION.id,
      resources: [{ kind: 'image', url: RESOURCE_URL }],
    })
    expect('error' in job).toBe(false)
    await waitFor(() => seen !== undefined)
    expect(seen?.resources?.[0]?.url).toBe(RESOURCE_URL)
    expect(seen?.resources?.[0]?.previewUrl).toBe(
      RESOURCE_URL + '?variant=display&max=1024&q=82&format=webp',
    )
    expect(seenDataUrl).toBe('data:image/webp;base64,SMALL')
    expect(calls()).toBe(0)
  })

  it('mediaInput=both 时额外带 dataUrl 过渡字段', async () => {
    let seen: JobInput | undefined
    const provider: Provider = {
      id: 'both',
      mediaInput: 'both',
      actions: [ACTION],
      async submit(_action, input) {
        seen = input
        return { done: true }
      },
    }
    const { tasks } = await setup(provider)
    await tasks.createJob({
      canvasId: 'default',
      nodeId: 'n1',
      actionId: ACTION.id,
      resources: [{ kind: 'image', url: RESOURCE_URL }],
    })
    await waitFor(() => seen !== undefined)
    expect(seen?.resources?.[0]?.url).toBe(RESOURCE_URL)
    expect(seen?.resources?.[0]?.previewUrl).toContain('variant=display')
    expect(seen?.resources?.[0]?.dataUrl).toBe('data:image/png;base64,AAA')
  })
})
