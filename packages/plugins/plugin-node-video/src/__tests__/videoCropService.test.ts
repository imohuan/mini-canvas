/**
 * videoCropService 的探测缓存与源大小闸门。
 *
 * - 一次瞬时 ping 失败不能把后台能力永久判死：失败结果只缓存 TTL，过期后重探；
 * - 源视频超过 MAX_SOURCE_BYTES 时在发请求前就拒绝，不把大文件交给后台转码。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BACKEND_CROP_MAX_SOURCE_BYTES,
  BACKEND_PROBE_RETRY_MS,
  canCropOnBackend,
  cropVideoOnBackend,
  isSourceTooLarge,
  resetCropBackendProbe,
} from '../videoCropService'

beforeEach(() => resetCropBackendProbe())
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('canCropOnBackend：失败只缓存 TTL，过期后重试', () => {
  it('首次失败后 TTL 内不重复请求；过 TTL 重探；成功结果长期缓存', async () => {
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    let calls = 0
    const fetchMock = vi.fn(async () => {
      calls += 1
      return new Response('{}', { status: calls === 1 ? 404 : 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    expect(await canCropOnBackend()).toBe(false)
    expect(calls).toBe(1)
    // TTL 内：直接用缓存的 false，不再请求
    expect(await canCropOnBackend()).toBe(false)
    expect(calls).toBe(1)
    // 过了 TTL：重新探测，这次成功
    now += BACKEND_PROBE_RETRY_MS + 1
    expect(await canCropOnBackend()).toBe(true)
    expect(calls).toBe(2)
    // 成功结果一直缓存
    now += BACKEND_PROBE_RETRY_MS * 100
    expect(await canCropOnBackend()).toBe(true)
    expect(calls).toBe(2)
  })
})

describe('源大小上限', () => {
  it('isSourceTooLarge 只对真正超过 200MB 的有限数说超限', () => {
    expect(isSourceTooLarge(BACKEND_CROP_MAX_SOURCE_BYTES)).toBe(false)
    expect(isSourceTooLarge(BACKEND_CROP_MAX_SOURCE_BYTES + 1)).toBe(true)
    expect(isSourceTooLarge(undefined)).toBe(false)
    expect(isSourceTooLarge(Number.NaN)).toBe(false)
  })

  it('超限视频在发送前就被拒绝（不发 ping / 裁剪请求），并回传明确原因', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const onFailure = vi.fn()
    const res = await cropVideoOnBackend({
      nodeId: 'n1',
      srcUrl: '/api/canvases/c1/resources/0123456789abcdef.mp4',
      rect: { x: 0, y: 0, width: 100, height: 100 },
      sourceBytes: BACKEND_CROP_MAX_SOURCE_BYTES + 1,
      onFailure,
    })
    expect(res).toBeUndefined()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ status: 413 }))
  })
})
