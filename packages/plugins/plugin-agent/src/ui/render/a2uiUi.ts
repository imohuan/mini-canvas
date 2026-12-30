/**
 * A2UI 外壳组件取件（`<plume-*>` 自定义元素用）。
 *
 * 两种运行环境：
 * 1. 有 CanvasProvider 的组件树内（画布/测试带宿主上下文）：
 *    按名走 `ui` 目录（`useUiComponent`），拿到的是默认主题包了
 *    `withComponentConfig` 与调试标记的那一份 —— 全局尺寸配置、换主题都生效。
 * 2. 沙箱 iframe（`a2uiRuntime.ts` 独立 IIFE 包，内联进 srcdoc）：
 *    iframe 里没有宿主、没有 CanvasProvider，也没有默认主题登记的 `ui` 目录，
 *    这几个外壳必须自带一份组件库才能渲染（见 `HtmlCardFrame.vue` / `vite.a2ui.ts`）。
 *
 * 这里是 A2UI 运行时里**唯一**直接引 `@plume-canvas/ui-kit` 的入口：
 * 只带这 9 个外壳真正用到的组件（不要整包引 SHADCN_COMPONENTS，否则 iframe 包会把
 * 全部组件族都打进去）。已在 `apps/web/src/__tests__/pluginUiKitImportGuard.test.ts`
 * 的最小例外表中登记。
 */
import { shallowRef, type Component, type Ref } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Slider,
  Switch,
} from '@plume-canvas/ui-kit'

export type A2UiComponentName =
  | 'Button'
  | 'Input'
  | 'Select'
  | 'SelectContent'
  | 'SelectItem'
  | 'SelectTrigger'
  | 'SelectValue'
  | 'Slider'
  | 'Switch'

/** 沙箱 iframe 运行时自带的组件（与 ui 目录登记名一致）。 */
const A2UI_FALLBACK_COMPONENTS: Record<A2UiComponentName, Component> = {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Slider,
  Switch,
}

/**
 * 按名取 A2UI 外壳要用的组件。
 *
 * 优先从 `ui` 目录取（返回响应式 Ref，主题热替换时跟着换）；
 * 挂载树外（iframe 自定义元素 / 无 Provider 的单测）时退回自带组件，不抛错。
 */
export function useA2UiComponent(name: A2UiComponentName): Ref<Component | undefined> {
  try {
    return useUiComponent(name) as Ref<Component | undefined>
  } catch {
    // 没有 CanvasProvider（或上下文里没有 ui 注册表）：iframe / 树外渲染走自带组件
    return shallowRef(A2UI_FALLBACK_COMPONENTS[name])
  }
}
