import { afterEach, describe, expect, it, vi } from 'vitest'
import { OwnedObjectUrls } from '../ownedUrls'

afterEach(() => vi.restoreAllMocks())

describe('OwnedObjectUrls：只释放自己创建的 objectURL', () => {
  it('create 创建并登记，release 才 revoke', () => {
    const revoked: string[] = []
    const urls = new OwnedObjectUrls({
      create: () => 'blob:made',
      revoke: (url) => revoked.push(url),
    })
    expect(urls.create(new Blob(['x']))).toBe('blob:made')
    expect(urls.has('blob:made')).toBe(true)
    urls.release('blob:made')
    expect(revoked).toEqual(['blob:made'])
    expect(urls.has('blob:made')).toBe(false)
    // 重复释放不会再次 revoke
    urls.release('blob:made')
    expect(revoked).toEqual(['blob:made'])
  })

  it('不是自己创建的地址（共享地址）不 release', () => {
    const revoked: string[] = []
    const urls = new OwnedObjectUrls({
      create: () => 'blob:made',
      revoke: (url) => revoked.push(url),
    })
    urls.release('blob:shared')
    urls.release('https://example.com/a.png')
    expect(revoked).toEqual([])
  })

  it('只登记 blob: 地址（普通 URL 不需要回收）', () => {
    const revoked: string[] = []
    const urls = new OwnedObjectUrls({ revoke: (url) => revoked.push(url) })
    urls.own('/api/canvases/c1/resources/a.png')
    urls.own('https://example.com/a.png')
    expect(urls.has('/api/canvases/c1/resources/a.png')).toBe(false)
    urls.release('/api/canvases/c1/resources/a.png')
    expect(revoked).toEqual([])
  })

  it('revoke 抛错被吞掉（环境不支持也不影响收尾）', () => {
    const urls = new OwnedObjectUrls({
      revoke: () => {
        throw new Error('unsupported')
      },
    })
    urls.own('blob:x')
    expect(() => urls.release('blob:x')).not.toThrow()
    expect(urls.has('blob:x')).toBe(false)
  })

  it('默认走全局 URL（可 mock）', () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:global')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const urls = new OwnedObjectUrls()
    expect(urls.create(new Blob(['x']))).toBe('blob:global')
    urls.release('blob:global')
    expect(revoke).toHaveBeenCalledWith('blob:global')
  })
})
