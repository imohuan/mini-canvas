/**
 * HTML 卡片必须由页面自己报 ready（用户口径 2026-12-09）。
 *
 * iframe 的 load 只代表文档下载完，脚本报错 / 页面没调 api.ready() 也会触发。
 * 保存 A2UI 和确认审批都必须等页面真实就绪，否则坏界面也能被存下来。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const frame = readFileSync(path.resolve(HERE, '../ui/render/HtmlCardFrame.vue'), 'utf8')

describe('HTML 卡片的 ready 握手', () => {
  it('只认页面发来的 canvas:card:ready', () => {
    expect(frame).toContain("d?.type === 'canvas:card:ready'")
  })

  it('iframe load 不再冒充 ready', () => {
    const start = frame.indexOf('function onFrameLoad')
    expect(start).toBeGreaterThan(-1)
    const end = frame.indexOf('\n}', start)
    expect(frame.slice(start, end)).not.toContain("emit('ready')")
  })

  it('消息带实例令牌，卡片导航到外网页后不能再收到参数', () => {
    expect(frame).toContain("if (d?.token !== nonce) return")
    expect(frame).toContain('pendingLoad = false')
    expect(frame).not.toContain('allow-forms')
  })

  it('Esc 只关参数浮层，不连带关闭外层弹窗', () => {
    expect(frame).toContain('onOverlayKeydown, true')
    expect(frame).toContain('ev.stopImmediatePropagation()')
  })
})
