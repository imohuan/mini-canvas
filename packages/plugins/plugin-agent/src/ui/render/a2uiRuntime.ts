/**
 * 内联进 A2UI / render_ui iframe 的浏览器运行时。
 *
 * Vue 运行时、参数组件和**组件库外壳**都打进这一份 bundle；iframe 不需要同源 import，
 * 也不需要宿主预先提供 Vue 全局。
 *
 * 两类自定义元素：
 * - `<plume-tool-param-group>`：宿主参数面板的摘要按钮（点开由主页面弹面板）；
 * - `<plume-select>` / `<plume-slider>` / `<plume-switch>` / `<plume-input>` /
 *   `<plume-button>`：给模型用的组件库外壳 —— 模型生成的界面因此和内置工具
 *   用的是同一套组件、同一套主题变量（用户口径 2026-12-10）。
 */
import { defineCustomElement } from 'vue'
/*
 * 样式走 `a2uiRuntime.css`（Tailwind 入口），不是直接引 host.css：
 * 后者没有 `@import "tailwindcss"`，打包出来一个工具类都没有（详见该文件头）。
 */
import './a2uiRuntime.css'
import A2UIParamsElement from './A2UIParamsElement.vue'
import A2UIButtonElement from './A2UIButtonElement.vue'
import A2UIInputElement from './A2UIInputElement.vue'
import A2UISelectElement from './A2UISelectElement.vue'
import A2UISliderElement from './A2UISliderElement.vue'
import A2UISwitchElement from './A2UISwitchElement.vue'

/**
 * 标签名 → 组件。全部用 `shadowRoot: false`：
 * 样式要跟着宿主的 --ui-* 变量走，Shadow DOM 会把外部样式表挡在外面。
 */
const ELEMENTS: Record<string, Parameters<typeof defineCustomElement>[0]> = {
  'plume-tool-param-group': A2UIParamsElement,
  'plume-select': A2UISelectElement,
  'plume-slider': A2UISliderElement,
  'plume-switch': A2UISwitchElement,
  'plume-input': A2UIInputElement,
  'plume-button': A2UIButtonElement,
}

if (typeof customElements !== 'undefined') {
  for (const [tag, component] of Object.entries(ELEMENTS)) {
    if (customElements.get(tag)) continue
    customElements.define(tag, defineCustomElement(component, { shadowRoot: false }))
  }
}
