/**
 * 预览页的主题应用逻辑：把面板上的选择写到**真实生效的位置**。
 *
 * 分两条路（和真实应用完全一样，所以预览页的结论可以直接照搬到插件里）：
 * - `kind: 'style'` → 写 CSS 变量（颜色 / 字体 / 圆角）。组件不用改，天然实时。
 * - `kind: 'config'` → 写 `componentConfig`（size / 箭头 / 间距 / 外推量 / 二级菜单间距）。
 *   这些 CSS 表达不了：size 由注册薄层注入，其余由组件读响应式配置。
 */
import { onBeforeUnmount, watchEffect, type Ref } from 'vue'
import { resolveThemeVars, type ThemeSelection } from './colors'
import { RADIUS_PX_MAX, RADIUS_PX_MIN, findFont, loadFont } from './fonts'
import {
  setComponentConfig,
  resetComponentConfig,
  type ComponentConfig,
  type ComponentSize,
} from '../componentConfig'

export interface PreviewThemeConfig extends ThemeSelection {
  /** 正文字体 id（FONT_OPTIONS 里的 id） */
  font: string
  /** 标题字体 id；`inherit` = 跟随正文 */
  heading: string
  /** 圆角像素值（0–24，滑块直接给数字） */
  radius: number
  /** 带 size prop 的组件的默认档 */
  size: ComponentSize
  /** 浮层是否画箭头 */
  arrowVisible: boolean
  /** 浮层与触发器的可见间距（px） */
  gap: number
  /** 在 gap 之外再推出去的量（px，累加） */
  offset: number
  /** 二级菜单与父菜单的可见间距（px） */
  subGap: number
}

/** 上一轮写在 `<html>` 上的内联变量（换主题前先摘干净，避免旧键残留）。 */
let writtenVars: string[] = []

/** 把配置应用到文档：变量 + 组件配置一次写全。 */
export function applyThemePreview(
  config: PreviewThemeConfig,
  dark: boolean,
  root?: HTMLElement,
): void {
  const el = root ?? (typeof document === 'undefined' ? undefined : document.documentElement)
  if (el) {
    const vars = resolveThemeVars(config)
    const scheme = dark ? vars.dark : vars.light

    for (const name of writtenVars) el.style.removeProperty(name)
    writtenVars = []
    for (const [name, value] of Object.entries(scheme)) {
      el.style.setProperty(`--${name}`, value)
      writtenVars.push(`--${name}`)
    }

    const body = findFont(config.font)
    loadFont(body)
    el.style.setProperty('--font-body', `'${body.family}', ${body.fallback}`)
    writtenVars.push('--font-body')

    if (config.heading === 'inherit') {
      el.style.setProperty('--font-heading-font', 'var(--font-body)')
    } else {
      const heading = findFont(config.heading)
      loadFont(heading)
      el.style.setProperty('--font-heading-font', `'${heading.family}', ${heading.fallback}`)
    }
    writtenVars.push('--font-heading-font')

    // 一个数字对应所有圆角出口：控件、浮层、面板都用同一个像素值，
    // 不再按 1.5 / 2 倍放大（用户口径 2026-12-05：UI 的圆角必须一致）。
    const radius = `${Math.min(RADIUS_PX_MAX, Math.max(RADIUS_PX_MIN, config.radius))}px`
    for (const name of ['--radius', '--radius-control', '--radius-open', '--radius-panel']) {
      el.style.setProperty(name, radius)
      writtenVars.push(name)
    }
  }

  const patch: Partial<ComponentConfig> = {
    size: config.size,
    arrowVisible: config.arrowVisible,
    gap: config.gap,
    offset: config.offset,
    subGap: config.subGap,
  }
  setComponentConfig(patch)
}

/** 预览页用：配置一变就重新应用；卸载时把变量与组件配置一起还原。 */
export function useThemePreview(
  config: Ref<PreviewThemeConfig>,
  dark: Ref<boolean>,
): void {
  watchEffect(() => applyThemePreview(config.value, dark.value))

  onBeforeUnmount(() => {
    if (typeof document !== 'undefined') {
      for (const name of writtenVars) document.documentElement.style.removeProperty(name)
    }
    writtenVars = []
    resetComponentConfig()
  })
}

