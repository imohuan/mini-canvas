/**
 * 波形宽度去抖（用户 2026-12-03：音频节点拖动时反复弹回）。
 *
 * 拖动卡片时浏览器会因缩放/取整给出 0.5~1px 的抖动宽度。阈值太低会把它当成
 * “窗口变了”，每帧重算根数与峰值，拖动期间一直在写 DOM。这里钉住：**小于等于 1.5px 的抖动不算变宽**。
 */
import { describe, it, expect, vi } from 'vitest'
import { ref } from 'vue'
import { useWaveSize } from '../audio-wave-player/useWaveSize'

function harness(width: number) {
  const waveWidth = ref(width)
  const waveRef = ref<HTMLElement | null>({ clientWidth: width } as HTMLElement)
  const onWidthChange = vi.fn()
  const size = useWaveSize({ waveWidth, waveRef, onWidthChange })
  return { waveWidth, waveRef, onWidthChange, size }
}

describe('useWaveSize 宽度去抖', () => {
  it('首次量到宽度时更新一次', () => {
    const { waveWidth, waveRef, onWidthChange, size } = harness(0)
    waveRef.value = { clientWidth: 320 } as HTMLElement
    size.observeWave(waveRef.value)
    expect(waveWidth.value).toBe(320)
    expect(onWidthChange).toHaveBeenCalledTimes(1)
  })

  it('1px 以内的抖动不触发重算（拖动时的取整噪声）', () => {
    const h = harness(320)
    h.waveRef.value = { clientWidth: 321 } as HTMLElement
    h.size.measure()
    expect(h.waveWidth.value).toBe(320)
    expect(h.onWidthChange).not.toHaveBeenCalled()
  })

  it('超过 1.5px 的真实变化照常更新', () => {
    const h = harness(320)
    h.waveRef.value = { clientWidth: 322 } as HTMLElement
    h.size.measure()
    expect(h.waveWidth.value).toBe(322)
    expect(h.onWidthChange).toHaveBeenCalledTimes(1)
  })

  it('宽度为 0（还没布局）时不写回', () => {
    const h = harness(320)
    h.waveRef.value = { clientWidth: 0 } as HTMLElement
    h.size.measure()
    expect(h.waveWidth.value).toBe(320)
    expect(h.onWidthChange).not.toHaveBeenCalled()
  })
})
