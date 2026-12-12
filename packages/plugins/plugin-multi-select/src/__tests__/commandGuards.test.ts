/**
 * 命令的 when 让位（2026-12-12 实测发现的问题）。
 *
 * 背景：内核 findCommandByKeys 的规则是「when 不满足 → **让位**给同键的其它命令」，
 * 而**没有** when 的命令会「命中即吃掉」这个键 —— 宿主先 preventDefault() 再 runCommand，
 * 哪怕 run 里发现无事可做直接 return，键也已经没了。
 *
 * 这里锁住本插件两条命令的让位口径：
 * - Escape：没有选中时必须让位。原先没有 when，空画布按 Esc 也会被 preventDefault，
 *   并把其它 Esc 消费者（3D 全景的「Esc 退全屏」、菜单/弹窗的 Esc）一起挤掉。
 * - Ctrl/Cmd+A：没有任何节点时没有可选对象，同样让位。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const src = readFileSync(fileURLToPath(new URL('../multiSelectPlugin.ts', import.meta.url)), 'utf8')

/** 取某条命令注册块（从 id 那行到下一个 `})` 结束） */
function registrationOf(id: string): string {
  const start = src.indexOf("id: '" + id + "'")
  expect(start, '找不到命令 ' + id).toBeGreaterThan(-1)
  const end = src.indexOf('\n  })', start)
  return src.slice(start, end === -1 ? undefined : end)
}

describe('命令 when 让位', () => {
  it('multi-select:clear（Escape）有 when：没选中时让位', () => {
    const block = registrationOf('multi-select:clear')
    expect(block).toContain('when:')
    // 判据必须是「有选中」—— 不是恒真
    expect(block).toMatch(/when:\s*\(\)\s*=>\s*svc\.hasSelection\(\)/)
  })

  it('multi-select:select-all（Ctrl/Cmd+A）有 when：没有节点时让位', () => {
    const block = registrationOf('multi-select:select-all')
    expect(block).toContain('when:')
    // 判据必须走服务（apply 里没有 doc 变量），且是「有节点」而不是恒真
    expect(block).toMatch(/when:\s*\(\)\s*=>\s*!svc\.hasNoNodes\(\)/)
  })

  it('两条命令的 when 都不是恒真（否则等于没写）', () => {
    for (const id of ['multi-select:clear', 'multi-select:select-all']) {
      const block = registrationOf(id)
      expect(block).not.toMatch(/when:\s*\(\)\s*=>\s*true/)
      expect(block).not.toMatch(/when:\s*\(\)\s*=>\s*Boolean\(/)
    }
  })
})
