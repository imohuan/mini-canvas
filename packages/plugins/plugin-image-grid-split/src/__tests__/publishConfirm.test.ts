/**
 * 发布前必须先弹项目确认框（用户口径 2026-11-06）。
 *
 * 以前发布会直接写节点；这里锁两件事：
 * 1. 两种发布入口都有确认文案，标题能区分；
 * 2. 文案里给出会新增多少内容，用户能判断这次动作的规模。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { publishConfirmText } from '../publishConfirm'

describe('publishConfirmText', () => {
  it('发送到画布：标题、按钮、数量都对', () => {
    const opts = publishConfirmText('canvas', 9)
    expect(opts.title).toBe('发送到画布')
    expect(opts.confirmText).toBe('发送')
    expect(opts.cancelText).toBe('取消')
    expect(opts.description).toContain('9 个内容')
    expect(opts.description).toContain('分组')
  })

  it('创建分镜组：标题与说明不同，仍然带数量', () => {
    const opts = publishConfirmText('storyboard', 4)
    expect(opts.title).toBe('创建分镜组')
    expect(opts.confirmText).toBe('创建')
    expect(opts.description).toContain('4 个内容')
    expect(opts.description).toContain('拖拽排序')
  })
})

describe('GridSplitPanel：服务缺失时不能静默吞掉点击', () => {
  const src = readFileSync(new URL('../GridSplitPanel.vue', import.meta.url), 'utf-8')

  it('没有 feedback 服务时直接继续（不再用 feedback?.confirm 返回 undefined 卡死）', () => {
    expect(src).not.toContain('feedback?.confirm')
    expect(src).toContain('if (feedback)')
  })

  it('publishDepsOf 为 null 时有用户可见提示', () => {
    const block = src.slice(src.indexOf('const deps = publishDepsOf(ctx)'), src.indexOf('const ids ='))
    expect(block).toMatch(/notify\(/)
  })
})
