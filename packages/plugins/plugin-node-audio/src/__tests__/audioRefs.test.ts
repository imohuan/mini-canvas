/**
 * audioRefs —— 音频节点“资源引用 → 播放地址”的解析契约。
 *
 * 锁住三件事：引用优先、旧地址兜底、资源服务异常不拖垮渲染。
 */
import { describe, it, expect } from 'vitest'
import { readAudioSourceFields, resolveAudioSrc } from '../audioRefs'

function ctxWith(resolve: ((ref: string) => Promise<string | undefined>) | undefined) {
  return { tryGet: (name: string) => (name === 'resources' ? { resolve } : undefined) }
}

describe('readAudioSourceFields', () => {
  it('读出 resourceId 与统一地址 url；非字符串一律当没有', () => {
    expect(readAudioSourceFields({ resourceId: 'res-3', url: 'blob:a' })).toEqual({
      resourceId: 'res-3',
      url: 'blob:a',
    })
    expect(readAudioSourceFields({ resourceId: 0, url: {} })).toEqual({ resourceId: '', url: '' })
  })
})

describe('resolveAudioSrc', () => {
  it('有 resourceId → 用解析出来的地址（不直接用 data.url）', async () => {
    expect(
      await resolveAudioSrc(ctxWith(async (ref) => 'blob:a-' + ref), {
        resourceId: 'res-4',
        url: 'blob:stale',
      }),
    ).toBe('blob:a-res-4')
  })

  it('没有 resourceId → 用 data.url', async () => {
    expect(await resolveAudioSrc(undefined, { url: 'https://x/a.mp3' })).toBe('https://x/a.mp3')
  })

  it('取不到 → 回退 data.url', async () => {
    expect(
      await resolveAudioSrc(ctxWith(async () => undefined), { resourceId: 'res-gone', url: 'blob:f' }),
    ).toBe('blob:f')
  })

  it('资源服务抛错 → 回退 data.url，不抛', async () => {
    const throwing = ctxWith(async () => {
      throw new Error('x')
    })
    expect(await resolveAudioSrc(throwing, { resourceId: 'res-1', url: 'blob:y' })).toBe('blob:y')
  })

  it('历史数据把已解析地址塞进 resourceId → 直接当地址用，不再问资源服务', async () => {
    let called = false
    const ctx = ctxWith(async () => { called = true; return 'blob:wrong' })
    expect(await resolveAudioSrc(ctx, { resourceId: 'blob:already-a-url' })).toBe('blob:already-a-url')
    expect(await resolveAudioSrc(ctx, { resourceId: '/api/canvases/c1/resources/a.mp3' })).toBe(
      '/api/canvases/c1/resources/a.mp3',
    )
    expect(called).toBe(false)
  })
})

