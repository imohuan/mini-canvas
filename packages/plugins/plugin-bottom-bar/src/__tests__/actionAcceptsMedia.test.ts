/**
 * 「模型收不收这种素材」（用户 2026-12-03）。
 *
 * 视频节点本身图片 / 视频 / 音频都能连，但有的模型只吃图片，有的收图片加视频、
 * 不收音频。以前前端不看 provider 的能力声明，拖进去照样能连，发出去才被上游拒绝。
 *
 * 三条规矩：动作没声明 accepts = 不限；声明了就只收列出来的；
 * 参考选择态与拖拽落点用同一套判定。
 */
import { describe, expect, it } from 'vitest'
import { actionAcceptsMedia, mediaUnsupportedHint } from '../slotKinds'
import { judgeSlotHover } from '../refSlotDrag'
import { acceptsWithAction, canReference, outputKindOf } from '../referenceMode'

describe('actionAcceptsMedia', () => {
  it('没声明就不限制', () => {
    expect(actionAcceptsMedia(undefined, 'video')).toBe(true)
    expect(actionAcceptsMedia([], 'audio')).toBe(true)
  })

  it('声明后只收列出来的类型', () => {
    expect(actionAcceptsMedia(['image', 'video'], 'image')).toBe(true)
    expect(actionAcceptsMedia(['image', 'video'], 'audio')).toBe(false)
  })

  it('提示说清是模型不支持，而不是操作错了', () => {
    expect(mediaUnsupportedHint('audio')).toContain('模型')
    expect(mediaUnsupportedHint('audio')).toContain('音频')
  })
})

describe('judgeSlotHover 带上模型能力', () => {
  it('格子收、模型不收 → 拦住并说明原因', () => {
    const verdict = judgeSlotHover({ kind: 'audio', media: 'audio', accepts: ['image', 'video'] })
    expect(verdict.ok).toBe(false)
    expect(verdict.hint).toContain('不支持')
  })

  it('格子收、模型也收 → 放行', () => {
    expect(judgeSlotHover({ kind: 'video', media: 'video', accepts: ['image', 'video'] }).ok).toBe(true)
  })

  it('没声明能力时仍按格子判', () => {
    expect(judgeSlotHover({ kind: 'image', media: 'image' }).ok).toBe(true)
    expect(judgeSlotHover({ kind: 'image', media: 'audio' }).ok).toBe(false)
  })
})

describe('参考选择态：节点类型与模型取交集', () => {
  const videoNode = { outputs: [{ contentType: 'video' }] }
  const videoOwner = { inputs: [{ acceptsTypes: ['image', 'video', 'audio'] }] }

  it('节点能连、模型不收 → 不能当参考', () => {
    expect(canReference(videoNode, videoOwner)).toBe(true)
    expect(acceptsWithAction(['image'], outputKindOf(videoNode))).toBe(false)
  })

  it('两边都收 → 能当参考', () => {
    expect(acceptsWithAction(['image', 'video'], outputKindOf(videoNode))).toBe(true)
  })

  it('模型没声明 → 只看节点类型', () => {
    expect(acceptsWithAction(undefined, outputKindOf(videoNode))).toBe(true)
  })
})
