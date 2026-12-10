import { describe, expect, it } from 'vitest'
import {
  buildComponentSpec,
  localizeComponentSpec,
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

/**
 * 「AI 翻译文案」（用户口径 2026-12-10）。
 *
 * 不勾「HTML 整页」时界面直接用 MCP 的 inputSchema，标题 / 说明 / 选项是给 AI 看的英文。
 * 开了之后模型只被允许改**给人看的文字**；结构（key / 类型 / 选项的 value）一律以 schema 为准 ——
 * 那些是工具契约，改了值就回写不回去。
 */
describe('AI 翻译文案', () => {
  const base = buildComponentSpec('mcp__x__demo', TOOL_SCHEMA)

  it('只翻译 label / description / 选项名，key 与 value 原样', () => {
    const spec = localizeComponentSpec(base, {
      title: '示例工具',
      description: '用来演示',
      fields: [
        { key: 'ratio', label: '画面比例', description: '生成图片的宽高比', options: [{ value: '1:1', label: '正方形' }, { value: '16:9', label: '宽屏' }] },
        { key: 'count', label: '生成张数' },
      ],
    })
    expect(spec).not.toBeNull()
    // 契约部分一个都不能变
    expect(spec!.fields?.map((f) => f.key)).toEqual(['ratio', 'count'])
    expect(spec!.fields?.[0]?.options?.map((o) => o.value)).toEqual(['1:1', '16:9'])
    expect(spec!.fields?.[0]?.type).toBe('select')
    expect(spec!.fields?.[1]?.type).toBe('number')
    expect(spec!.schemaHash).toBe(base.schemaHash)
    // 给人看的文字换成中文
    expect(spec!.fields?.[0]?.label).toBe('画面比例')
    expect(spec!.fields?.[0]?.description).toBe('生成图片的宽高比')
    expect(spec!.fields?.[0]?.options?.map((o) => o.label)).toEqual(['正方形', '宽屏'])
    expect(spec!.fields?.[1]?.label).toBe('生成张数')
    expect(spec!.description).toBe('用来演示')
  })

  it('模型漏掉的字段保持英文原样，不丢字段', () => {
    const spec = localizeComponentSpec(base, {
      fields: [{ key: 'ratio', label: '画面比例' }],
    })
    expect(spec!.fields).toHaveLength(2)
    expect(spec!.fields?.[0]?.label).toBe('画面比例')
    // count 没提到 → 原样保留
    expect(spec!.fields?.[1]?.key).toBe('count')
    expect(spec!.fields?.[1]?.label).toBe(base.fields?.[1]?.label)
  })

  it('模型自己加的字段不采纳（不凭空多出参数）', () => {
    const spec = localizeComponentSpec(base, {
      fields: [
        { key: 'ratio', label: '画面比例' },
        { key: 'hallucinated', label: '模型编的' },
      ],
    })
    expect(spec!.fields?.map((f) => f.key)).toEqual(['ratio', 'count'])
  })

  it('调用方自己给的标题优先，模型的中文标题只在没标题时补上', () => {
    const withTitle = buildComponentSpec('mcp__x__demo', TOOL_SCHEMA, '我起的名字')
    expect(localizeComponentSpec(withTitle, { title: '模型起的', fields: [{ key: 'ratio', label: '比例' }] })?.title)
      .toBe('我起的名字')
    expect(localizeComponentSpec(base, { title: '模型起的', fields: [{ key: 'ratio', label: '比例' }] })?.title)
      .toBe('模型起的')
  })

  it('空串不覆盖原文（不会退回空标题）', () => {
    const spec = localizeComponentSpec(base, {
      fields: [{ key: 'ratio', label: '   ', description: '' }],
    })
    // 一个字都没对上 → 明确失败，而不是悄悄给一份英文界面
    expect(spec).toBeNull()

    const partial = localizeComponentSpec(base, {
      fields: [{ key: 'ratio', label: '画面比例', description: '  ' }],
    })
    expect(partial!.fields?.[0]?.label).toBe('画面比例')
    expect(partial!.fields?.[0]?.description).toBe(base.fields?.[0]?.description)
  })

  it('模型返回的不是对象 / 没有字段 → null', () => {
    expect(localizeComponentSpec(base, null)).toBeNull()
    expect(localizeComponentSpec(base, '文本')).toBeNull()
    expect(localizeComponentSpec(base, { fields: [] })).toBeNull()
    expect(localizeComponentSpec(base, { fields: [{ key: 'nope', label: '对不上' }] })).toBeNull()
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
