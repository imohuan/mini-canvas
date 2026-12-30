import { describe, it, expect } from 'vitest'
import { Context } from '@plume-canvas/canvas-data'
import { NodeStore } from '@plume-canvas/canvas-data'
import { createDocService } from '../../docService'
import { NodeRegistry } from '../registry/nodeRegistry'
import { resolveSegment } from '../registry/nodeRenderer'
import { ThemeRegistry } from '../registry/themeRegistry'
import { CommandRegistry } from '@plume-canvas/kernel'
import { NodeFactory } from '../nodeFactory'
import { buildCapabilities } from '../capabilities'
import type { PluginModule, PluginScope } from '@plume-canvas/kernel'

/** 测试组件 stub（opaque 句柄） */
const TextContent = { name: 'TextContent' }
const AltContent = { name: 'AltContent' }
const MyEdge = { name: 'MyEdge' }
const BadgeA = { name: 'BadgeA' }
const BadgeB = { name: 'BadgeB' }
const DockBar = { name: 'DockBar' }

/** 造一个带全套服务的最小 ctx，start 触发各插件 setup(ctx) */
async function boot(plugins: PluginModule[]): Promise<{
  ctx: Context
  nodeStore: NodeStore
  nodeRegistry: NodeRegistry
  theme: ThemeRegistry
  command: CommandRegistry
  factory: NodeFactory
}> {
  const ctx = new Context()
  const nodeStore = new NodeStore()
  const nodeRegistry = new NodeRegistry()
  const theme = new ThemeRegistry()
  const command = new CommandRegistry()
  const factory = new NodeFactory()
  // 5c：节点类型表随 doc 提供（ctx.nodes.register 的下游 registerNodeType 经 ctx.get('doc') 落表）
  for (const [name, impl] of [
    ['doc', createDocService({ nodeStore })],
    ['nodeRegistry', nodeRegistry],
    ['themeRegistry', theme],
    ['command', command],
    ['nodeFactory', factory],
  ] as const) {
    ctx.inject(name, impl)
  }
  for (const p of plugins) ctx.plugin(p)
  await ctx.start()
  return { ctx, nodeStore, nodeRegistry, theme, command, factory }
}

const mk = (name: string, apply: (c: PluginScope) => void): PluginModule => ({ name, apply })

describe('ctx.agent.skillBootstrap（插件注册启动任务）', () => {
  it('登记时补 owner，插件卸载时只删自己那条', async () => {
    const ctx = new Context()
    const seen: string[] = []
    ctx.inject('agentSkillBootstrap', {
      async list() {
        return []
      },
      async upsert(task: { owner: string; id: string }) {
        seen.push('upsert:' + task.owner + '/' + task.id)
        return [task]
      },
      async remove(owner: string, id?: string) {
        seen.push('remove:' + owner + '/' + (id ?? '*'))
        return []
      },
    })
    ctx.plugin(
      mk('demo', (c) => {
        c.agent.skillBootstrap({ id: 'seed', ref: { key: 'seedance-2.0' } })
      }),
    )
    await ctx.start()
    await new Promise((r) => setTimeout(r, 0))
    expect(seen).toContain('upsert:demo/seed')
    await ctx.stopAsync()
    await new Promise((r) => setTimeout(r, 0))
    expect(seen).toContain('remove:demo/seed')
  })
})

describe('插件 ctx 能力段收口（ctx.nodes/theme/commands/slots）', () => {
  it('ctx.nodes.register 一次注册节点(数据+展示)，setup 期间可用', async () => {
    const { nodeStore, nodeRegistry } = await boot([
      mk('text-plugin', (c) => {
        c.nodes.register({ type: 'text', label: '文本', size: { w: 300, h: 200 }, in: TextContent })
      }),
    ])
    expect(nodeStore.types.get('text')?.label).toBe('文本')
    expect(resolveSegment(nodeRegistry, 'text', 'in')).toBe(TextContent)
  })

  /**
   * 类型级能力必须**逐字段**从 ctx.nodes.register 透传到 nodeStore。
   *
   * 这条测试的由来是一个真实 bug：给图片节点加 frameless（不要卡片边框）时，
   * registerNodeType 那条路加了、capabilities 这条路的透传清单漏了 ——
   * 插件实际走的是后者，于是单测全绿、浏览器里边框照旧。
   * 透传清单是手写枚举，漏字段不会自己报错，只能靠测试钉住。
   */
  it('ctx.nodes.register 把类型级能力（resizable / frameless / transparent / loadingDefaultSize）逐字段透传进 nodeStore', async () => {
    const { nodeStore } = await boot([
      mk('cap-plugin', (c) => {
        c.nodes.register({ type: 'cap', label: '能力', size: { w: 10, h: 10 }, resizable: true, frameless: true, transparent: true, loadingDefaultSize: true })
      }),
    ])
    const def = nodeStore.types.get('cap')
    expect(def?.resizable).toBe(true)
    expect(def?.frameless).toBe(true)
    expect(def?.transparent).toBe(true)
    expect(def?.loadingDefaultSize).toBe(true)
  })

  /** resizeRatio（等比例拖拽的内容比例函数）与 titleExtra 同一条链：函数句柄必须原样活到类型表。 */
  it('ctx.nodes.register 把 resizeRatio（等比例内容比例函数）透传进 nodeStore', async () => {
    const ratio = (d: Record<string, unknown>): number => Number(d.imageWidth) / Number(d.imageHeight)
    const { nodeStore } = await boot([
      mk('ratio-plugin', (c) => {
        c.nodes.register({ type: 'ratio', label: '比例', size: { w: 10, h: 10 }, resizable: 'aspect', resizeRatio: ratio })
      }),
    ])
    const def = nodeStore.types.get('ratio')
    expect(def?.resizable).toBe('aspect')
    expect(def?.resizeRatio).toBe(ratio)
  })

  /**
   * titleExtra 也走这条手写枚举路 —— 历史上 frameless 正是漏在这条路上（单测全绿、浏览器无变化），
   * 所以新字段必须补一条同形态的断言。
   */
  it('ctx.nodes.register 把 titleExtra（标题右侧附加文本）透传进 nodeStore', async () => {
    const compute = (d: Record<string, unknown>): string => `${d.imageWidth}×${d.imageHeight}`
    const { nodeStore } = await boot([
      mk('extra-plugin', (c) => {
        c.nodes.register({ type: 'extra', label: '附加', size: { w: 10, h: 10 }, titleExtra: compute })
      }),
    ])
    expect(nodeStore.types.get('extra')?.titleExtra).toBe(compute)
  })

  it('ctx.theme.register 叠主题槽 occupant；order 更小的顶替', async () => {
    const { theme } = await boot([
      mk('theme-a', (c) => c.theme.register('edge', MyEdge)),
      mk('theme-b', (c) => c.theme.register('edge', MyEdge, { id: 'neon', order: -1 })),
    ])
    expect(theme.winner('edge')).toBe(MyEdge) // theme-b 更高优先级(order -1)顶替
    expect(theme.occupants('edge').length).toBe(2) // 两者都在(可回退)
  })

  it('ctx.commands.register 注册命令可 execute', async () => {
    const { command } = await boot([
      mk('cmd-plugin', (c) =>
        c.commands.register({ id: 'play', run: () => 'played' }),
      ),
    ])
    expect(command.execute('play')).toBe('played')
    expect(command.has('play')).toBe(true)
  })

  it('ctx.slots.register 叠进内置槽，可经 ctx.get("slots") 读到', async () => {
    const { ctx } = await boot([
      mk('ui-plugin', (c) => c.slots.register('canvas.dock', { id: 'bar', order: 1, component: DockBar })),
    ])
    const slots = ctx.get<{
      list(s: string): Array<{ id: string; order: number; value: unknown }>
    }>('slots')
    const occ = slots.list('canvas.dock')
    expect(occ).toHaveLength(1)
    expect(occ[0].value).toBe(DockBar)
  })

  it('插件卸载(stop)自动回收 ctx 各能力段的注册', async () => {
    const { ctx, theme, nodeStore, nodeRegistry, command } = await boot([
      mk('all', (c) => {
        c.nodes.register({ type: 'img', label: '图', size: { w: 100, h: 100 }, in: AltContent })
        c.theme.register('background', MyEdge)
        c.commands.register({ id: 'x', run: () => 1 })
        c.slots.register('canvas.dock', { id: 'bar', component: DockBar })
      }),
    ])
    expect(nodeStore.types.has('img')).toBe(true)
    expect(theme.winner('background')).toBe(MyEdge)
    expect(command.has('x')).toBe(true)
    expect(ctx.get<{ list(s: string): unknown[] }>('slots').list('canvas.dock')).toHaveLength(1)

    ctx.stop()
    // 卸载 → 全部自动回收
    expect(nodeStore.types.has('img')).toBe(false)
    expect(nodeRegistry.get('img')).toBeUndefined()
    expect(theme.winner('background')).toBeUndefined()
    expect(command.has('x')).toBe(false)
    expect(ctx.get<{ list(s: string): unknown[] }>('slots').list('canvas.dock')).toHaveLength(0)
  })

  it('同槽两插件按 order 顺序共存，卸一个只抽走它那份', async () => {
    const { ctx, theme } = await boot([
      mk('p1', (c) => c.theme.register('canvas.overlay', BadgeA, { id: 'a', order: 0 })),
      mk('p2', (c) => c.theme.register('canvas.overlay', BadgeB, { id: 'b', order: 1 })),
    ])
    expect(theme.occupants('canvas.overlay').map((o) => o.value)).toEqual([BadgeA, BadgeB])
    // 卸载 p1 → 只抽走 a，b 保留
    ctx.uninstallPlugin('p1')
    expect(theme.occupants('canvas.overlay').map((o) => o.value)).toEqual([BadgeB])
    expect(theme.occupantIds('canvas.overlay')).toEqual(['b'])
  })
})

describe('ctx.settings 配置单一数据源（插件导出 Config schema，apply 收校验后 config，按作用域订阅）', () => {
  it('两插件各装配 config，改 A 只触发 A 的 onChange，不误触 B；apply 收默认补齐后的完整 config', async () => {
    const seen: Record<string, string[]> = { a: [], b: [] }
    let aConfig: unknown
    let bConfig: unknown
    const { ctx } = await boot([
      // 模块级 Config schema + apply(ctx, config)：声明入口从 ctx.settings.define 换成 Config 导出
      {
        name: 'theme-a',
        Config: {
          edgeColor: { type: 'color', default: '#fff', label: '连线色' },
          width: { type: 'number', default: 1, min: 0, max: 5, label: '线宽' },
        },
        apply(c, config) {
          aConfig = config
          c.settings.onChange('theme-a', (k) => seen.a.push(k))
        },
      },
      {
        name: 'theme-b',
        Config: { dot: { type: 'boolean', default: true, label: '圆点' } },
        apply(c) {
          bConfig = c.settings
          c.settings.onChange('theme-b', (k) => seen.b.push(k))
        },
      },
    ])
    // apply 收到默认补齐的 config
    expect(aConfig).toEqual({ edgeColor: '#fff', width: 1 })
    // 改 theme-a 的 edgeColor → 只 theme-a 收到；theme-b 不触发
    ctx.settings.set('edgeColor', '#0af')
    expect(seen.a).toEqual(['edgeColor'])
    expect(seen.b).toEqual([])
    // 改 theme-b 的 dot → 只 theme-b 收到
    ctx.settings.set('dot', false)
    expect(seen.b).toEqual(['dot'])
    expect(seen.a).toEqual(['edgeColor'])
    // 越界夹取 + 单数据源(host 与插件读同一份)
    ctx.settings.set('width', 99)
    expect(ctx.settings.get('width')).toBe(5)
  })

  it('config 单一数据源：plugin 与 ctx(host) 共享同一份值', async () => {
    let received: unknown
    const { ctx } = await boot([
      {
        name: 'theme-a',
        Config: { c: { type: 'color', default: '#111' } },
        apply(c, config) {
          received = config
        },
      },
    ])
    // 未给装配 config → apply 收默认补齐的 config
    expect(received).toEqual({ c: '#111' })
    // host 经 ctx.get('settings') 与 ctx.settings 读到同一份
    const raw = ctx.get<{ get(k: string): unknown }>('settings')
    expect(raw.get('c')).toBe('#111')
    ctx.settings.set('c', '#333')
    expect(raw.get('c')).toBe('#333')
  })

  it('ctx.settings.orderGroups 转发到 SettingsStore，分组顺序生效', async () => {
    const { ctx } = await boot([
      mk('set-a', (c) => {
        c.settings.define('a', { x: { type: 'number', default: 1 } })
        c.settings.define('b', { y: { type: 'number', default: 1 } })
        expect(c.settings.groups()).toEqual(['a', 'b'])
        c.settings.orderGroups([{ group: 'b', before: 'a' }])
        expect(c.settings.groups()).toEqual(['b', 'a'])
      }),
    ])
    expect(ctx.settings.groups()).toEqual(['b', 'a'])
  })

  it('ctx.settings.orderGroups 在缺 SettingsStore 时不抛错', () => {
    const fakeScope = {
      get: () => undefined,
      tryGet: (name: string) =>
        name === 'settingsMenu'
          ? {
              forPlugin: (_plugin: string, keep: (fn: () => void) => void) => {
                keep(() => {})
                return {}
              },
            }
          : undefined,
      effect: () => ({ dispose: () => {} }),
    } as unknown as PluginScope
    const caps = buildCapabilities(fakeScope, 'p')
    expect(() => caps.settings.orderGroups([{ group: 'a', order: 1 }])).not.toThrow()
  })
})

describe('ctx.nodes.contribute（段级叠加 occupant）', () => {
  it('叠加 occupant 到某 type 的某段，nodeSegmentStack 返回基座+贡献按序；卸载只抽走贡献', async () => {
    const { ctx, nodeRegistry } = await boot([
      mk('text-plugin', (c) =>
        c.nodes.register({ type: 'text', label: '文本', size: { w: 300, h: 200 }, in: TextContent }),
      ),
      mk('badge-a', (c) => c.nodes.contribute('text', 'title', BadgeA, { id: 'a', order: 1 })),
      mk('badge-b', (c) => c.nodes.contribute('text', 'title', BadgeB, { id: 'b', order: 2 })),
    ])
    // title 段：基座未给 → 栈 = [a, b]
    const stack = (await import('../registry/nodeRenderer')).nodeSegmentStack(nodeRegistry, 'text', 'title')
    expect(stack).toEqual([BadgeA, BadgeB])
    expect(nodeRegistry.contributionIds('text', 'title')).toEqual(['a', 'b'])
    // 卸载 badge-a → 只抽走 a
    ctx.uninstallPlugin('badge-a')
    expect(nodeRegistry.contributionIds('text', 'title')).toEqual(['b'])
  })

  it('卸载宿主全部插件后贡献与基座一并回收', async () => {
    const { ctx, nodeRegistry } = await boot([
      mk('text-plugin', (c) =>
        c.nodes.register({ type: 'text', label: '文本', size: { w: 300, h: 200 }, in: TextContent }),
      ),
      mk('badge', (c) => c.nodes.contribute('text', 'in', BadgeA)),
    ])
    expect(nodeRegistry.contributionIds('text', 'in')).toHaveLength(1)
    ctx.stop()
    expect(nodeRegistry.get('text')).toBeUndefined()
    expect(nodeRegistry.contributionIds('text', 'in')).toHaveLength(0)
  })
})
