/**
 * 火山音频工具：在飞任务控制 + 上传前限制校验。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { abortJob, endJob, isJobRunning, resetJobs, startJob } from '../jobControl'
import {
  MAX_SEPARATE_BYTES,
  MAX_SEPARATE_SECONDS,
  MIN_SEPARATE_SECONDS,
  assertSeparateAudioLimits,
  separateAudio,
  type OpsCtx,
} from '../jobs'

afterEach(() => resetJobs())

describe('jobControl：在飞任务登记', () => {
  it('同一节点同时只允许一个任务；abort 会中止控制器，end 只清自己那次', () => {
    const a = startJob('n1')!
    expect(a).toBeTruthy()
    expect(isJobRunning('n1')).toBe(true)
    expect(startJob('n1')).toBeNull()
    const b = startJob('n2')!
    expect(isJobRunning('n2')).toBe(true)
    abortJob('n1')
    expect(a.signal.aborted).toBe(true)
    expect(b.signal.aborted).toBe(false)
    // 旧任务结束后不得误清新任务
    endJob('n1', a)
    expect(isJobRunning('n1')).toBe(false)
    expect(isJobRunning('n2')).toBe(true)
    endJob('n2', b)
    expect(isJobRunning('n2')).toBe(false)
  })
})

describe('assertSeparateAudioLimits：转 base64 前先拦超限输入', () => {
  it('超过 90MB / 短于 2 秒 / 超过 6 分钟都给出明确中文原因', () => {
    expect(() => assertSeparateAudioLimits({ bytes: MAX_SEPARATE_BYTES + 1 })).toThrow(/90 MB/)
    expect(() => assertSeparateAudioLimits({ duration: MIN_SEPARATE_SECONDS - 0.1 })).toThrow(/太短/)
    expect(() => assertSeparateAudioLimits({ duration: MAX_SEPARATE_SECONDS + 1 })).toThrow(/6 分钟/)
  })

  it('边界值 / 未知值不拦', () => {
    expect(() => assertSeparateAudioLimits({})).not.toThrow()
    expect(() => assertSeparateAudioLimits({ bytes: MAX_SEPARATE_BYTES, duration: MIN_SEPARATE_SECONDS })).not.toThrow()
    expect(() => assertSeparateAudioLimits({ duration: MAX_SEPARATE_SECONDS })).not.toThrow()
  })

  it('节点已有已知时长超限时，separateAudio 在读取/编码前就拒绝', async () => {
    let fetched = false
    const doc = {
      getNode: () => ({ id: 'a1', type: 'audio', position: { x: 0, y: 0 }, data: { url: '/a.mp3', audioDuration: 400 } }),
      getNodes: () => [],
      updateNode: () => {},
      transaction: () => '',
      types: new Map(),
    }
    const ctx = {
      tryGet: (name: string) => (name === 'doc' ? doc : undefined),
      get: () => undefined,
    } as unknown as OpsCtx
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      fetched = true
      return new Response(new Blob(['x']))
    }) as typeof fetch
    try {
      await expect(
        separateAudio(ctx, { apiKey: 'k', baseUrl: '', model: '' }, { nodeId: 'a1', stems: ['speaker'] }),
      ).rejects.toThrow(/6 分钟/)
      expect(fetched).toBe(false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('SeedAudioToolsTopBar：卸载取消 + 传 signal + 模块级运行态', () => {
  const src = readFileSync(new URL('../SeedAudioToolsTopBar.vue', import.meta.url), 'utf-8')

  it('运行态不再放本地 ref；卸载/切节点时 abort 在飞任务', () => {
    expect(src).not.toMatch(/const running = ref\(false\)/)
    expect(src).toContain('isJobRunning(nodeId.value)')
    const at = src.indexOf('onBeforeUnmount(')
    expect(at).toBeGreaterThan(0)
    expect(src.slice(at, src.indexOf('})', at))).toContain('abortJob(')
  })

  it('分轨与翻译都把 AbortSignal 传给任务函数', () => {
    expect((src.match(/\bsignal,/g) ?? []).length).toBeGreaterThanOrEqual(2)
    expect(src).toMatch(/separateAudio\([\s\S]*?signal,/)
    expect(src).toMatch(/dubVideo\([\s\S]*?signal,/)
  })
})
