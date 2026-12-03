/**
 * 产物下载：超时与重试（用户 2026-12-03）。
 *
 * 4K 图片 16MB，慢线路上 30 秒取不完 → 任务 done 但节点没图。
 * 现在超时 3 分钟、失败再试一次；两次都失败才抛。
 */
import { describe, expect, it, vi } from 'vitest'
import { fetchArtifactBytes } from '../tasks/fetchArtifact.js'

describe('fetchArtifactBytes', () => {
  it('第一次超时、第二次成功 → 返回字节（重试生效）', async () => {
    let n = 0
    const fetchImpl = vi.fn(async () => {
      n += 1
      if (n === 1) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
    }) as unknown as typeof fetch
    const bytes = await fetchArtifactBytes('https://x/y.png', { fetchImpl })
    expect([...bytes]).toEqual([1, 2, 3])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('两次都失败 → 抛出最后一次的错误', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new DOMException('timeout', 'TimeoutError')
    }) as unknown as typeof fetch
    await expect(fetchArtifactBytes('https://x/y.png', { fetchImpl })).rejects.toThrow(/timeout/i)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('非 2xx 也当失败（并带上地址，方便定位）', async () => {
    const fetchImpl = vi.fn(async () => new Response('no', { status: 404 })) as unknown as typeof fetch
    await expect(fetchArtifactBytes('https://x/gone.png', { fetchImpl, retries: 0 })).rejects.toThrow(/404/)
  })
})
