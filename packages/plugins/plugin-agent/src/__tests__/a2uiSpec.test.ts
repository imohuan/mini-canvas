import { describe, expect, it } from 'vitest'
import {
  buildComponentSpec,
  normalizeA2UIToolSpec,
  schemaHash,
  specMatchesSchema,
  type A2UIToolSpec,
} from '../model/a2ui.js'
import { A2UIStore } from '../server/agent/a2uiStore.js'
import type { AgentKvPort } from '../server/ports.js'

function fakeKv(): AgentKvPort {
  const data = new Map<string, unknown>()
  const key = (type: string, k: string) => type + '/' + k
  return {
    async get<T>(type: string, k: string): Promise<T | undefined> {
      return data.get(key(type, k)) as T | undefined
    },
    async set<T>(type: string, k: string, value: T): Promise<void> {
      data.set(key(type, k), value)
    },
  }
}

const TOOL_SCHEMA = {
  type: 'object',
  properties: {
    ratio: { type: 'string', enum: ['1:1', '16:9'], default: '1:1' },
    count: { type: 'integer', minimum: 1, maximum: 4 },
  },
}

describe('A2UI 规格', () => {
  it('schemaHash 不受对象键顺序影响', () => {
    const a = schemaHash({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'number' } } })
    const b = schemaHash({ properties: { b: { type: 'number' }, a: { type: 'string' } }, type: 'object' })
    expect(a).toBe(b)
  })

  it('从 inputSchema 生成可保存的 component 规格', () => {
    const spec = buildComponentSpec('mcp__x__demo', TOOL_SCHEMA, '示例工具')
    expect(spec.toolName).toBe('mcp__x__demo')
    expect(spec.kind).toBe('component')
    expect(spec.title).toBe('示例工具')
    expect(spec.schemaHash).toBe(schemaHash(TOOL_SCHEMA))
    expect(spec.fields?.map((f) => f.key)).toEqual(['ratio', 'count'])
  })

  it('schema 变化后提示重新生成', () => {
    const spec = buildComponentSpec('mcp__x__demo', TOOL_SCHEMA)
    expect(specMatchesSchema(spec, TOOL_SCHEMA)).toBe(true)
    expect(specMatchesSchema(spec, { ...TOOL_SCHEMA, required: ['ratio'] })).toBe(false)
  })

  it('运行时版本变了也要重新生成', () => {
    const spec = buildComponentSpec('mcp__x__demo', TOOL_SCHEMA)
    expect(specMatchesSchema({ ...spec, runtimeVersion: '0' }, TOOL_SCHEMA)).toBe(false)
    expect(specMatchesSchema({ ...spec, runtimeVersion: undefined }, TOOL_SCHEMA)).toBe(false)
  })

  it('归一化丢掉非法规格', () => {
    expect(normalizeA2UIToolSpec(null)).toBeNull()
    expect(normalizeA2UIToolSpec({ toolName: '', kind: 'component' })).toBeNull()
    expect(normalizeA2UIToolSpec({ toolName: 'x', kind: 'weird' })).toBeNull()
  })

  it('保留生成用的模型，刷新设置后还能恢复', () => {
    const spec = normalizeA2UIToolSpec({
      ...buildComponentSpec('mcp__x__demo', TOOL_SCHEMA),
      generator: { provider: 'openai', modelId: 'gpt' },
    })
    expect(spec?.generator).toEqual({ provider: 'openai', modelId: 'gpt' })
  })
})

describe('A2UIStore', () => {
  it('按 Agent 配置分开保存、列出和删除', async () => {
    const kv = fakeKv()
    let agentId = 'a'
    const store = new A2UIStore(kv, () => agentId)
    const spec = buildComponentSpec('mcp__x__demo', TOOL_SCHEMA)
    await store.save(spec)

    expect((await store.list()).map((s) => s.toolName)).toEqual(['mcp__x__demo'])
    expect((await store.find('mcp__x__demo'))?.kind).toBe('component')

    agentId = 'b'
    expect(await store.list()).toEqual([])
    expect(await store.find('mcp__x__demo')).toBeUndefined()

    agentId = 'a'
    await store.remove('mcp__x__demo')
    expect(await store.list()).toEqual([])
  })

  it('保存时归一化，并覆盖同工具旧规格', async () => {
    const kv = fakeKv()
    const store = new A2UIStore(kv, () => 'a')
    const first = buildComponentSpec('mcp__x__demo', TOOL_SCHEMA, '旧标题')
    const second = { ...first, title: '新标题' }
    await store.save(first)
    await store.save(second)
    const list = await store.list()
    expect(list).toHaveLength(1)
    expect(list[0]!.title).toBe('新标题')
  })
})
