import { ref, watch, type Ref } from 'vue'

/**
 * "同一个地址只分析一次"的守卫。
 *
 * 为什么单拎出来（用户 2026-12-03：音频节点拖动时反复弹回起点）：
 * 节点 data 每次写盘都会让父级换一次 data 引用，地址解析这一路会先写回旧地址、
 * 再写回解析后的地址；这期间地址确实变过，于是每写一次就重算一次波形，
 * 重算又落盘、落盘又换引用 —— 拖动中每一帧都在写节点，画布拿旧坐标重绘，
 * 看起来就是"拖不走、一直在起点闪"。
 *
 * 做法：记住"这段地址已经分析过了"，地址字符串没变就直接跳过。
 * 挂载时先 markAnalyzed(当前地址)，因为挂载走的是 ensureAudioMeta（按需补齐），
 * 不该再额外无条件重算一遍。
 */
export function useAnalyzedUrl(url: Ref<string>, analyze: (url: string) => void) {
  const analyzed = ref('')

  /** 记下这个地址已经处理过（挂载 / 手动刷新后调用） */
  function markAnalyzed(value: string): void {
    analyzed.value = value
  }

  watch(url, (next) => {
    if (!next || next === analyzed.value) return
    analyzed.value = next
    analyze(next)
  })

  return { analyzed, markAnalyzed }
}
