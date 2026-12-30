/**
 * A2UI 外壳组件取件（`<plume-*>` 自定义元素用）。
 *
 * 这 5 个自定义元素只运行在沙箱 iframe（`a2uiRuntime.ts` 独立 IIFE 包，内联进 srcdoc）：
 * iframe 里没有宿主、没有 CanvasProvider，也没有默认主题登记的 `ui` 目录，
 * 所以必须自带一份组件库才能渲染（见 `HtmlCardFrame.vue` / `vite.a2ui.ts`）。
 *
 * 这里是 A2UI 运行时里**唯一**直接引 `@plume-canvas/ui-kit` 的入口：
 * 只带这 9 个外壳真正用到的组件（不要整包引 SHADCN_COMPONENTS，否则 iframe 包会把
 * 全部组件族都打进去）。已在 `apps/web/src/__tests__/pluginUiKitImportGuard.test.ts`
 * 的最小例外表中登记。
 *
 * 注意：不要从 `@plume-canvas/canvas-render` 引 `useUiComponent` —— iframe 没有宿主上下文，
 * 而且会把 canvas-render 整包（CSS / VueFlow 等）打进 IIFE。
 */
import { shallowRef, type Component, type Ref } from 'vue'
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
 * 返回响应式 Ref 以保持模板与调用方写法不变；iframe 内始终使用自带组件。
 */
export function useA2UiComponent(name: A2UiComponentName): Ref<Component | undefined> {
  return shallowRef(A2UI_FALLBACK_COMPONENTS[name])
}
