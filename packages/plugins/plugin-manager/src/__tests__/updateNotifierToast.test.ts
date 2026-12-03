import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { startUpdateNotifier } from '../updateNotifier'

/**
 * 更新通知的「只有一条」规则（用户 2026-12-02）。
 *
 * 之前的毛病：每条报告都新弹一条，堆叠后鼠标一移上去就展开，高度忽高忽低，
 * 看起来像两套 UI。现在固定 id 原地更新。
 */

type NotifyCall = { kind: string; message: string; options: Record<string, unknown> }

function setup(report: {
  plugins: Array<{ pkg: string; local: string; latest: string; title?: string }>
  read?: Record<string, boolean>
}) {
  const calls: NotifyCall[] = []
  const notify = Object.assign(vi.fn(), {
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn((message: string, options: Record<string, unknown>) => {
      calls.push({ kind: 'warning', message, options })
      return 1
    }),
    error: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    promise: vi.fn(),
    dismiss: vi.fn(),
  })
  const ctx = {
    tryGet: (name: string) => (name === 'notify' ? notify : undefined),
    emit: vi.fn(),
    effect: vi.fn(),
  }
  const svc = {
    state: {
      catalogUrl: '/plugin-catalog.json',
      loading: false,
      rows: [
        { entry: { id: 'plume-canvas__plugin-manager', name: 'plugin-manager', title: '插件管理' } },
        { entry: { id: 'plume-canvas__plugin-node-video', name: 'plugin-node-video', title: '视频节点' } },
      ],
    },
    refresh: vi.fn(async () => {}),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        report: {
          checkedAt: '2026-12-02T00:00:00.000Z',
          plugins: report.plugins.map((p) => ({ ...p, builtin: true })),
        },
        notify: { pending: false, nextCheckInSeconds: 1800, read: report.read ?? {} },
      }),
    })),
  )
  return { calls, ctx, svc, notify }
}

describe('startUpdateNotifier —— 更新通知', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('固定 id，同一页面只会原地更新一条', async () => {
    const { calls, ctx, svc } = setup({
      plugins: [
        { pkg: '@plume-canvas/plugin-manager', local: '0.1.29', latest: '0.1.30' },
        { pkg: '@plume-canvas/plugin-node-video', local: '0.1.7', latest: '0.1.8' },
      ],
    })
    startUpdateNotifier(ctx as never, svc as never)
    await vi.runOnlyPendingTimersAsync()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.options.id).toBe('plume-plugin-updates')
  })

  it('用中文名，不把包名 / 目录名甩给用户', async () => {
    const { calls, ctx, svc } = setup({
      plugins: [{ pkg: '@plume-canvas/plugin-node-video', local: '0.1.7', latest: '0.1.8' }],
    })
    startUpdateNotifier(ctx as never, svc as never)
    await vi.runOnlyPendingTimersAsync()
    expect(calls[0]?.options.description).toBe('视频节点：v0.1.7 → v0.1.8')
    expect(String(calls[0]?.options.description)).not.toContain('plugin-node-video')
  })

  it('报告项自带 title（后台读的 package.json plume.title）时优先用它，即使清单还没拉回来', async () => {
    const { calls, ctx, svc } = setup({
      plugins: [{ pkg: '@plume-canvas/plugin-node-image', local: '0.1.7', latest: '0.1.8' }],
    })
    // 模拟「清单里没有这一行、也没提前加载」：名字必须来自报告项本身
    svc.state.rows = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          ok: true,
          report: {
            checkedAt: '2026-12-03T00:00:00.000Z',
            plugins: [{ pkg: '@plume-canvas/plugin-node-image', local: '0.1.7', latest: '0.1.8', title: '图片节点' }],
          },
          notify: { pending: false, nextCheckInSeconds: 1800, read: {} },
        }),
      })),
    )
    startUpdateNotifier(ctx as never, svc as never)
    await vi.runOnlyPendingTimersAsync()
    expect(calls[0]?.options.description).toBe('图片节点：v0.1.7 → v0.1.8')
  })

  it('报告项没带 title、清单行也没有时，从 /plugin-catalog.json 取 title（同样来自 package.json）', async () => {
    const { calls, ctx, svc } = setup({
      plugins: [{ pkg: '@plume-canvas/plugin-node-image', local: '0.1.7', latest: '0.1.8' }],
    })
    svc.state.rows = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/plugin-catalog.json')) {
          return {
            ok: true,
            json: async () => ({
              plugins: [{ id: 'plugin-node-image', name: 'image', title: '图片节点' }],
            }),
          }
        }
        return {
          ok: true,
          json: async () => ({
            ok: true,
            report: {
              checkedAt: '2026-12-03T00:00:00.000Z',
              plugins: [{ pkg: '@plume-canvas/plugin-node-image', local: '0.1.7', latest: '0.1.8' }],
            },
            notify: { pending: false, nextCheckInSeconds: 1800, read: {} },
          }),
        }
      }),
    )
    startUpdateNotifier(ctx as never, svc as never)
    await vi.runOnlyPendingTimersAsync()
    expect(calls[0]?.options.description).toBe('图片节点：v0.1.7 → v0.1.8')
  })
})
