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
import { createModelIconService } from '../ui/render/modelIconService.js'
import {
  actionsForKind,
  builtinGenerationSpec,
  choiceItemsFromActions,
  normalizeActionIcon,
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

  it('模型选择是下拉菜单（不常驻在页面里），并且能按模型切换', () => {
    expect(page).toContain('ChoicePicker')
    expect(page).toContain('builtinGenerationSpec')
    expect(page).toContain('builtinActionId')
    // 用户口径 2026-12-10：模型做成下拉菜单，不是直接摆在当前页面
    expect(page).toContain('builtinPickerOpen')
    expect(page).toContain('DropdownMenuContent')
    expect(page).not.toContain('ap-a2ui-preview-body')
    expect(page).not.toContain('ap-a2ui-picker')
  })

  it('预览的可视化 UI 占满整行宽度', () => {
    const card = /\.ap-a2ui-card \{([^}]*)\}/.exec(page)?.[1] ?? ''
    expect(card, '找不到 .ap-a2ui-card 规则').not.toBe('')
    expect(card).toMatch(/width:\s*100%/)
  })

  it('类型切换用组件库 Tabs，不再自绘胶囊', () => {
    expect(page).toContain('TabsTrigger')
    expect(page).not.toContain('ap-a2ui-kind')
  })

  it('只留图片 / 视频 / 音频（文本用的就是当前会话模型）', () => {
    expect(page).not.toMatch(/key:\s*'text',\s*label:\s*'文本'/)
  })
})

describe('生成默认面板', () => {
  const menu = read('ui/conversation/GenerationDefaultsMenu.vue')
  const dialog = read('ui/conversation/GenerationDefaultsDialog.vue')
  const composer = read('ui/conversation/AgentComposer.vue')

  it('面板就是模型选择组件本身，不再自绘头部 / 类型 pills / 当前模型卡', () => {
    expect(menu).toContain('ChoicePicker')
    // 用户口径 2026-12-10：红框那一坨是我自绘的，和主题不匹配又臃肿
    expect(menu).not.toContain('ac-defaults-tab')
    expect(menu).not.toContain('ac-defaults-current')
    expect(menu).not.toContain('ac-panel-lede')
    expect(menu).not.toContain('ac-defaults-trigger')
  })

  it('模型列表只列当前类型，默认分栏', () => {
    expect(menu).toContain('actionsForKind')
    expect(menu).not.toContain('KINDS.flatMap')
    expect(menu).toContain("ref<'card' | 'split'>('split')")
  })

  it('只留图片 / 视频 / 音频，文本不再出现', () => {
    expect(menu).toMatch(/key:\s*'image'/)
    expect(menu).toMatch(/key:\s*'video'/)
    expect(menu).toMatch(/key:\s*'audio'/)
    expect(menu).not.toMatch(/key:\s*'text'/)
  })

  it('选中模型后把参数交给对话框（面板自己不保存）', () => {
    expect(menu).toContain("emit('pick'")
    expect(menu).not.toContain('saveGenerationDefaults')
  })

  it('参数对话框用带标题和说明的参数面板，并负责保存', () => {
    expect(dialog).toContain('toolParamGroupPanel')
    expect(dialog).not.toContain("useUiComponent('toolParamGroup')")
    expect(dialog).toContain('saveGenerationDefaults')
  })

  /**
   * 保存成功 = 弹窗直接关掉（用户口径 2026-12-10）。
   *
   * 以前保存后只显示一行「已保存」并把弹窗留着，用户得再点一次「关闭」才走。
   */
  it('保存成功后直接关闭对话框，不再留着「已保存」', () => {
    const save = dialog.slice(dialog.indexOf('async function save'), dialog.indexOf('</script>'))
    expect(save, '找不到 save()').toContain('saveGenerationDefaults')
    // 保存成功后关掉
    expect(save).toContain("emit('update:open', false)")
    // 不再有「已保存」提示状态
    expect(dialog).not.toContain('ac-defaults-saved')
    expect(dialog).not.toContain("const saved = ref")
  })

  it('对话框渲染在下拉菜单外面（菜单一关子树就被卸载）', () => {
    expect(composer).toContain('<GenerationDefaultsDialog')
    const menuClose = composer.indexOf('</DropdownMenuContent>', composer.indexOf('<GenerationDefaultsMenu'))
    const dialogAt = composer.indexOf('<GenerationDefaultsDialog')
    expect(menuClose, '找不到生成默认菜单的收尾').toBeGreaterThan(-1)
    expect(dialogAt, '对话框必须排在菜单收尾之后').toBeGreaterThan(menuClose)
  })
})

describe('动作图标归一化', () => {
  it('base64 图片转成 <img>，不再当文字吐出来', () => {
    const icon = normalizeActionIcon('data:image/png;base64,iVBORw0KGgo=')
    expect(icon).toContain('<img src="data:image/png;base64,iVBORw0KGgo="')
  })

  it('SVG 原样保留', () => {
    expect(normalizeActionIcon('<svg viewBox="0 0 24 24"><rect /></svg>')).toBe(
      '<svg viewBox="0 0 24 24"><rect /></svg>',
    )
  })

  it('图标名（doubao / seedance）不渲染成文字，交给面板按平台回落', () => {
    expect(normalizeActionIcon('doubao')).toBeUndefined()
    expect(normalizeActionIcon('seedance')).toBeUndefined()
  })

  it('空值与带脚本的 SVG 不给', () => {
    expect(normalizeActionIcon(undefined)).toBeUndefined()
    expect(normalizeActionIcon('   ')).toBeUndefined()
    expect(normalizeActionIcon('<svg onload="x()"></svg>')).toBeUndefined()
  })

  /**
   * 动作清单**不再**塞 provider 的通用图标（用户口径 2026-12-11）。
   *
   * provider 给的是「web2api」这类渠道字母块，不是模型品牌图标；塞进列表会把
   * 面板按标题认出来的豆包 / Dola 品牌盖掉（左栏是品牌、右栏全是字母块）。
   * 现在一律交给面板按标题认平台。
   */
  it('条目不带 provider 图标，交给面板按标题认平台', () => {
    const items = choiceItemsFromActions([
      { id: 'a', title: '豆包 Seedream 4.5', fields: [], providerIcon: 'data:image/png;base64,iVBORw0KGgo=' },
      { id: 'b', title: 'Dola Seedream 5.0 Pro', fields: [], providerIcon: '<svg></svg>' },
    ])
    expect(items[0]?.svg).toBeUndefined()
    expect(items[1]?.svg).toBeUndefined()
  })
})

/**
 * 列表图标必须认得出平台（用户口径 2026-12-11）。
 *
 * 底栏模型选择能显示品牌图标、设置页与输入框却全是占位图，
 * 根因是 ChoicePicker 只用 detectPlatform（认 modelId），认不出人写的中文标题。
 */
describe('模型列表图标：按标题认平台', () => {
  const icons = createModelIconService()

  it('中文标题能认出对应平台', () => {
    expect(icons.platformOfName('豆包 Seedream 4.5')).toBe('doubao')
    expect(icons.platformOfName('Dola Seedream 5.0 Pro')).toBe('dola')
    expect(icons.platformOfName('GPT Image 2.6 Flare')).toBe('openai')
  })

  it('ChoicePicker 用标题认平台，认不出才退到 modelId 规则', () => {
    const picker = read('ui/conversation/ChoicePicker.vue')
    expect(picker).toContain('platformOfName(item.title)')
    // 认不出的 'custom' 不能直接当结果，要继续试 detectPlatform
    expect(picker).toMatch(/byName\s*!==\s*'custom'/)
  })

  it('提供自定义图标插槽，调用方可自己渲染', () => {
    const picker = read('ui/conversation/ChoicePicker.vue')
    expect(picker).toContain('<slot name="icon"')
    expect(picker).toContain(':item="item"')
  })
})
