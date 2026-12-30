import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  miniMapVisible,
  setMiniMapVisible,
  toggleMiniMapVisible,
  useMiniMapVisible,
} from '../miniMapState'

const HERE = path.dirname(fileURLToPath(import.meta.url))

describe('小地图显隐单一事实源', () => {
  it('toggle / set 会驱动 useMiniMapVisible 的响应式视图（无 settings 服务也生效）', () => {
    setMiniMapVisible(true)
    const visible = useMiniMapVisible()
    expect(visible.value).toBe(true)
    expect(toggleMiniMapVisible()).toBe(false)
    expect(visible.value).toBe(false)
    expect(miniMapVisible.value).toBe(false)
    setMiniMapVisible(true)
    expect(visible.value).toBe(true)
  })

  it('命令与浮层读写同一份状态，不再各自维护 visibility', () => {
    const plugin = readFileSync(path.resolve(HERE, '../miniMapPlugin.ts'), 'utf8')
    const overlay = readFileSync(path.resolve(HERE, '../MiniMapOverlay.vue'), 'utf8')
    expect(plugin).toContain('toggleMiniMapVisible')
    expect(overlay).toContain("from './miniMapState'")
    expect(overlay).toContain('useMiniMapVisible()')
    expect(overlay).not.toContain('const visibility = ref<boolean>')
  })
})
