/**
 * Agent 的 provider 只读发现（用户 2026-12-03）。
 *
 * 锁三件事：
 * 1. `generation_actions` 不带停用平台 / 关掉模型的动作（否则 AI 挑一个用户关掉的模型下单必然失败）；
 * 2. `generation_providers` 只看「填没填」，**不泄露密钥**；
 * 3. `generation_quote` 与底栏同一套算法（价格、档位摘要一致）。
 */
import { describe, it, expect } from 'vitest'
import { createCanvasMcpServer, type ProviderReadonlyView } from '../mcp/server'
import { ProviderRegistry } from '../providers/registry'
import type { Provider } from '../providers/types'

const PROVIDERS: ProviderReadonlyView[] = [
  {
    id: 'p1',
    title: '平台一',
    origin: 'builtin',
    enabled: true,
    deletable: false,
    configFields: [
      { key: 'baseUrl', label: '地址', type: 'string', required: true, hasValue: true },
      { key: 'apiKey', label: '密钥', type: 'secret', required: true, hasValue: false },
    ],
    accounts: [{ id: 'main', name: '默认', default: true, filledFields: ['baseUrl'] }],
    models: [
      { id: 'p1:a', title: '模型 A', nodeTypes: ['image'], enabled: true },
      { id: 'p1:off', title: '模型 B', nodeTypes: ['image'], enabled: false },
    ],
  },
  {
    id: 'p2',
    title: '平台二',
    origin: 'plugin',
    owner: { kind: 'plugin', id: 'plugin-x', title: '插件 X' },
    enabled: false,
    deletable: false,
    configFields: [],
    accounts: [],
    models: [{ id: 'p2:a', title: '模型 C', nodeTypes: ['video'], enabled: true }],
  },
]

function registryWith(
  providers: Array<{
    id: string
    title?: string
    actions: Array<{
      id: string
      title: string
      nodeTypes?: string[]
      description?: string
      fields?: Array<{ key: string; type: string; description?: string }>
    }>
  }>,
): ProviderRegistry {
  const r = new ProviderRegistry()
  for (const p of providers) r.add({ ...p, async submit() { return { done: true } } } as Provider)
  return r
}

/** 直接调 SDK 注册的工具（不经 HTTP，省掉 transport） */
async function callTool(server: ReturnType<typeof createCanvasMcpServer>, name: string, args: Record<string, unknown>) {
  const reg = (server as unknown as {
    _registeredTools: Record<string, { handler: (a: unknown, e?: unknown) => Promise<{ content: Array<{ text: string }> }> }>
  })._registeredTools
  const t = reg[name]
  if (!t) throw new Error('没有注册工具 ' + name)
  const res = await t.handler(args, { signal: new AbortController().signal })
  return JSON.parse(res.content[0]!.text)
}

describe('generation_actions（只读，带平台信息与开关过滤）', () => {
  const registry = registryWith([
    { id: 'p1', title: '平台一', actions: [{ id: 'p1:a', title: '模型 A', nodeTypes: ['image'] }, { id: 'p1:off', title: '模型 B' }] },
    { id: 'p2', actions: [{ id: 'p2:a', title: '模型 C', nodeTypes: ['video'] }] },
  ])
  const server = createCanvasMcpServer({} as never, registry, undefined, undefined, undefined, undefined, undefined, undefined, () => PROVIDERS)

  it('关掉的模型与停用的平台都不出现', async () => {
    const r = await callTool(server, 'generation_actions', {})
    expect(r.ok).toBe(true)
    expect(r.actions.map((a: { id: string }) => a.id)).toEqual(['p1:a'])
  })

  it('每条动作带所属平台与来源', async () => {
    const r = await callTool(server, 'generation_actions', {})
    expect(r.actions[0]).toMatchObject({ providerId: 'p1', providerTitle: '平台一', providerOrigin: 'builtin' })
  })

  it('参数说明里的 [skill:key] 会变成结构化引用并从显示文案里去掉', async () => {
    const withFields = registryWith([
      {
        id: 'p3',
        actions: [
          {
            id: 'p3:a',
            title: '模型 D',
            fields: [{ key: 'image', type: 'image', description: '参考图说明 [skill:field-skill]' }],
          },
        ],
      },
    ])
    const s = createCanvasMcpServer(
      {} as never,
      withFields,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => [],
    )
    const r = await callTool(s, 'generation_actions', {})
    expect(r.actions[0].fields[0].description).toBe('参考图说明')
    expect(r.actions[0].skillRefs).toEqual([{ key: 'field-skill' }])
  })
})

describe('generation_providers（只看填没填）', () => {
  const registry = registryWith([{ id: 'p1', actions: [{ id: 'p1:a', title: '模型 A' }] }])
  const server = createCanvasMcpServer({} as never, registry, undefined, undefined, undefined, undefined, undefined, undefined, () => PROVIDERS)

  it('返回来源、账号、配置是否填好、模型开关', async () => {
    const r = await callTool(server, 'generation_providers', {})
    expect(r.ok).toBe(true)
    const p1 = r.providers.find((x: { id: string }) => x.id === 'p1')
    expect(p1).toMatchObject({ origin: 'builtin', deletable: false })
    expect(p1.configFields.find((f: { key: string }) => f.key === 'apiKey')).toMatchObject({ hasValue: false })
    expect(p1.accounts[0].filledFields).toEqual(['baseUrl'])
    expect(p1.models.map((m: { enabled: boolean }) => m.enabled)).toEqual([true, false])
    // 插件来源带归属插件
    expect(r.providers.find((x: { id: string }) => x.id === 'p2').owner).toMatchObject({ id: 'plugin-x' })
  })

  it('可以只看一个平台', async () => {
    const r = await callTool(server, 'generation_providers', { providerId: 'p2' })
    expect(r.providers.map((x: { id: string }) => x.id)).toEqual(['p2'])
  })

  it('**不出现任何密钥字段值**（只给 hasValue）', async () => {
    const r = await callTool(server, 'generation_providers', {})
    const text = JSON.stringify(r)
    expect(text).not.toContain('sk-')
    expect(r.providers[0].configFields.map((f: Record<string, unknown>) => Object.keys(f).sort()))
      .toEqual([
        ['description', 'hasValue', 'key', 'label', 'required', 'type'].filter((k) => k !== 'description').sort(),
        ['hasValue', 'key', 'label', 'required', 'type'].sort(),
      ])
  })
})

describe('generation_quote（与底栏同一套算法）', () => {
  const registry = registryWith([
    {
      id: 'p1',
      actions: [
        {
          id: 'p1:a',
          title: '模型 A',
          nodeTypes: ['image'],
          fields: [
            { key: 'size', label: '尺寸', type: 'select', default: '1k', options: [{ label: '2K', value: '2k' }] },
          ],
        } as never,
      ],
    },
  ])
  const action = registry.getAction('p1:a')!
  Object.assign(action, {
    selectLabel: (i: { labels: Record<string, string> }) => '尺寸 ' + (i.labels.size ?? '1k'),
    sendLabel: () => '¥0.65',
  })
  const server = createCanvasMcpServer({} as never, registry, undefined, undefined, undefined, undefined, undefined, undefined, () => PROVIDERS)

  it('返回档位摘要与价格', async () => {
    const r = await callTool(server, 'generation_quote', { actionId: 'p1:a', values: { size: '2k' } })
    expect(r).toMatchObject({ ok: true, selectLabel: '尺寸 2K', sendLabel: '¥0.65' })
  })

  it('没声明价格时明确说明（不是报错）', async () => {
    Object.assign(action, { sendLabel: undefined })
    const r = await callTool(server, 'generation_quote', { actionId: 'p1:a', values: {} })
    expect(r.sendLabel).toBeNull()
    expect(r.note).toContain('没有声明价格')
    Object.assign(action, { sendLabel: () => '¥0.65' })
  })

  it('不存在的动作给明确错误', async () => {
    const r = await callTool(server, 'generation_quote', { actionId: 'nope' })
    expect(r.ok).toBe(false)
  })
})
