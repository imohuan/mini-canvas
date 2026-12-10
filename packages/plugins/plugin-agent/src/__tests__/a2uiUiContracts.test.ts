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
    expect(page).not.toContain("key: 'defaults'")
    expect(page).not.toContain('GenerationDefaultsPage')
  })

  /**
   * 「AI 翻译文案」开关（用户口径 2026-12-10）。
   *
   * 「HTML 整页」是绝对要 AI 的；不勾它的时候界面直接用 MCP 的 inputSchema，
   * 全是给 AI 看的英文，所以另外给一个开关，仍然可以让 AI 把文案翻成中文。
   */
  it('设置页有独立的「AI 翻译文案」开关，只在不勾 HTML 整页时出现', () => {
    const page = read('ui/settings/A2UIToolsPage.vue')
    expect(page).toContain('AI 翻译文案')
    // 开关只在组件模式出现
    expect(page).toMatch(/v-if="mode === 'component'"[\s\S]{0,200}AI 翻译文案/)
    // 开着就走模型；关着就按 schema 直接生成
    expect(page).toContain('localize: true')
    expect(page).toMatch(/usesModel\s*=\s*mode\.value === 'html' \|\| localize\.value/)
    // 路由把开关传下去
    expect(page).toContain('localize.value')
  })

  it('后台按开关决定是否让模型翻译文案，翻译失败要报错', () => {
    const route = read('server/routes/a2ui.ts')
    expect(route).toContain('localize')
    expect(route).toContain('localizePrompt')
    expect(route).toContain('localizeComponentSpec')
    // 开关关着就不碰模型
    expect(route).toContain('if (!localize)')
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
    expect(sandbox).toBe('allow-scripts')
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

  /**
   * 生成的 HTML 必须能用宿主的组件库，而不是原生控件（用户口径 2026-12-10）。
   *
   * 以前模型只知道自己写 <select> / <input type="range">，画出来的界面和宿主
   * 主题完全不匹配。现在 iframe 里注册了组件库外壳，模型写标签就行。
   */
  it('iframe 里注册组件库外壳：下拉 / 滑块 / 开关 / 输入 / 按钮', () => {
    const runtime = read('ui/render/a2uiRuntime.ts')
    for (const tag of ['plume-select', 'plume-slider', 'plume-switch', 'plume-input', 'plume-button']) {
      expect(runtime, '运行时没有注册 ' + tag).toContain(tag)
    }
    // 样式要跟宿主的 --ui-* 走：Shadow DOM 会把外部样式表挡在外面
    expect(runtime).toContain('shadowRoot: false')

    const select = read('ui/render/A2UISelectElement.vue')
    expect(select).toContain('SelectTrigger')
    expect(select).toContain('setValues')
    const slider = read('ui/render/A2UISliderElement.vue')
    expect(slider).toContain('Slider')
    expect(slider).toContain('setValues')
  })

  /**
   * `<plume-button>` 的文字必须落在按钮**里面**（用户口径 2026-12-10 实测）。
   *
   * 自定义元素在 `shadowRoot: false` 下，Vue 不会把宿主的子节点投影进 `<slot>`，
   * 文字会留在宿主里、排在按钮外面。所以外壳要自己把子节点搬进组件库按钮本体，
   * 并且宿主必须在 `onMounted` 里取 —— MutationObserver 回调里 `getCurrentInstance()`
   * 是 null，搬运函数会直接 return。
   */
  it('plume-button 自己把子节点搬进按钮本体，宿主在 onMounted 里取', () => {
    const button = read('ui/render/A2UIButtonElement.vue')
    // 模板里不能靠 <slot />：文字会留在宿主里、落在按钮外面（注释里提到它是允许的）
    const template = button.slice(button.indexOf('<template>'))
    expect(template, '模板里不能再写 <slot />').not.toContain('<slot')
    expect(button).toContain('projectChildren')
    expect(button).toContain("querySelector(':scope > [data-slot=\"button\"]')")
    // 宿主要在 onMounted 里捕获，MutationObserver 回调里取不到实例
    expect(button).toMatch(/onMounted\(\(\) => \{[\s\S]{0,200}getCurrentInstance\(\)\?\.ce/)
    expect(button).toContain('MutationObserver')
  })

  /**
   * 外壳要有真样式：运行时必须走**带 Tailwind 入口**的那份 CSS。
   *
   * 以前直接 `import '@plume-canvas/ui-kit/styles.css'`，而 host.css 里没有
   * `@import "tailwindcss"` —— 打包出来的 CSS 一个工具类都没有（实测 `.h-8` /
   * `.bg-popover` / `.flex` 全缺），组件库外壳在卡片里就是一堆裸控件。
   */
  it('运行时样式走 Tailwind 入口，组件库外壳不是裸控件', () => {
    const runtime = read('ui/render/a2uiRuntime.ts')
    expect(runtime).toContain('./a2uiRuntime.css')
    expect(runtime).not.toContain("import '@plume-canvas/ui-kit/styles.css'")

    const css = read('ui/render/a2uiRuntime.css')
    // 必须自己开 Tailwind 入口
    expect(css).toMatch(/@import\s+"tailwindcss"/)
    // 仍然要引组件库的语义色映射（--ui-* → shadcn token）
    expect(css).toContain('@plume-canvas/ui-kit/styles.css')
    // 关掉自动扫描并显式登记源码，否则工具类不会被生成
    expect(css).toContain('source(none)')
    expect(css).toContain('libs/ui-kit/src')
    // dark 变体由本入口自己声明（host.css 明确要求宿主入口提供）
    expect(css).toContain('@custom-variant dark')
  })

  it('宿主把主题变量同步进 iframe，页面不写死颜色', () => {
    const frame = read('ui/render/HtmlCardFrame.vue')
    expect(frame).toContain('readHostTheme')
    expect(frame).toContain('--ui-ink')
    expect(frame).toContain('--ui-panel')
    // 组件库自己会读的几档也要同步，否则掉进浅色兜底（圆角 / 字体 / 聚焦环）
    expect(frame).toContain('--plume-radius')
    expect(frame).toContain('--plume-font-body')
    expect(frame).toContain('--ui-accent-ring')
    // 桥接脚本要真的把变量写到 iframe 的根上
    expect(frame).toContain('applyTheme')
    expect(frame).toContain("classList.add('dark')")
    // 宿主换主题要重发，不能只发一次
    expect(frame).toContain('onHostThemeChange')
  })

  it('生成提示词要求用组件库标签、禁止原生控件', () => {
    const route = read('server/routes/a2ui.ts')
    expect(route).toContain('plume-select')
    expect(route).toContain('plume-slider')
    expect(route).toContain('plume-switch')
    expect(route).toContain('禁止')
    expect(route).toContain('var(--ui-ink)')
    // 不能再让模型自由发挥原生下拉
    expect(route).toMatch(/禁止[\s\S]{0,200}<select>/)
  })

  it('保存过的 A2UI 规格优先于 schema 自动表单', () => {
    const card = read('ui/conversation/A2UIConfirmation.vue')
    expect(card).toContain('props.approval.ui')
    expect(card).toContain('savedComponent')
    expect(card).toContain('savedHtml')
    expect(card).toContain(':params=')
    const choicePicker = read('ui/conversation/ChoicePicker.vue')
    expect(choicePicker).toContain("view?: 'card' | 'split'")
    expect(card).toContain('specMatchesSchema')
    expect(card).toContain('A2UI 已过期')
  })

  /**
   * 参数要直接铺在卡片里、模型只读、价格在按钮里、参考图可增删（用户口径 2026-12-11）。
   */
  it('审批卡：参数用面板直铺、模型只读、价格在按钮内、参考图可增删', () => {
    const card = read('ui/conversation/A2UIConfirmation.vue')
    // 参数不再套「参数」二级下拉，直接用面板本体铺在卡片里
    expect(card).toContain("useUiComponent('toolParamGroupPanel')")
    expect(card).toContain('<ToolParamPanel')
    expect(card).not.toContain('<ToolParamGroup')
    // 模型只读：不再有模型下拉（ChoicePicker 入口已移除）
    expect(card).not.toContain('<ChoicePicker')
    expect(card).toContain('ac-a2ui-model-readonly')
    // 价格移到确认按钮文字右侧
    expect(card).toMatch(/<Button[^>]*@click="confirm"[\s\S]{0,400}ac-a2ui-price/)
    // 参考图卡片：点卡片全屏预览；右上角 hover 关闭（删除）、右下角 hover 替换
    expect(card).toContain('ac-a2ui-ref-thumb')
    expect(card).toContain('@click="previewRef(item)"')
    expect(card).toContain('ac-a2ui-ref-close')
    expect(card).toContain('@click.stop="removeRef(item)"')
    expect(card).toContain('ac-a2ui-ref-replace')
    expect(card).toContain('@click.stop="openReplace(item)"')
    // 不再保留三个文字按钮那一排
    expect(card).not.toContain('ac-a2ui-ref-actions')
    expect(card).not.toContain('ac-a2ui-ref-btn')
    // 临时上传只改这次请求，不建节点不连线
    expect(card).toContain('/resources?name=')
    expect(card).toContain('<MediaViewer')
    // 提交时把增删写回 MCP 参数
    expect(card).toContain('referenceResources')
    expect(card).toContain('excludeReferenceNodeIds')
  })

  /**
   * 参数面板铺进审批卡时不能被压成 0 高（用户 2026-12-11 实测：字段一个都没渲染）。
   *
   * 面板本体是给浮层设计的，直接放进普通文档流会被 flex 压没高度，
   * 这里用 :deep 让它跟内容走、超过上限再滚动。
   */
  it('审批卡里参数面板不被压成 0 高', () => {
    const card = read('ui/conversation/A2UIConfirmation.vue')
    // 面板改成块级布局，绕开 ScrollArea 的 flex 高度链
    expect(card).toMatch(/\.ac-a2ui :deep\(\.tpg-panel\)[\s\S]{0,120}display:\s*block/)
    expect(card).toMatch(/\.ac-a2ui :deep\(\.tpg-scroll\)[\s\S]{0,200}max-height:\s*min\(/)
    expect(card).toMatch(/\.ac-a2ui :deep\(\.tpg-scroll\)[\s\S]{0,240}overflow:\s*auto/)
    expect(card).toMatch(/scroll-area-viewport['"][^}]*display:\s*block/)
  })
})
