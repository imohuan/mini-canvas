/**
 * createPlumeHost 中途失败回滚（共享根 Context）。
 *
 * 现象：setup 里 save.get 拒绝时，已注入的 view / canvasBoot / canvas / nodeToolbar、
 * overlay 槽以及 onCanvasReady 清理都没收回。因为根 ctx 上还留着 view，
 * 下一次 mount 会因 hasService('view') 命中而跳过注入，继续用上一次的 stale view。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  Context,
  CANVAS_APP_BASE_PLUGIN_NAME,
  createCanvasAppBasePlugin,
  MemoryStorageAdapter,
} from '@plume-canvas/canvas-data'
import { createPlumeHost } from '../createPlumeHost'

class FailingCanvasAdapter extends MemoryStorageAdapter {
  failCanvas = true
  async get<T>(key: string): Promise<T | undefined> {
    if (this.failCanvas && key.startsWith('canvas:')) throw new Error('模拟读取画布失败')
    return super.get<T>(key)
  }
}

describe('createPlumeHost 启动失败回滚（共享根 ctx）', () => {
  it('save.get 拒绝后收回注入服务/overlay 槽/钩子，下次 mount 使用新的 view', async () => {
    const ctx = new Context()
    const adapter = new FailingCanvasAdapter()
    const app = createCanvasAppBasePlugin({ adapter, persistSettings: true })
    ctx.plugin(app.plugin)
    await ctx.start()

    let firstView: unknown
    let hookDisposed = 0
    const hook = {
      name: 'test-hook',
      onCanvasReady(c: Context) {
        firstView = c.tryGet('view')
        return () => {
          hookDisposed += 1
        }
      },
    }
    const opts = {
      ctx,
      appBase: { pluginName: CANVAS_APP_BASE_PLUGIN_NAME, services: app.services },
    }

    await expect(createPlumeHost({ ...opts, sessionHooks: [hook] })).rejects.toThrow('模拟读取画布失败')

    expect(firstView, '钩子运行时 view 应该已注入').toBeTruthy()
    for (const name of ['view', 'canvasBoot', 'canvas', 'nodeToolbar', 'doc', 'selection', 'nodeGeometry']) {
      expect(ctx.hasService(name), name + ' 回滚未撤销').toBe(false)
    }
    expect(
      ctx.slots.occupants('overlay').some((o) => o.id === 'canvas-render/tip-layer'),
      'overlay 提示层槽未回滚',
    ).toBe(false)
    expect(hookDisposed, 'onCanvasReady 清理未执行').toBe(1)

    // 下一次成功挂载：必须注入全新的 view（不能用上一次残留的）
    adapter.failCanvas = false
    let secondView: unknown
    const created = await createPlumeHost({
      ...opts,
      sessionHooks: [
        {
          name: 'test-hook-2',
          onCanvasReady(c: Context) {
            secondView = c.tryGet('view')
          },
        },
      ],
    })
    expect(secondView).toBeTruthy()
    expect(secondView).not.toBe(firstView)
    expect(ctx.hasService('view')).toBe(true)

    created.host.stop()
    expect(ctx.hasService('view')).toBe(false)
    expect(
      ctx.slots.occupants('overlay').some((o) => o.id === 'canvas-render/tip-layer'),
      '正常退出后 overlay 提示层槽未回收',
    ).toBe(false)
    ctx.stop()
  })

  it('回滚不吞掉原始错误', async () => {
    const ctx = new Context()
    const adapter = new FailingCanvasAdapter()
    const app = createCanvasAppBasePlugin({ adapter, persistSettings: false })
    ctx.plugin(app.plugin)
    await ctx.start()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      createPlumeHost({
        ctx,
        appBase: { pluginName: CANVAS_APP_BASE_PLUGIN_NAME, services: app.services },
        coldPlugins: [
          {
            name: 'biz',
            apply() {
              throw new Error('插件 apply 失败')
            },
          },
        ],
      }),
    ).rejects.toThrow('插件 apply 失败')
    // 失败发生在装配早期（还没走到 await）：仍应把已注入的画布服务收回
    expect(ctx.hasService('view')).toBe(false)
    expect(ctx.hasService('doc')).toBe(false)
    warn.mockRestore()
    ctx.stop()
  })
})
