import { describe, it, expect } from 'vitest'
import { runConcurrentUpdates, withInstalledVersion } from '../updateBatch'

describe('runConcurrentUpdates —— 一键并发更新', () => {
  it('所有目标同时启动，而不是上一个完成才启动下一个', async () => {
    const started: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    const finished: string[] = []

    const run = runConcurrentUpdates(
      ['a', 'b'],
      async (pkg) => {
        started.push(pkg)
        if (pkg === 'a') await firstGate
        finished.push(pkg)
        return true
      },
      () => {},
    )

    // 等到两个任务都启动（若是串行，b 永远不会在 releaseFirst 之前启动）
    await new Promise((r) => setTimeout(r, 10))
    expect(started).toEqual(['a', 'b'])
    expect(finished).toEqual(['b'])
    releaseFirst()
    await expect(run).resolves.toEqual({ updated: 2, failed: 0 })
    expect(finished.sort()).toEqual(['a', 'b'])
  })

  it('单个失败不影响其它任务，并单独计数', async () => {
    const errors: string[] = []
    const result = await runConcurrentUpdates(
      ['a', 'b', 'c'],
      async (pkg) => {
        if (pkg === 'b') throw new Error('网络失败')
        return pkg === 'a'
      },
      (pkg, err) => errors.push(pkg + ':' + (err as Error).message),
    )
    expect(result).toEqual({ updated: 1, failed: 1 })
    expect(errors).toEqual(['b:网络失败'])
  })
})

describe('withInstalledVersion —— 更新完成立即改写本地列表', () => {
  it('只改目标包版本，返回新数组；其它包与旧数组保持不变', () => {
    const before = [
      { pkg: '@plume-canvas/plugin-a', version: '1.0.0' },
      { pkg: '@plume-canvas/plugin-b', version: '1.0.0' },
    ]
    const after = withInstalledVersion(before, '@plume-canvas/plugin-a', '1.1.0')
    expect(after).toEqual([
      { pkg: '@plume-canvas/plugin-a', version: '1.1.0' },
      { pkg: '@plume-canvas/plugin-b', version: '1.0.0' },
    ])
    expect(before[0]?.version, '不修改原数组元素').toBe('1.0.0')
    expect(after).not.toBe(before)
  })
})
