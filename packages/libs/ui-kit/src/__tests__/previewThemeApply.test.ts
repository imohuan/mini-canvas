/**
 * 预览页配置必须真的落到「生效的位置」。
 *
 * 用户口径：顶部改了一项，下面组件却纹丝不动 = 这个配置没用。
 * 实测踩到过两次：
 * 1. 预览页直接 import 组件，绕过了 `withComponentConfig`，改尺寸页面没反应；
 * 2. 圆角只写 `--radius`，而 Tailwind 的 `rounded-*` 在构建期就写死了，改变量无效。
 *
 * 这里守住「配置 → 生效路径」的接线，不测浏览器像素（那部分在 Chrome 里目验）。
 */
import { describe, expect, it, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  BUTTON_ICON_SIZE_BY_COMPONENT_SIZE,
  DEFAULT_COMPONENT_CONFIG,
  componentConfig,
  resetComponentConfig,
} from '../componentConfig'
import { applyThemePreview, type PreviewThemeConfig } from '../theme/useThemePreview'

const here = path.dirname(fileURLToPath(import.meta.url))
const srcRoot = path.resolve(here, '..')

const baseConfig: PreviewThemeConfig = {
  baseColor: 'neutral',
  theme: 'neutral',
  font: 'inter',
  heading: 'inherit',
  radius: 8,
  size: 'default',
  arrowVisible: false,
  gap: 8,
  offset: 0,
  subGap: 8,
}

/** 假 style 容器：只记 setProperty / removeProperty。 */
function fakeRoot() {
  const map = new Map<string, string>()
  return {
    el: {
      style: {
        setProperty: (name: string, value: string) => void map.set(name, value),
        removeProperty: (name: string) => void map.delete(name),
      },
    } as unknown as HTMLElement,
    map,
  }
}

beforeEach(() => resetComponentConfig())

describe('预览页配置落到生效位置', () => {
  it('行为类配置（尺寸 / 箭头 / 间距 / 偏移 / 二级菜单间距）写进 componentConfig', () => {
    applyThemePreview(
      { ...baseConfig, size: 'lg', arrowVisible: true, gap: 16, offset: 4, subGap: 20 },
      false,
    )
    expect(componentConfig.size).toBe('lg')
    expect(componentConfig.arrowVisible).toBe(true)
    expect(componentConfig.gap).toBe(16)
    expect(componentConfig.offset).toBe(4)
    expect(componentConfig.subGap).toBe(20)
  })

  it('样式类配置（颜色 / 字体 / 圆角）写成 CSS 变量', () => {
    const { el, map } = fakeRoot()
    applyThemePreview({ ...baseConfig, theme: 'violet', font: 'roboto' }, false, el)
    expect(map.get('--primary')).toBeTruthy()
    expect(map.get('--font-body')).toContain('Roboto')
    // 标题「跟随正文」写的是 var 引用，正文换了标题一起换
    expect(map.get('--font-heading-font')).toBe('var(--font-body)')
    // 圆角是自由像素值：8 就写 8px，控件 / 浮层 / 面板四个出口同值
    expect(map.get('--radius')).toBe('8px')
    expect(map.get('--radius-control')).toBe('8px')
    expect(map.get('--radius-open')).toBe('8px')
    expect(map.get('--radius-panel')).toBe('8px')
  })

  it('切暗色会换成暗色那一套变量，而不是继续写亮色', () => {
    const light = fakeRoot()
    const dark = fakeRoot()
    applyThemePreview(baseConfig, false, light.el)
    applyThemePreview(baseConfig, true, dark.el)
    expect(light.map.get('--background')).not.toBe(dark.map.get('--background'))
  })

  it('旧值会被摘掉：从 16px 切回 4px 不会留下上一条 --radius', () => {
    const { el, map } = fakeRoot()
    applyThemePreview({ ...baseConfig, radius: 16 }, false, el)
    expect(map.get('--radius')).toBe('16px')
    applyThemePreview({ ...baseConfig, radius: 4 }, false, el)
    expect(map.get('--radius')).toBe('4px')
  })
})

describe('预览页的接线（静态检查）', () => {
  it('预览卡片从 previewKit 取组件，而不是直接 import components/ui', () => {
    // 卡片墙在 ComponentShowcase，入口 App.vue 只剩一行。
    const app = readFileSync(path.join(srcRoot, 'theme/ComponentShowcase.vue'), 'utf-8')
    // 直接 import '@/components/ui/...' 就绕过了 size 注入薄层
    expect(app).not.toMatch(/from '@\/components\/ui\//)
    expect(app).toMatch(/from '\.\.\/previewKit'/)
  })

  it('previewKit 对每个导出都套了 withComponentConfig', () => {
    const kit = readFileSync(path.join(srcRoot, 'previewKit.ts'), 'utf-8')
    expect(kit).toMatch(/withComponentConfig/)
    expect(kit).toMatch(/configure\(buttonModule, 'Button'\)/)
  })

  it('预览页的每个 .vue（含配置条 / 字体下拉 / 取色器）都不直接 import 组件', () => {
    /*
     * 用户口径 2026-11-04：改「控件尺寸」时，顶部配置条自己的按钮却不跟着变。
     * 原因就是这些文件直接 import 组件，绕过了注入 size 的薄层。
     * 这里把所有预览用到的 .vue 都扫一遍，防止再漏。
     */
    const files = [
      'App.vue',
      'theme/ThemeConfigBar.vue',
      'theme/FontSelect.vue',
      'components/color-picker/ColorPicker.vue',
      'components/color-picker/ColorPickerSelect.vue',
    ]
    for (const rel of files) {
      const source = readFileSync(path.join(srcRoot, rel), 'utf-8')
      expect(source, rel + ' 必须走 @/previewKit 或底层 reka-ui').not.toMatch(
        /from '@\/components\/(ui|color-picker)\//,
      )
    }
  })

  it('预览页不写死 size 档位（否则调用点会盖掉全局尺寸）', () => {
    for (const rel of ['App.vue', 'theme/ThemeConfigBar.vue', 'theme/FontSelect.vue']) {
      const source = readFileSync(path.join(srcRoot, rel), 'utf-8')
      // 允许 size="icon-sm" 这类图标按钮；只禁 sm / default / lg 三档
      expect(source, rel).not.toMatch(/size="(sm|default|lg)"/)
    }
  })

  it('预览样式直接读 --radius，不依赖构建期写死的 rounded-* 工具类', () => {
    const css = readFileSync(path.join(srcRoot, 'assets', 'index.css'), 'utf-8')
    expect(css).toContain('border-radius: var(--plume-control-radius)')
    // 滑块给多少就是多少：卡片 / 弹窗 / 浮层不再单独封顶
    expect(css).not.toContain('min(var(--plume-control-radius)')
  })

  it('按钮 / 输入框 / 下拉直接读同一档圆角，不再按倍率放大', () => {
    const css = readFileSync(path.join(srcRoot, 'assets', 'index.css'), 'utf-8')
    // 用户口径 2026-12-05：顶部选「小（4px）」时，按钮 / 输入框 / 卡片都应真的是 4px，
    // 不能再被 2.6 倍放大成 10.4px。真实应用一直是原值，两边必须同义。
    expect(css).toMatch(/--plume-control-radius:\s*var\(/)
    expect(css).toContain('border-radius: var(--plume-control-radius)')
    expect(css).not.toMatch(/border-radius:\s*calc\(var\(--radius/)
  })

  it('真实应用与预览页都把页签和数字框圆角接到同一个 token', () => {
    const preview = readFileSync(path.join(srcRoot, 'assets', 'index.css'), 'utf-8')
    const host = readFileSync(path.join(srcRoot, 'styles', 'host.css'), 'utf-8')
    for (const css of [preview, host]) {
      expect(css).toContain('[data-slot=\'tabs-list\']')
      expect(css).toContain('[data-slot=\'checkbox\']')
      expect(css).toContain('[data-slot=\'decrement\']')
      expect(css).toContain('[data-slot=\'increment\']')
      expect(css).toContain('var(--plume-control-radius)')
    }
  })

  it('圆角是 0–24px 滑块，不再使用固定档位', () => {
    const bar = readFileSync(path.join(srcRoot, 'theme/ThemeConfigBar.vue'), 'utf-8')
    expect(bar).toContain('<Slider')
    expect(bar).toContain('RADIUS_PX_MIN')
    expect(bar).toContain('RADIUS_PX_MAX')
    expect(bar).not.toContain('RADIUS_OPTIONS')
    expect(bar).not.toContain('RadiusPreview')
  })

  it('浮层组件案例按组件名逐项列出（不是一张配色表）', () => {
    // 用户口径 2026-11-04：浮层不要挤在一个「案例盒」里，各自成卡片
    const select = readFileSync(path.join(srcRoot, 'theme/cards/SelectCard.vue'), 'utf-8')
    const floating = readFileSync(path.join(srcRoot, 'theme/cards/FloatingCard.vue'), 'utf-8')
    const feedback = readFileSync(path.join(srcRoot, 'theme/cards/FeedbackCard.vue'), 'utf-8')
    expect(select).toContain('DropdownMenu')
    for (const name of ['Popover', 'Tooltip', 'Dialog']) {
      expect(floating, name).toContain(name)
    }
    for (const name of ['Notify', 'Message']) {
      expect(feedback, name).toContain(name)
    }
    // 之前那个「浮层配色」面板已删除
    expect(() => readFileSync(path.join(srcRoot, 'theme/SurfaceColors.vue'))).toThrow()
  })

  it('Select 提供嵌入 / 分离 / 滚动 / 二级四种写法', () => {
    const showcase = readFileSync(path.join(srcRoot, 'theme/cards/SelectCard.vue'), 'utf-8')
    // 嵌入：显式 item-aligned；分离：显式 popper
    expect(showcase).toMatch(/position="item-aligned"/)
    expect(showcase).toMatch(/position="popper"/)
    expect(showcase).toMatch(/max-h-56/)
    expect(showcase).toMatch(/SelectGroup/)
  })

  it('「生成参数」卡片有前缀图标与多状态按钮；预览页不再放多行文本', () => {
    const app = readFileSync(path.join(srcRoot, 'theme/cards/GenerateCard.vue'), 'utf-8')
    // 1. 反向提示词带前缀图标（图标 + 左内边距）
    expect(app).toMatch(/BanIcon/)
    expect(app).toMatch(/class="pl-9"/)
    // 2. 加载 / 禁用 / 图标按钮都有
    expect(app).toMatch(/animate-spin/)
    expect(app).toMatch(/生成中/)
    const basics = readFileSync(path.join(srcRoot, 'theme/cards/BasicsCard.vue'), 'utf-8')
    expect(basics).not.toMatch(/size="icon-sm"/)
    expect(basics).toContain('BUTTON_ICON_SIZE_BY_COMPONENT_SIZE[componentConfig.size]')
    expect(basics).toContain(':size="iconButtonSize"')
    // 3. 用户口径 2026-11-04：两张卡片里的多行文本都删掉（Textarea 自带 resize-none，拖不动）
    for (const card of ['GenerateCard.vue', 'BasicsCard.vue']) {
      expect(readFileSync(path.join(srcRoot, 'theme/cards', card), 'utf-8'), card).not.toContain('Textarea')
    }
  })

  it('Tabs 单独成卡，旧的「左右两栏」标题不再出现', () => {
    const app = readFileSync(path.join(srcRoot, 'theme/ComponentShowcase.vue'), 'utf-8')
    expect(app).not.toContain('其余组件')
    expect(app).not.toContain('覆盖范围')
    const tabs = readFileSync(path.join(srcRoot, 'theme/cards/TabsCard.vue'), 'utf-8')
    expect(tabs).toMatch(/<Tabs v-model="active"/)
  })

  it('卡片墙：三列各自堆叠，没有整宽横条卡片', () => {
    const app = readFileSync(path.join(srcRoot, 'theme/ComponentShowcase.vue'), 'utf-8')
    // 只看模板里的 class，注释里提到旧做法不算
    expect(app).not.toMatch(/class="[^"]*max-w-6xl/)
    // 用户口径：要 shadcn blocks 那种卡片墙 —— 多列 + 卡片各自高度
    expect(app).toMatch(/lg:grid-cols-3/)
    // 每列是一个竖向 flex 堆叠，卡片才不会被同行拉高
    expect(app).toMatch(/flex flex-col gap-4/)
    // 不允许再出现横跨整行的卡片
    expect(app).not.toMatch(/col-span-full/)
    for (const card of ['GenerateCard', 'BasicsCard', 'TabsCard', 'SelectCard', 'FloatingCard', 'FeedbackCard']) {
      expect(app, card).toContain(`<${card} />`)
    }
  })

  it('默认配置没被预览页偷偷改掉', () => {
    expect(DEFAULT_COMPONENT_CONFIG.gap).toBe(8)
    expect(DEFAULT_COMPONENT_CONFIG.arrowVisible).toBe(false)
  })
})

/**
 * 「同一档位下，各类控件高度必须一致」。
 *
 * 用户口径 2026-11-04：按钮、输入框、下拉、页签排在一行时要齐平。
 * 之前各写各的（Button h-8/9/10、Input 写死 h-9、TabsList 写死 h-9、NumberField 写死 h-9），
 * 全局改尺寸时只有按钮变，其它原地不动。
 *
 * 这里做静态检查：每类控件的五档高度都来自同一张表，不允许再写死单档。
 */
describe('尺寸档位一致性', () => {
  const read = (rel: string) => readFileSync(path.join(srcRoot, rel), 'utf-8')

  it('图标按钮的五档尺寸与普通按钮一一对应', () => {
    expect(BUTTON_ICON_SIZE_BY_COMPONENT_SIZE).toEqual({
      '2xs': 'icon-2xs',
      'xs': 'icon-xs',
      'sm': 'icon-sm',
      'default': 'icon',
      'lg': 'icon-lg',
    })
  })

  it('Button 的五档高度是 6 / 7 / 8 / 9 / 10', () => {
    const src = read('components/ui/button/index.ts')
    expect(src).toMatch(/'2xs':\s*'h-6/)
    expect(src).toMatch(/'xs':\s*'h-7/)
    expect(src).toMatch(/'icon-xs':\s*'size-7/)
    expect(src).toMatch(/'sm':\s*'h-8/)
    expect(src).toMatch(/'default':\s*'h-9/)
    expect(src).toMatch(/'lg':\s*'h-10/)
  })

  it('数字输入框走 cva 变体，五档与 Button 对齐', () => {
    const src = read('components/ui/number-field/index.ts')
    expect(src).toMatch(/'2xs':\s*'h-6/)
    expect(src).toMatch(/'xs':\s*'h-7/)
    expect(src).toMatch(/sm:\s*'h-8/)
    expect(src).toMatch(/default:\s*'h-9/)
    expect(src).toMatch(/lg:\s*'h-10/)
    // 子件必须真的用上变体，否则等于没接
    expect(read('components/ui/number-field/NumberFieldInput.vue')).toMatch(
      /numberFieldInputVariants\(\{ size: props\.size \}\)/,
    )
  })

  it('极小 / 小档也保持 14px，控件变小后文字不会显得过小', () => {
    const button = read('components/ui/button/index.ts')
    expect(button).toMatch(/'2xs':\s*'h-6[^']*text-sm/)
    expect(button).toMatch(/'xs':\s*'h-7[^']*text-sm/)

    const input = read('components/ui/input/Input.vue')
    expect(input).toMatch(/'2xs':\s*'h-6[^']*text-sm/)
    expect(input).toMatch(/'xs':\s*'h-7[^']*text-sm/)

    expect(read('components/ui/select/SelectTrigger.vue')).toMatch(
      /data-\[size=2xs\]:text-sm/,
    )
    expect(read('components/ui/tabs/TabsTrigger.vue')).toMatch(
      /group-data-\[size=2xs\]\/tabs-list:text-sm/,
    )
  })

  it('菜单项 / Slider 也声明 size，菜单项五档高度和字号一起变', () => {
    const menuSize = read('components/ui/menuItemSize.ts')
    for (const height of ['min-h-6', 'min-h-7', 'min-h-8', 'min-h-9', 'min-h-10']) {
      expect(menuSize, height).toContain(height)
    }
    expect(menuSize).toContain('text-sm')

    const itemFiles = [
      'components/ui/select/SelectItem.vue',
      'components/ui/dropdown-menu/DropdownMenuItem.vue',
      'components/ui/dropdown-menu/DropdownMenuRadioItem.vue',
      'components/ui/dropdown-menu/DropdownMenuCheckboxItem.vue',
      'components/ui/dropdown-menu/DropdownMenuSubTrigger.vue',
      'components/ui/context-menu/ContextMenuItem.vue',
      'components/ui/command/CommandItem.vue',
    ]
    for (const file of itemFiles) {
      const source = read(file)
      expect(source, file).toMatch(/size\?:\s*MenuItemSize/)
      expect(source, file).toContain('menuItemSizeVariants({ size: props.size })')
      expect(source, file).toContain(':data-size="props.size"')
    }

    const slider = read('components/ui/slider/Slider.vue')
    expect(slider).toMatch(/size\?:\s*'2xs'\s*\|\s*'xs'\s*\|\s*'sm'\s*\|\s*'default'\s*\|\s*'lg'/)
    expect(slider).toContain('trackSizeClass[props.size]')
    expect(slider).toContain('thumbSizeClass[props.size]')
    expect(slider).toContain(':data-size="props.size"')
  })

  it('下拉触发器与页签列表也有 lg 档（不能只到 default）', () => {
    expect(read('components/ui/select/SelectTrigger.vue')).toMatch(/data-\[size=lg\]:h-10/)
    const tabs = read('components/ui/tabs/index.ts')
    expect(tabs).toContain("'sm': 'group-data-horizontal/tabs:h-8")
    expect(tabs).toContain("'lg': 'group-data-horizontal/tabs:h-10")
    expect(tabs).toContain("'2xs': 'group-data-horizontal/tabs:h-6")
    expect(tabs).toContain("'xs': 'group-data-horizontal/tabs:h-7")
  })

  it('页签列表不再写死 group-data-horizontal/tabs:h-9', () => {
    const tabs = read('components/ui/tabs/index.ts')
    // 只允许在 size 变体里出现 default 档，基础串里不能有固定高度
    const base = tabs.slice(tabs.indexOf('cva('), tabs.indexOf('variants:'))
    expect(base).not.toMatch(/h-9/)
  })

  it('单选项用的是 Button（自身带 size 变体），不再写死 h-9', () => {
    const bar = read('theme/ThemeConfigBar.vue')
    const chip = bar.slice(bar.indexOf('const CHOICE_CHIP'), bar.indexOf('function chipClass'))
    expect(chip).not.toMatch(/\\bh-9\\b/)
  })
})
