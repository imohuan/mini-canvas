import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(HERE, '..')
const read = (rel: string): string => readFileSync(path.resolve(root, rel), 'utf8')

describe('A2UI 设置页与 HTML 桥', () => {
  it('设置页有独立的 A2UI 工具标签', () => {
    const page = read('ui/settings/AgentSettingsPage.vue')
    expect(page).toContain("key: 'a2ui'")
    expect(page).toContain('A2UIToolsPage')
    expect(page).toContain('A2UI 工具')
  })

  it('A2UI 保存前必须预览，HTML 只在 iframe 加载成功后允许保存', () => {
    const page = read('ui/settings/A2UIToolsPage.vue')
    expect(page).toContain('canSave')
    expect(page).toContain('previewReady')
    expect(page).toContain('<HtmlCardFrame')
    expect(page).toContain('@ready="previewReady = true"')
  })

  it('HTML 卡支持 values / setValues / ready，且仍不给 allow-same-origin', () => {
    const frame = read('ui/render/HtmlCardFrame.vue')
    expect(frame).toContain('setValues')
    expect(frame).toContain('canvas:card:set-values')
    expect(frame).toContain('canvas:card:ready')
    const sandbox = /sandbox="([^"]+)"/.exec(frame)?.[1] ?? ''
    expect(sandbox).toBe('allow-scripts allow-forms')
    expect(sandbox).not.toContain('allow-same-origin')
  })

  it('保存过的 A2UI 规格优先于 schema 自动表单', () => {
    const card = read('ui/conversation/A2UIConfirmation.vue')
    expect(card).toContain('props.approval.ui')
    expect(card).toContain('savedComponent')
    expect(card).toContain('savedHtml')
    expect(card).toContain('specMatchesSchema')
    expect(card).toContain('A2UI 已过期')
  })
})
