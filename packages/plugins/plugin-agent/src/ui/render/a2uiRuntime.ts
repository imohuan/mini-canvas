/**
 * 内联进 A2UI / render_ui iframe 的浏览器运行时。
 *
 * Vue 运行时和参数组件都打进这一份 bundle；iframe 不需要同源 import，
 * 也不需要宿主预先提供 Vue 全局。
 */
import { defineCustomElement } from 'vue'
import '@plume-canvas/ui-kit/styles.css'
import A2UIParamsElement from './A2UIParamsElement.vue'

const TAG = 'plume-tool-param-group'

if (typeof customElements !== 'undefined' && !customElements.get(TAG)) {
  customElements.define(TAG, defineCustomElement(A2UIParamsElement, { shadowRoot: false }))
}
