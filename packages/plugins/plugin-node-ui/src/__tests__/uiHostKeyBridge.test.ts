/**
 * 生成页面 → 宿主的按键透传（2026-12-04）。
 *
 * 为什么需要：鼠标点进生成页面后，按键落在 iframe 文档里，宿主窗口根本收不到
 * （DOM 事件不跨文档冒泡）。表现就是「点着界面按 k / Esc / g 都没反应」。
 *
 * 契约：
 *   · Esc 一律上报（退出全屏 / 退出交互是明确意图，焦点在输入框里也一样）；
 *   · k / g 只在**非输入态**上报（输入框里那一个字母是用户在打字，不能抢）。
 */
import { describe, expect, it } from 'vitest'
import { buildUiBridge } from '../uiData'

describe('沙箱桥接：按键透传', () => {
  const script = buildUiBridge()

  it('只处理 Esc / k / g 三个键', () => {
    expect(script).toContain("e.key !== 'Escape'")
    expect(script).toContain("e.key !== 'k'")
    expect(script).toContain("e.key !== 'g'")
  })

  it('★ Esc 不受输入框限制（否则全屏退不出去）', () => {
    const escGuard = script.indexOf("e.key !== 'Escape'")
    const inputGuard = script.indexOf("tagName === 'INPUT'")
    expect(escGuard).toBeGreaterThan(-1)
    expect(inputGuard).toBeGreaterThan(escGuard)
  })

  it('上报消息带 host-key 类型，宿主按它转交组件', () => {
    expect(script).toContain("type: 'host-key'")
    expect(script).toContain('key: e.key')
  })

  /**
   * ★ Ctrl+K / Cmd+K 是生成页面自己的组合键（很多界面用它开命令面板）。
   * 透传必须只认**裸键**，否则会在页面里按 Ctrl+K 时把整块内容切成全屏。
   */
  it('★ 带修饰键的组合键不透传（不抢生成页面自己的 Ctrl+K / Cmd+G）', () => {
    expect(script).toContain('e.ctrlKey || e.metaKey || e.altKey')
    // 修饰键判断必须在「判断输入框」之前（组合键无论焦点在哪都不透传）
    const modGuard = script.indexOf('e.ctrlKey || e.metaKey || e.altKey')
    const tagGuard = script.indexOf("tagName === 'INPUT'")
    expect(modGuard).toBeGreaterThan(-1)
    expect(modGuard).toBeLessThan(tagGuard)
  })
})
