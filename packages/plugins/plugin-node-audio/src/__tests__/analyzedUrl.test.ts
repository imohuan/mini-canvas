/**
 * 同一段音频只分析一次（用户 2026-12-03：音频节点拖动时反复弹回起点）。
 *
 * 现象根源：拖动中父级 data 每写一次盘，地址解析就会先回落旧地址、再写回解析结果；
 * 地址"变了"就重算波形，重算又落盘 —— 每帧都在写节点，画布拿旧坐标重绘。
 * 这里的裁判是：**地址字符串没变，就一次都不许重算**。
 */
import { describe, it, expect, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { useAnalyzedUrl } from '../analyzedUrl'

describe('useAnalyzedUrl', () => {
  it('同一地址重复赋值不触发分析', async () => {
    const url = ref('a.mp3')
    const analyze = vi.fn()
    const { markAnalyzed } = useAnalyzedUrl(url, analyze)
    markAnalyzed('a.mp3')

    // 父级换 data 引用 → 解析流程把同一个地址又赋了几次
    for (let i = 0; i < 5; i++) {
      url.value = 'a.mp3'
      await nextTick()
    }
    expect(analyze).not.toHaveBeenCalled()
  })

  it('地址真的换了才分析，且换了之后只分析一次', async () => {
    const url = ref('a.mp3')
    const analyze = vi.fn()
    const { markAnalyzed } = useAnalyzedUrl(url, analyze)
    markAnalyzed('a.mp3')

    url.value = 'b.mp3'
    await nextTick()
    expect(analyze).toHaveBeenCalledTimes(1)
    expect(analyze).toHaveBeenCalledWith('b.mp3')

    url.value = 'b.mp3'
    await nextTick()
    url.value = 'b.mp3'
    await nextTick()
    expect(analyze).toHaveBeenCalledTimes(1)
  })

  it('空地址不分析（节点先建、音频后写入）', async () => {
    const url = ref('')
    const analyze = vi.fn()
    useAnalyzedUrl(url, analyze)

    url.value = ''
    await nextTick()
    expect(analyze).not.toHaveBeenCalled()
  })

  it('挂载后 markAnalyzed 能把当前地址记成已处理（重启分析循环的关键）', async () => {
    const url = ref('a.mp3')
    const analyze = vi.fn()
    const { markAnalyzed } = useAnalyzedUrl(url, analyze)

    markAnalyzed('a.mp3')
    url.value = 'a.mp3'
    await nextTick()
    expect(analyze).not.toHaveBeenCalled()
  })
})
