/**
 * @plume-canvas/plugin-theme-components —— 默认主题的**通用组件**半边（应用级常驻）。
 *
 * 只做与画布无关的事：
 * - 外观变量（圆角 / 字体 / 尺寸）交接给组件库
 * - 通用 UI 目录（Button / DropdownMenu / Toaster / mediaViewer …）
 * - 设置面板与设置菜单
 * - 全局通知服务
 *
 * 画布外观（节点壳 / 边 / 背景 / 节点工具栏）在 @plume-canvas/plugin-theme-canvas，
 * 两个包互不 import；启动默认值住在引擎 @plume-canvas/canvas-render。
 */
import type { InferConfig, PluginModule, PluginScope } from "@plume-canvas/plugin-sdk"
// 注意：这里不能 import "@plume-canvas/ui-kit/styles.css"。
// 那份 host.css 是给宿主 Tailwind 入口（apps/web/src/app.css）@import 编译的源码
// （@theme / @custom-variant / @source），宿主已经编译过一次；插件 UMD 没有 Tailwind 插件，
// 原样打进产物只会注入一堆未编译指令、重复且无层的规则。
// 主题变量：包加载即生效（:root 定义 --canvas-node-*），空状态等通用件也引这些变量。
import "@plume-canvas/canvas-render/styles/node-theme.css"
// 界面浮层层级：组件库只管组件本身，宿主/主题在这里统一决定 Dialog / 菜单 / 预览谁盖谁。
import "./styles/ui-layers.css"
// 全局滚动条观感（用户口径 2026-11-04：取消统一的滚动组件，改由主题统一定样式）。
import "./styles/scrollbars.css"
import { registerThemePreview } from "./themePreview"
import { registerThemeStudio } from "./components/theme-studio/register"
import SettingsSchemaField from "./components/settings/SettingsSchemaField.vue"
import PluginSettingsContent from "./components/settings/PluginSettingsContent.vue"
import { registerDefaultSettingsMenu } from "./components/settings/defaultMenu"
import { registerEventName } from "@plume-canvas/plugin-sdk"
import {
  PrecisionSlider,
  ToolParamField,
  ColorField,
  ColorSwatchPicker,
  NodeEmptyState,
  SlotDebugPopover,
} from "./components/ui"
import MediaViewer from "./components/ui/MediaViewer.vue"
import ToolParamGroup from "./components/ui/ToolParamGroup.vue"
import ToolParamGroupPanel from "./components/ui/ToolParamGroupPanel.vue"
import ToolOptionGrid from "./components/ui/ToolOptionGrid.vue"
import ToolRatioGrid from "./components/ui/ToolRatioGrid.vue"
import ToolParamSlider from "./components/ui/ToolParamSlider.vue"
import ToolParamMultiselect from "./components/ui/ToolParamMultiselect.vue"
import ToolParamHint from "./components/ui/ToolParamHint.vue"
import SlotDebugOverlay from "./components/ui/SlotDebugOverlay.vue"
import UiKitDebugOverlay from "./components/ui/UiKitDebugOverlay.vue"
import FeedbackHost from "./components/ui/FeedbackHost.vue"
import { SHADCN_COMPONENTS, withComponentConfig, withUiKitDebugMark } from "@plume-canvas/ui-kit"
import ShadcnSettingsRow from "./components/settings/ShadcnSettingsRow.vue"
import ShadcnSettingsSection from "./components/settings/ShadcnSettingsSection.vue"
import { UiToaster } from "@plume-canvas/ui-kit"
import { setStaticUiCatalog } from "@plume-canvas/canvas-render"
import { createFeedbackService, feedbackDebugSnapshot, setFeedbackService } from "@plume-canvas/canvas-render"
import { AppearanceConfig, DEFAULT_THEME_APPEARANCE } from "./config/appearanceConfig"
import { SETTINGS_NAV_ICON_NAMES } from "./components/settings/navIconTable"
import {
  applyThemeBridge,
  clearThemeBridge,
  toRadiusPx,
  toThemeBridgeInput,
  type ThemeBridgeInput,
} from "./theme/themeBridge"
import { createNotifyService } from "./notifyService"
import { setPendingNav } from "./components/settings/settings/pendingNav"
import { setSettingsUiCatalog } from "./composables/useUiComponentOutside"

// 设计文档 §7.4：emit 的事件名必须 registerEventName 登记，否则 dev 下 emit 时一条 warn。
registerEventName('settings:ui-close')
registerEventName('settings:ui-action')
registerEventName('settings:ui-open')

export const name = "theme-components"
/** 不依赖 doc：项目页也要用这些组件。 */
export const inject = [] as string[]
/** 本包的配置声明：外观形状 / 字体 / 尺寸 + 通用调试开关（默认值在本包内）。 */
export const Config = AppearanceConfig

/**
 * 发布 Provider 外可用的静态组件目录。
 *
 * 项目列表页 / 根通知宿主在根 Context 创建之前就要渲染首帧；那时
 * registryOf('ui') 还不存在，只能读这份模块级目录。宿主就绪后仍以 host ctx 为准。
 */
export function publishStaticUiCatalog(): void {
  setStaticUiCatalog({
    ...SHADCN_COMPONENTS,
    settingsRow: ShadcnSettingsRow,
    settingsSection: ShadcnSettingsSection,
    Toaster: UiToaster,
    feedbackHost: FeedbackHost,
    slotDebugOverlay: SlotDebugOverlay,
    uiKitDebugOverlay: UiKitDebugOverlay,
    mediaViewer: MediaViewer,
    toolParamGroupPanel: ToolParamGroupPanel,
  })
}

// 模块加载即发布一次：首帧渲染早于任何 apply。
publishStaticUiCatalog()

export interface ThemeComponentsConfig extends InferConfig<typeof Config> {}

export function apply(ctx: PluginScope, config?: ThemeComponentsConfig) {
  registerThemePreview(ctx as never)
  registerDefaultSettingsMenu(ctx.settingsMenu)
  // 颜色配方（模板 + 色签 + 实时预览）属于默认主题，跟着它常驻。
  registerThemeStudio(ctx as never)

  let appearance: ThemeBridgeInput = toThemeBridgeInput({
    themeRadius: config?.themeRadius ?? DEFAULT_THEME_APPEARANCE.themeRadius,
    themeFont: config?.themeFont ?? DEFAULT_THEME_APPEARANCE.themeFont,
    themeHeadingFont: config?.themeHeadingFont ?? DEFAULT_THEME_APPEARANCE.themeHeadingFont,
    themeSize: config?.themeSize ?? DEFAULT_THEME_APPEARANCE.themeSize,
  })
  // 旧存档里的 themeRadius 可能是 "large" / "none" 这类档位字符串。
  // 新 schema 是 number（滑块），这里先换成一个像素值再落库，
  // 否则设置页滑块会显示 8，而页面实际还是旧档位。
  const settingsStore = ctx.tryGet<{
    get(key: string): unknown
    set(key: string, value: string | number | boolean): boolean
  }>('settings')
  if (settingsStore && typeof settingsStore.get('themeRadius') !== 'number') {
    const raw = settingsStore.get('themeRadius')
    if (raw !== undefined) settingsStore.set('themeRadius', toRadiusPx(raw))
  }
  applyThemeBridge(appearance)
  // 设置面板在画布树外，字段控件要走同一份 ui 目录：这里把宿主目录接上，
  // 面板就能按名取到 settingsField / settingsRow 等件。
  setSettingsUiCatalog(ctx as unknown as { registryOf?: (kind: string) => unknown })
  // 组件库静态目录：项目页首帧（宿主 ctx 还没就绪）也按名取得到 Button / Toaster。
  publishStaticUiCatalog()
  const appearanceOff = ctx
    .tryGet<{ onChange(cb: (key: string, value: unknown) => void): { dispose(): void } }>('settings')
    ?.onChange((key, value) => {
      if (
        key !== 'themeRadius' &&
        key !== 'themeFont' &&
        key !== 'themeHeadingFont' &&
        key !== 'themeSize'
      )
        return
      appearance = toThemeBridgeInput({
        themeRadius: key === 'themeRadius' ? value : appearance.radius,
        themeFont: key === 'themeFont' ? value : appearance.font,
        themeHeadingFont: key === 'themeHeadingFont' ? value : appearance.heading,
        themeSize: key === 'themeSize' ? value : appearance.size,
      })
      applyThemeBridge(appearance)
    })
  ctx.effect(() => () => {
    appearanceOff?.dispose()
    clearThemeBridge()
    // 卸载 / 热重载时把模块级目录和调试引用一起清掉，避免旧组件句柄与旧 ctx 被继续持有
    setSettingsUiCatalog(undefined)
    setStaticUiCatalog(undefined)
    if (typeof window !== 'undefined') {
      const w = window as unknown as Record<string, unknown>
      delete w.__miniFeedback
      delete w.__miniFeedbackService
    }
  })

  const ui = ctx.registryOf<unknown>("ui")
  ctx.provide("notify", createNotifyService())
  // 统一确认 / 输入 / 告知：禁止各处再用浏览器原生 confirm / prompt / alert。
  // 服务只排一次（应用级常驻插件），面板由下面的 feedbackHost 取件渲染。
  const feedback = createFeedbackService()
  // 「打开设置面板并跳到某页」（更新通知「去更新」）：暂存目标 nav，面板挂载时消费。
  ctx.on('settings:ui-open', (payload?: { nav?: string }) => {
    if (payload?.nav) setPendingNav(payload.nav)
  })
  ctx.provide("feedback", feedback)
  setFeedbackService(feedback)
  ctx.effect(() => () => setFeedbackService(undefined))
  // 开发期排障：真机点按钮没反应时，先在控制台看这里 —— 是「没调用服务」还是「面板没画」。
  if (typeof window !== "undefined") {
    ;(window as unknown as Record<string, unknown>).__miniFeedback = () => feedbackDebugSnapshot()
    ;(window as unknown as Record<string, unknown>).__miniFeedbackService = feedback
  }
  ui.add("Toaster", UiToaster, { id: "default" })
  ui.add("feedbackHost", FeedbackHost, { id: "default" })
  ui.add("nodeEmptyState", NodeEmptyState, { id: "default" })
  ui.add("slotDebugPopover", SlotDebugPopover, { id: "default" })
  ui.add("mediaViewer", MediaViewer, { id: "default" })
  ui.add("slider", PrecisionSlider, { id: "default" })
  ui.add("toolParamField", ToolParamField, { id: "default" })
  ui.add("toolParamHint", ToolParamHint, { id: "default" })
  ui.add("toolParamGroup", ToolParamGroup, { id: "default" })
  ui.add("toolParamGroupPanel", ToolParamGroupPanel, { id: "default" })
  ui.add("toolParamGrid", ToolOptionGrid, { id: "default" })
  ui.add("toolParamRatio", ToolRatioGrid, { id: "default" })
  ui.add("toolParamSlider", ToolParamSlider, { id: "default" })
  ui.add("toolParamMultiselect", ToolParamMultiselect, { id: "default" })
  ui.add("color", ColorField, { id: "default" })
  ui.add("colorSwatchPicker", ColorSwatchPicker, { id: "default" })
  ui.add("settingsField", SettingsSchemaField, { id: "default" })
  ui.add("slotDebugOverlay", SlotDebugOverlay, { id: "default" })
  // 组件库使用标记（设置 → 调试 → 组件库使用标记）：外壳按名取，换主题时一起换。
  ui.add("uiKitDebugOverlay", UiKitDebugOverlay, { id: "default" })

  for (const [uiName, component] of Object.entries(SHADCN_COMPONENTS)) {
    const configured = withComponentConfig(component, uiName)
    const marked = withUiKitDebugMark(
      configured,
      "packages/plugins/plugin-theme-components/src/index.ts",
      uiName,
    )
    ui.add(uiName, marked, { id: "shadcn" })
  }
  ui.add("settingsRow", ShadcnSettingsRow, { id: "default" })
  ui.add("settingsSection", ShadcnSettingsSection, { id: "default" })
  const navIcons = ctx.registryOf<unknown>("settings/navIcon")
  for (const [group, icon] of SETTINGS_NAV_ICON_NAMES) {
    navIcons.add(group, icon, { id: "default" })
  }
  // 设置面板皮：settingsPanel 槽默认赢家。
  ctx.theme.register("settingsPanel", PluginSettingsContent, { id: "default", order: 0 })
}

export const themeComponentsPlugin: PluginModule = { name, inject, Config, apply }

/**
 * 通用 UI 组件出口（供其它插件复用，避免各节点面板自绘一套近似的参数控件）。
 *
 * 下拉 / 选择 / 提示不再从这里提供：它们统一使用 ui 目录里登记的
 * 分离件（DropdownMenu / Select / Tooltip），本主题不再维护第二套实现。
 */
export { PrecisionSlider, ToolParamField, ColorField, ColorSwatchPicker, NodeEmptyState } from "./components/ui"
export { MediaViewer } from "./components/ui"
export { themePreviewLayer, registerThemePreview } from "./themePreview"
export { ThemeStudio, registerThemeStudio, THEME_STUDIO_NAV_ID } from "./components/theme-studio/register"

