/**
 * useVideoFrameThumb：换源后旧视频的异步帧图不能覆盖新视频。
 */
import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

const mocks = vi.hoisted(() => ({ unifiedThumbOf: vi.fn() }))
vi.mock('../videoThumbUnified', () => ({ unifiedThumbOf: mocks.unifiedThumbOf }))

import { useVideoFrameThumb } from '../video-content/useVideoFrameThumb'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

const flush = async () => {
  await Promise.resolve()
  await nextTick()
  await Promise.resolve()
}

function makeCtx() {
  return {
    get: (name: string) =>
      name === 'settings'
        ? { get: () => undefined, onChange: () => ({ dispose() {} }) }
        : undefined,
  } as never
}

describe('useVideoFrameThumb：异步结果必须对应当前源', () => {
  it('先发的旧视频帧图后返回时被丢弃，不覆盖新视频的帧图', async () => {
    const oldFrame = deferred<string | null>()
    const newFrame = deferred<string | null>()
    mocks.unifiedThumbOf.mockImplementationOnce(() => oldFrame.promise)
    mocks.unifiedThumbOf.mockImplementationOnce(() => newFrame.promise)

    const videoUrl = ref('https://cdn/old.mp4')
    const viewport = ref({ zoom: 1 })
    const hook = useVideoFrameThumb({
      ctx: makeCtx(),
      viewport,
      videoUrl,
      videoWidth: ref(1280),
      videoHeight: ref(720),
    })
    await flush()

    videoUrl.value = 'https://cdn/new.mp4'
    await flush()
    expect(mocks.unifiedThumbOf).toHaveBeenCalledTimes(2)

    // 旧请求晚到：不能把旧帧挂到新视频上
    oldFrame.resolve('data:image/webp;base64,OLD')
    await flush()
    expect(hook.unifiedThumb.value).toBe('')

    newFrame.resolve('data:image/webp;base64,NEW')
    await flush()
    expect(hook.unifiedThumb.value).toBe('data:image/webp;base64,NEW')
    expect(hook.thumbLoading.value).toBe(false)
    hook.dispose()
  })

  it('换源清空地址时，旧请求回来也不能复活旧缩略图', async () => {
    const oldFrame = deferred<string | null>()
    mocks.unifiedThumbOf.mockImplementationOnce(() => oldFrame.promise)
    const videoUrl = ref('https://cdn/old2.mp4')
    const hook = useVideoFrameThumb({
      ctx: makeCtx(),
      viewport: ref({ zoom: 1 }),
      videoUrl,
      videoWidth: ref(1280),
      videoHeight: ref(720),
    })
    await flush()
    videoUrl.value = ''
    await flush()
    expect(hook.thumbLoading.value).toBe(false)
    oldFrame.resolve('data:image/webp;base64,OLD2')
    await flush()
    expect(hook.unifiedThumb.value).toBe('')
    hook.dispose()
  })
})
