/**
 * 生成默认面板与内置生成模型预览的 UI 契约。
 *
 * 用户口径（2026-12-10）：这两个界面「标题、描述什么都没有，就提供一个下拉框」，
 * 完全看不懂。根因是参数区用了 `toolParamGroup` —— 只有一个普通下拉参数时它会
 * 走 `resolveInlineSoleSelect` 直接铺一个裸下拉，标题与说明都被吞掉。
 *
 * 这里钉住三件事：
 * 1. 预览的是**选中的那个模型**，不是清单里的第一个；
 * 2. 参数区用带标题和说明的参数面板，不再用会吞标题的那一件；
 * 3. 生成默认面板的模型列表只列当前类型，不和上面的类型切换重复表达。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  actionsForKind,
  builtinGenerationSpec,
  type GenerationActionView,
} from '../model/generationActions.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(HERE, '..')
const read = (rel: string): string => readFileSync(path.resolve(root, rel), 'utf8')

const ACTIONS: GenerationActionView[] = [
  {
    id: 'img-a',
    title: '豆包 Seedream 4.5',
    description: '豆包网页 UI 自动化生图：比例可选',
    group: 'web2api · 图片',
    providerIcon: '<svg></svg>',
    nodeTypes: ['image'],
    fields: [
      { key: 'ratio', label: '比例', description: '生成图片的宽高比', type: 'select', default: '1:1', options: [{ label: '1:1', value: '1:1' }] },
    ],
  },
  {
    id: 'video-a',
    title: '豆包 Seedance 2.0 Fast',
    description: '豆包网页 UI 自动化生视频：比例 / 时长 4-10 秒',
    group: 'web2api · 视频',
    nodeTypes: ['video'],
    fields: [
      { key: 'ratio', label: '比例', type: 'select', default: '16:9', options: [{ label: '16:9', value: '16:9' }] },
      { key: 'duration', label: '时长', type: 'number', default: 5, min: 4, max: 10 },
    ],
  },
  {
    id: 'any-a',
    title: '通用模型',
    nodeTypes: [],
    fields: [],
  },
]

describe('内置生成模型预览规格', () => {
  it('预览的是选中的那个动作：标题 / 描述 / 字段都来自它自己', () => {
    const spec = builtinGenerationSpec(ACTIONS[1])
    expect(spec.toolName).toBe('generation_create')
    expect(spec.title).toBe('豆包 Seedance 2.0 Fast')
    expect(spec.description).toBe('豆包网页 UI 自动化生视频：比例 / 时长 4-10 秒')
    expect(spec.fields?.map((f) => f.key)).toEqual(['ratio', 'duration'])
    expect(spec.fallbackJson).toBe(false)
  })

  it('换一个动作，预览跟着换（不再固定取清单里的第一个）', () => {
    const first = builtinGenerationSpec(ACTIONS[0])
    const second = builtinGenerationSpec(ACTIONS[1])
    expect(first.title).not.toBe(second.title)
    expect(first.fields?.map((f) => f.key)).toEqual(['ratio'])
  })

  it('没读到动作清单时给明确空态，不是空白卡', () => {
    const spec = builtinGenerationSpec(undefined)
    expect(spec.fields).toEqual([])
    expect(spec.fallbackJson).toBe(true)
    expect(spec.description).toBeTruthy()
  })
})

describe('按类型挑可选模型', () => {
  it('只给当前类型能用的动作；没声明 nodeTypes 的动作哪一类都能用', () => {
    expect(actionsForKind(ACTIONS, 'image').map((a) => a.id)).toEqual(['img-a', 'any-a'])
    expect(actionsForKind(ACTIONS, 'video').map((a) => a.id)).toEqual(['video-a', 'any-a'])
    expect(actionsForKind(ACTIONS, 'audio').map((a) => a.id)).toEqual(['any-a'])
  })
})

describe('A2UI 设置页：内置生成模型预览', () => {
  const page = read('ui/settings/A2UIToolsPage.vue')

  it('不再固定取 actions[0]', () => {
    expect(page).not.toContain('actions[0]')
  })

  it('用带标题和说明的参数面板，不再用会吞掉标题的那一件', () => {
    expect(page).toContain('toolParamGroupPanel')
    expect(page).not.toContain("useUiComponent('toolParamGroup')")
  })

  it('模型选择复用 ChoicePicker（卡片 / 分栏），并且能按模型切换', () => {
    expect(page).toContain('ChoicePicker')
    expect(page).toContain('builtinGenerationSpec')
    expect(page).toContain('builtinActionId')
  })
})

describe('生成默认面板', () => {
  const menu = read('ui/conversation/GenerationDefaultsMenu.vue')

  it('参数区用带标题和说明的参数面板，不再用会吞掉标题的那一件', () => {
    expect(menu).toContain('toolParamGroupPanel')
    expect(menu).not.toContain("useUiComponent('toolParamGroup')")
  })

  it('模型列表只列当前类型，不再和类型切换重复表达全部类型', () => {
    expect(menu).toContain('actionsForKind')
    expect(menu).not.toContain('KINDS.flatMap')
  })
})
