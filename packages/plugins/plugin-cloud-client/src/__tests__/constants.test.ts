// 常量防漂移：这些字面量在本插件里是**就地内联**的（产物要自包含），
// 与数据层 / 后端各有一份。改了一边没改另一边，这里立刻红。
import { describe, it, expect } from 'vitest'
import { ADMIN_TOKEN_KEY, ADMIN_TOKEN_HEADER, setAdminToken } from '@plume-canvas/plugin-sdk'
import { CloudApi } from '../api'
import {
  GRAPH_KEY,
  GRAPH_EDGES_KEY,
  GRAPH_VIEWPORT_KEY,
  PROVIDERS_VERSION_KEY,
  HISTORY_REV_KEY,
  CANVAS_ID,
  RESOURCE_URL_FIELDS,
  restoreMediaUrls,
} from '../keys'
import {
  GRAPH_KEY as DATA_GRAPH_KEY,
  GRAPH_EDGES_KEY as DATA_EDGES_KEY,
  GRAPH_VIEWPORT_KEY as DATA_VIEWPORT_KEY,
  SAVE_TYPES,
  scopedKey,
  restoreNodeMediaUrls,
} from '@plume-canvas/canvas-data'

describe('与 canvas-data 逐字一致', () => {
  it('三个画布 key', () => {
    expect(GRAPH_KEY).toBe(DATA_GRAPH_KEY)
    expect(GRAPH_EDGES_KEY).toBe(DATA_EDGES_KEY)
    expect(GRAPH_VIEWPORT_KEY).toBe(DATA_VIEWPORT_KEY)
  })

  it('canvas 域在四类 type 里（不然 useAdapter 会挂到不存在的域上）', () => {
    expect(SAVE_TYPES).toContain('canvas')
  })

  it('scopedKey 的产物（adapter 摘前缀时按它算）', () => {
    expect(scopedKey('canvas', GRAPH_KEY)).toBe('canvas:graph')
  })
  it('就地版 restoreMediaUrls 与数据层同口径（云端恢复重建地址靠它，漂移=图又变空白）', async () => {
    // 本插件产物必须零 import，所以就地实现了一份最小版；这里拿同一份输入分别跑两边，结果必须一致。
    const makeNodes = () => [
      { id: 'v1', type: 'video', data: { resourceId: '/api/canvases/c1/resources/a.mp4' } },
      { id: 'i1', type: 'image', data: { resourceId: '/api/canvases/c1/resources/b.png' } },
      { id: 'a1', type: 'audio', data: { resourceId: '/api/canvases/c1/resources/c.mp3' } },
      // 已有持久地址 → 不该被重建覆盖
      { id: 'i2', type: 'image', data: { resourceId: '/api/canvases/c1/resources/d.png', url: '/keep.png' } },
      // 资源取不到 → 应清掉失效地址
      { id: 'i3', type: 'image', data: { resourceId: 'gone', url: 'blob:dead' } },
      // 可视化节点：地址也在统一字段 url（漏了这条，云端恢复后 UI 产物会空白）
      { id: 'u1', type: 'ui', data: { resourceId: '/api/canvases/c1/resources/e.png' } },
    ]
    const local = makeNodes()
    const dataLayer = makeNodes()
    const restore = async (resourceId: string, kind: string): Promise<string | undefined> =>
      resourceId === 'gone' ? undefined : '/resolved/' + kind + '/' + resourceId.split('/').pop()

    await restoreMediaUrls(local, restore)
    await restoreNodeMediaUrls(dataLayer, restore)

    expect(local).toEqual(dataLayer)
  })

  // 用户 2026-12-02：地址字段统一成 `url`，任何节点类型的恢复结果都必须逐项一致。
  it('任何节点类型都按统一字段 url 恢复，且与数据层一致', async () => {
    const types = ['image', 'video', 'audio', 'ui', '3d-preview', 'image-compare', 'unknown-type']
    const makeNodes = () => types.map((type, i) => ({
      id: 'n' + i,
      type,
      data: { resourceId: '/api/canvases/c1/resources/0123456789abcdef.png' },
    }))
    const local = makeNodes()
    const dataLayer = makeNodes()
    const restore = async (_resourceId: string, kind: string): Promise<string | undefined> =>
      '/resolved/' + kind + '.png'

    await restoreMediaUrls(local, restore)
    await restoreNodeMediaUrls(dataLayer, restore)
    expect(local).toEqual(dataLayer)

    for (const [i, type] of types.entries()) {
      const data = local[i]!.data as Record<string, unknown>
      expect(data.url, type + ' 没写地址字段 url').toBeTruthy()
    }
  })

  /**
   * 种类必须按**地址后缀**认，不能只看节点类型：
   * 视频节点也可能拿着一张 png（封面 / 误接入），音频产物常见 .bin 无后缀。
   * 如果两边有一方偷懒只用 node.type，这几条就会红。
   */
  it('种类按地址后缀认：视频节点配 .png、音频节点配 .bin 时两边一致', async () => {
    const makeNodes = () => [
      { id: 'v1', type: 'video', data: { resourceId: 'c1/aaaaaaaaaaaaaaaa.png' } },
      // 无后缀 → 后缀认不出，退回节点类型（audio）
      { id: 'a1', type: 'audio', data: { resourceId: 'c1/bbbbbbbbbbbbbbbb' } },
      // 地址与引用冲突：以地址为准（blob: 才会进入恢复分支）
      { id: 'v2', type: 'video', data: { resourceId: 'c1/cccccccccccccccc.mp4', url: 'blob:x.png' } },
    ]
    const local = makeNodes()
    const dataLayer = makeNodes()
    const localKinds: string[] = []
    const dataKinds: string[] = []

    await restoreMediaUrls(local, async (_id, kind) => {
      localKinds.push(kind)
      return '/resolved/' + kind
    })
    await restoreNodeMediaUrls(dataLayer, async (_id, kind) => {
      dataKinds.push(kind)
      return '/resolved/' + kind
    })

    expect(local).toEqual(dataLayer)
    expect(localKinds).toEqual(['image', 'audio', 'image'])
    expect(dataKinds).toEqual(localKinds)
  })
})

describe('自身约定', () => {
  it('默认画布 id 是 default', () => {
    expect(CANVAS_ID).toBe('default')
  })

  it('两个信号键落在 config 域（是"后台的元信息"，不是画布内容）', () => {
    expect(PROVIDERS_VERSION_KEY).toBe('providers-version')
    expect(HISTORY_REV_KEY).toBe('history-rev')
  })

  it('媒体字段清单只有一个 url（不再按媒体类型分字段）', () => {
    expect([...RESOURCE_URL_FIELDS]).toEqual(['url'])
  })
})

describe('管理令牌：就地内联与 canvas-base 不漂移', () => {
  it('用 canvas-base 的 setAdminToken 写入后，CloudApi 必须读到同一个键并送出同一个头名', async () => {
    class MemoryStorage {
      private m = new Map<string, string>()
      getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
      setItem(k: string, v: string) { this.m.set(k, v) }
      removeItem(k: string) { this.m.delete(k) }
    }
    ;(globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage()
    try {
      setAdminToken('shared-token')
      expect(ADMIN_TOKEN_KEY).toBe('plume_admin_token')
      let sent: Headers | undefined
      const api = new CloudApi({
        baseUrl: 'http://srv',
        fetchImpl: async (_url, init) => {
          sent = new Headers(init?.headers)
          return new Response('{}', { status: 200 })
        },
      })
      await api.patchNodes('c1', { add: [] })
      expect(sent?.get(ADMIN_TOKEN_HEADER)).toBe('shared-token')
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage
    }
  })
})
