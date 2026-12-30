/**
 * Context.start() 失败回滚：Config 校验 / apply 抛错时不能停在 started 且留下半激活插件。
 */
import { describe, it, expect } from 'vitest'
import { Context } from '../Context'
import type { PluginModule } from '../types'

describe('Context.start 失败回滚', () => {
  it('apply 抛错：清理已激活插件、状态回 created、可重试 start', async () => {
    const ctx = new Context()
    const events: string[] = []
    let goodApplied = 0
    let goodCleaned = 0
    ctx.on('ctx:plugin-installed', ({ name }) => events.push('installed:' + name))
    ctx.on('ctx:plugin-uninstalled', ({ name }) => events.push('uninstalled:' + name))
    ctx.on('ctx:ready', () => events.push('ready'))

    const good: PluginModule = {
      name: 'good',
      apply(c) {
        goodApplied += 1
        c.inject('good-svc', { value: 1 })
        c.effect(() => () => {
          goodCleaned += 1
        })
      },
    }
    const bad: PluginModule = {
      name: 'bad',
      apply(c) {
        c.inject('bad-svc', { value: 2 })
        throw new Error('boom')
      },
    }
    ctx.plugin(good)
    ctx.plugin(bad)

    await expect(ctx.start()).rejects.toThrow(/boom/)
    expect(ctx.getState()).toBe('created')
    // 已激活插件的副作用与服务被回滚
    expect(goodCleaned).toBe(1)
    expect(ctx.get('good-svc')).toBeUndefined()
    expect(ctx.get('bad-svc')).toBeUndefined()
    expect(events).not.toContain('ready')
    expect(events).toContain('installed:good')
    expect(events).toContain('uninstalled:good')

    // 失败的插件已移出插件表；修正后重新登记并 start 可以成功
    ctx.plugin({ name: 'bad', apply() {} })
    await ctx.start()
    expect(ctx.getState()).toBe('started')
    expect(goodApplied).toBe(2)
    expect(ctx.get('good-svc')).toEqual({ value: 1 })
    expect(events).toContain('ready')
    ctx.stop()
  })

  it('Config 校验失败：同样回滚并回到 created', async () => {
    const ctx = new Context()
    let cleaned = 0
    ctx.plugin({
      name: 'good',
      apply(c) {
        c.effect(() => () => {
          cleaned += 1
        })
      },
    })
    ctx.plugin(
      {
        name: 'bad-cfg',
        Config: { n: { type: 'number', default: 1, min: 0, max: 2 } },
        apply() {},
      },
      { n: 99 },
    )
    await expect(ctx.start()).rejects.toThrow(/exceeds max/)
    expect(ctx.getState()).toBe('created')
    expect(cleaned).toBe(1)
    // 可重试：失败的插件已移出，剩余的重新激活
    await ctx.start()
    expect(ctx.getState()).toBe('started')
    ctx.stop()
  })
})
