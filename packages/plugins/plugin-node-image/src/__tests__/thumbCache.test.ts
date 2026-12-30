/**
 * ThumbCache 的 objectURL 所有权契约。
 *
 * resources.resolve(ref) 返回的地址由资源服务共享（本地 IndexedDB 适配器对同一 ref 只建一个
 * objectURL，多个节点共用）。缓存换源/卸载时如果把它 revoke 掉，别的节点正在显示的图会一起变破。
 * 这里锁住：只释放本缓存自己 createObjectURL 出来的地址。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ThumbCache } from '../thumbCanvas'

const SRC = '/api/canvases/c1/resources/abc.png'
const BOX = { width: 512, height: 512 }

afterEach(() => vi.restoreAllMocks())

describe('ThumbCache：只释放自己创建的 objectURL', () => {
  it('资源库解析出来的共享地址，clearSource 不能 revoke', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const cache = new ThumbCache()
    const resources = {
      resolve: vi.fn(async (ref: string) => (ref === 'ref-1' ? 'blob:shared' : undefined)),
      put: vi.fn(async () => 'stored'),
    }
    const made = await cache.resolveOrCreate({
      src: SRC,
      tier: 2,
      box: BOX,
      quality: 0.8,
      ref: 'ref-1',
      resources,
      render: async () => new Blob(['x']),
    })
    expect(made?.url).toBe('blob:shared')
    cache.clearSource(SRC)
    expect(revoke).not.toHaveBeenCalledWith('blob:shared')
  })

  it('自己创建的 objectURL 仍然要在换源时释放', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:owned')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const cache = new ThumbCache()
    const made = await cache.resolveOrCreate({
      src: SRC,
      tier: 2,
      box: BOX,
      quality: 0.8,
      render: async () => new Blob(['x']),
    })
    expect(made?.url).toBe('blob:owned')
    cache.clearSource(SRC)
    expect(revoke).toHaveBeenCalledWith('blob:owned')
  })

  it('存进资源库换回共享地址后，不再持有本地 objectURL', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:owned')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const cache = new ThumbCache()
    const resources = {
      resolve: vi.fn(async (ref: string) => (ref === 'stored' ? 'blob:shared' : undefined)),
      put: vi.fn(async () => 'stored'),
    }
    const made = await cache.resolveOrCreate({
      src: SRC,
      tier: 2,
      box: BOX,
      quality: 0.8,
      ref: 'ref-1',
      resources,
      render: async () => new Blob(['x']),
    })
    expect(made?.url).toBe('blob:shared')
    expect(revoke).toHaveBeenCalledWith('blob:owned')
    revoke.mockClear()
    cache.dispose()
    expect(revoke).not.toHaveBeenCalledWith('blob:shared')
  })
})
