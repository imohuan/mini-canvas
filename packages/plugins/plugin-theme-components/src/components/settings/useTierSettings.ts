/**
 * 分档设置页共用的小工具：读快照、跟 settings 变更、按帧写回。
 *
 * 四个分档页（图片 / 视频 / 可视化节点 / 加载态）只是字段名和文案不同，
 * 读取、写回、订阅这几件事必须完全一样，避免其中一个漏掉合帧把画布拖卡。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { SettingsPanelSource } from '@plume-canvas/canvas-render'
import { createCoalescer } from '@plume-canvas/canvas-render'

export function useTierSettings(settings: SettingsPanelSource) {
  const tick = ref(0)
  let off: { dispose(): void } | undefined

  onMounted(() => {
    off = settings.onChange(() => void (tick.value += 1))
  })
  onBeforeUnmount(() => off?.dispose())

  function snapshot(): Map<string, unknown> {
    const values = new Map<string, unknown>()
    for (const group of settings.groups()) {
      for (const entry of settings.groupOf(group)) values.set(entry.key, entry.value)
    }
    return values
  }

  const coalescer = createCoalescer((pairs) => {
    for (const [key, value] of pairs) {
      // 数据目录里装的插件版本可能比面板旧，少一个 key 很正常；
      // 一个键写失败不该让整批设置（尤其是「恢复默认」）跟着中断。
      try {
        settings.set(key, value as string | number | boolean)
      } catch {
        // 未注册的键：跳过
      }
    }
  })
  onBeforeUnmount(() => coalescer.dispose())

  function write(key: string, value: string | number | boolean): void {
    coalescer.push(key, value)
  }

  function commit(): void {
    coalescer.flush()
  }

  return { tick, snapshot, write, commit }
}
