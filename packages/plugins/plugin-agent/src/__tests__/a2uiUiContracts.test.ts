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
    expect(page).toContain("key: 'defaults'")
    expect(page).toContain('GenerationDefaultsPage')
    expect(page).toContain('生成默认')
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
    expect(frame).toContain('canvas:card:open-params')
    expect(frame).toContain('canvas:card:close-params')
    expect(frame).toContain('toolParamGroupPanel')
    expect(frame).toContain("virtual:a2ui-runtime")
    expect(frame).toContain('A2UI_RUNTIME')
    const sandbox = /sandbox="([^"]+)"/.exec(frame)?.[1] ?? ''
    expect(sandbox).toBe('allow-scripts allow-forms')
    expect(sandbox).not.toContain('allow-same-origin')
  })

  it('iframe 内注册可复用的参数组件，自动接上下文并回写 values', () => {
    const runtime = read('ui/render/a2uiRuntime.ts')
    expect(runtime).toContain('defineCustomElement')
    expect(runtime).toContain('shadowRoot: false')
    expect(runtime).toContain('plume-tool-param-group')
    const params = read('ui/render/A2UIParamsElement.vue')
    expect(params).toContain('openParams?.')
    expect(params).toContain('closeParams?.')
    expect(params).not.toContain('shadowRoot')
    const panel = read('../../plugin-theme-components/src/components/ui/ToolParamGroupPanel.vue')
    expect(panel).toContain('ToolParamField')
    expect(panel).toContain('tpg-scroll')
    const config = read('../vite.a2ui.ts')
    expect(config).toContain('virtual:a2ui-runtime')
    expect(config).toContain('cached ??')
  })

  it('保存过的 A2UI 规格优先于 schema 自动表单', () => {
    const card = read('ui/conversation/A2UIConfirmation.vue')
    expect(card).toContain('props.approval.ui')
    expect(card).toContain('savedComponent')
    expect(card).toContain('savedHtml')
    expect(card).toContain(':params=')
    expect(card).toContain('pickerView')
    expect(card).toContain('588px')
    expect(card).toContain('collision-padding')
    expect(card).toContain('@update:view')
    const choicePicker = read('ui/conversation/ChoicePicker.vue')
    expect(choicePicker).toContain("view?: 'card' | 'split'")
    expect(card).toContain('specMatchesSchema')
    expect(card).toContain('A2UI 已过期')
  })
})
