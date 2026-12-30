import { describe, expect, it } from 'vitest'
import { RegistryImpl } from '@plume-canvas/kernel'
import { BAR_FIELD, publishToolActions } from '../toolActions'

interface FakeTool {
  name: string
  title: string
  produces: 'text' | 'image'
}

/** 一个按 produces 过滤的假 tools 服务 */
function fakeTools(defs: FakeTool[]) {
  return {
    list(f?: { produces?: string }) {
      return defs.filter((t) => !f?.produces || t.produces === f.produces)
    },
    async invoke() {
      return { ok: true }
    },
  }
}

function fakeScope(view: unknown, tools: ReturnType<typeof fakeTools>) {
  return {
    get: (name: string) => (name === 'tools' ? tools : undefined),
    registryOf: (kind: string) => {
      if (kind !== BAR_FIELD) throw new Error('unexpected field ' + kind)
      return view
    },
    on: () => () => {},
  }
}

function actionIds(field: RegistryImpl<unknown>): string[] {
  return field
    .keys()
    .filter((k) => k.startsWith('actions/'))
    .map((k) => (field.list(k)[0]?.value as { id?: string } | undefined)?.id ?? k)
    .sort()
}

describe('publishToolActions 只清理自己加的条目', () => {
  it('同一插件两个发布器互不误删', () => {
    const field = new RegistryImpl<unknown>()
    const tools = fakeTools([
      { name: 'text-tool', title: '文本工具', produces: 'text' },
      { name: 'image-tool', title: '图片工具', produces: 'image' },
    ])
    // 两个发布器落在同一来源（同一个 bound 视图）
    const sharedView = field.bind('plugin-a')
    const syncA = publishToolActions(fakeScope(sharedView, tools) as never, {
      types: ['text'],
      produces: 'text',
      kindOf: () => 'text',
    })
    const syncB = publishToolActions(fakeScope(sharedView, tools) as never, {
      types: ['image'],
      produces: 'image',
      kindOf: () => 'image',
    })
    expect(actionIds(field)).toEqual(['tool:image-tool', 'tool:text-tool'])
    // 任何一边重新同步，都不能摘掉另一边的条目
    syncA()
    expect(actionIds(field)).toEqual(['tool:image-tool', 'tool:text-tool'])
    syncB()
    expect(actionIds(field)).toEqual(['tool:image-tool', 'tool:text-tool'])
  })

  it('别的插件放的 tool:* 动作不会被本发布器摘掉', () => {
    const field = new RegistryImpl<unknown>()
    const toolsA = fakeTools([{ name: 'a-tool', title: 'A', produces: 'text' }])
    const toolsB = fakeTools([{ name: 'b-tool', title: 'B', produces: 'image' }])
    const syncA = publishToolActions(fakeScope(field.bind('plugin-a'), toolsA) as never, {
      types: ['text'],
      produces: 'text',
      kindOf: () => 'text',
    })
    publishToolActions(fakeScope(field.bind('plugin-b'), toolsB) as never, {
      types: ['image'],
      produces: 'image',
      kindOf: () => 'image',
    })
    expect(actionIds(field)).toEqual(['tool:a-tool', 'tool:b-tool'])
    // 模拟 plugin-installed 事件再次触发 A 的同步：B 的动作必须还在
    syncA()
    expect(actionIds(field)).toEqual(['tool:a-tool', 'tool:b-tool'])
  })
})
