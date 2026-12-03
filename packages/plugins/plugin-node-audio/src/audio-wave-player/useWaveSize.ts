import type { Ref } from "vue"

export interface WaveSizeOptions {
  waveWidth: Ref<number>
  waveRef: Ref<HTMLElement | null>
  onWidthChange: () => void
}

/** 量波形区宽度并跟随尺寸变化。 */
export function useWaveSize(options: WaveSizeOptions) {
  let observer: ResizeObserver | null = null

  /** 量一次波形区宽度（固定条宽 → 根数由它算出来） */
  function measure(): void {
    const el = options.waveRef.value
    if (!el) return
    // 用 clientWidth（布局像素）而不是 getBoundingClientRect：后者含画布缩放，
    // 而条宽是布局像素 —— 两者混用会让"能放多少根"算错（实测波形只铺到一部分）。
    const w = el.clientWidth
    /*
     * 去抖阈值从 0.5 提到 1.5（用户 2026-12-03：音频节点拖动时反复弹回）。
     * 卡片被拖动时浏览器会因缩放/取整给出 0.5~1px 的抖动宽度，0.5 的阈值会把它当成
     * “窗口变了”，于是每帧重算根数、重算峰值，拖动期间一直在写 DOM/解码。
     */
    if (Number.isFinite(w) && w > 0 && Math.abs(w - options.waveWidth.value) > 1.5) {
      options.waveWidth.value = w
      options.onWidthChange()
    }
  }

  /** 波形元素出现时才量得到宽度（先建卡片、音频后写进来的场景靠它） */
  function observeWave(el: HTMLElement | null): void {
    observer?.disconnect()
    observer = null
    if (!el) return
    measure()
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => measure())
      observer.observe(el)
    }
  }

  function disconnect(): void {
    observer?.disconnect()
  }

  return { measure, observeWave, disconnect }
}

