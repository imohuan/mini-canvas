import { defineConfig } from 'vitepress'
import { withMermaid } from 'vitepress-plugin-mermaid'
import fs from 'node:fs'
import path from 'node:path'

// ============================================================================
// 侧边栏（每个分类一棵树；同一棵树被该分类下所有 URL 前缀共享）。
// 规则：全部展开（collapsed: false）、名称 2~10 字、不换行。
// ============================================================================

// 站点根路径：GitHub Pages 项目页部署在 /<仓库名>/ 子路径下，CI 用 DOCS_BASE 注入。
// 本地开发与默认构建不设该变量，base 仍是 /，行为不变。
const siteBase = process.env.DOCS_BASE || '/'

// —— 使用指南（/guide/）：面向使用者的产品文档 ——
const guideSidebar = [
  {
    text: '上手',
    collapsed: false,
    items: [
      { text: '使用指南', link: '/guide/' },
      { text: '项目介绍', link: '/guide/overview' },
      { text: '安装与启动', link: '/guide/install' },
    ],
  },
  {
    text: '画布工作台',
    collapsed: false,
    items: [
      { text: '项目与资产', link: '/guide/projects' },
      { text: '画布操作', link: '/guide/canvas' },
      { text: '节点说明', link: '/guide/nodes' },
      { text: '生成与任务', link: '/guide/generation' },
    ],
  },
  {
    text: '智能与扩展',
    collapsed: false,
    items: [
      { text: 'Agent 对话', link: '/guide/agent' },
      { text: '插件管理', link: '/guide/plugins' },
      { text: '设置面板', link: '/guide/settings' },
      { text: '云端与登录', link: '/guide/cloud' },
    ],
  },
]

// —— 开发文档（/start/ 与 /intro/）：开发者入门路线 ——
const devStartSidebar = [
  {
    text: '入门',
    collapsed: false,
    items: [
      { text: '开发文档', link: '/start/' },
      { text: '本地开发环境', link: '/start/dev-setup' },
      { text: '★ 极简实战', link: '/start/quickstart-fullstack' },
    ],
  },
  {
    text: '核心概念',
    collapsed: false,
    items: [
      { text: '概念导览', link: '/intro/' },
      { text: '应用与画布', link: '/intro/app-and-canvas' },
      { text: '三层分工', link: '/intro/three-layers' },
      { text: '七个原语', link: '/intro/plugin-system' },
      { text: '注册场', link: '/intro/registries' },
      { text: '生命周期', link: '/intro/lifecycle' },
    ],
  },
]

// —— 各层深入（/kernel/、/canvas-data/、/canvas-render/、/theme/）——
const internalsSidebar = [
  {
    text: '内核 kernel',
    collapsed: false,
    items: [
      { text: '内核总览', link: '/kernel/' },
      { text: '服务注入', link: '/kernel/services' },
      { text: '事件', link: '/kernel/events' },
      { text: '配置', link: '/kernel/config' },
      { text: '作用域', link: '/kernel/scope' },
      { text: 'Fiber', link: '/kernel/fiber' },
      { text: '依赖拓扑', link: '/kernel/topo' },
      { text: '能力层', link: '/kernel/capability-layer' },
      { text: '模型工具', link: '/kernel/model-tool' },
    ],
  },
  {
    text: '数据层 canvas-data',
    collapsed: false,
    items: [
      { text: '数据层总览', link: '/canvas-data/' },
      { text: '连接校验', link: '/canvas-data/connection' },
      { text: '节点类型', link: '/canvas-data/node-types' },
      { text: '上游与执行顺序', link: '/canvas-data/upstream' },
      { text: '存储适配', link: '/canvas-data/storage' },
    ],
  },
  {
    text: '渲染层 canvas-render',
    collapsed: false,
    items: [
      { text: '渲染层总览', link: '/canvas-render/' },
      { text: '创建宿主', link: '/canvas-render/create-host' },
      { text: '画布宿主', link: '/canvas-render/canvas-host' },
      { text: '渲染上下文', link: '/canvas-render/render-context' },
      { text: '设置与槽', link: '/canvas-render/settings-slot-host' },
      { text: 'VueFlow 桥', link: '/canvas-render/vueflow-bridge' },
      { text: 'Demo', link: '/canvas-render/demo' },
      { text: '交互状态', link: '/canvas-render/interaction-state' },
      { text: '层级 z-index', link: '/canvas-render/z-index' },
    ],
  },
  {
    text: '主题与配色',
    collapsed: false,
    items: [
      { text: '主题总览', link: '/theme/' },
      { text: '主题色板', link: '/theme/palette' },
      { text: '颜色与预览', link: '/theme/preview' },
    ],
  },
]

// —— 后台 cloud-server（/cloud-server/）：运维与后台插件 ——
const cloudServerSidebar = [
  {
    text: '后台概览',
    collapsed: false,
    items: [
      { text: '后台总览', link: '/cloud-server/' },
      { text: '快速上手', link: '/cloud-server/quickstart' },
      { text: '部署到 Railway', link: '/cloud-server/deploy-railway' },
      { text: '管理鉴权', link: '/cloud-server/admin-auth' },
      { text: '平台配置', link: '/cloud-server/provider-settings' },
      { text: '内置服务', link: '/cloud-server/builtin-services' },
    ],
  },
  {
    text: '后台插件',
    collapsed: false,
    items: [
      { text: '后台插件系统', link: '/cloud-server/server-plugins' },
      { text: '热装热卸', link: '/cloud-server/hot-load' },
    ],
  },
]

const examplesSidebar = [
  {
    text: '示例',
    collapsed: false,
    items: [
      { text: '示例首页', link: '/examples/' },
      { text: '速查表', link: '/examples/recipe-map' },
      { text: '01 最小节点', link: '/examples/01-first-node' },
      { text: '02 叠加 UI', link: '/examples/02-ui-slot' },
      { text: '03 命令快捷键', link: '/examples/03-command-shortcut' },
      { text: '04 配置面板', link: '/examples/04-config-panel' },
      { text: '05 提供服务', link: '/examples/05-provide-service' },
      { text: '06 生成工具', link: '/examples/06-register-tool' },
      { text: '07 底栏动作', link: '/examples/07-bottom-bar' },
      { text: '08 浏览器事件', link: '/examples/08-file-drop' },
      { text: '09 状态栏按钮', link: '/examples/09-node-toolbar' },
      { text: '10 项目页面板', link: '/examples/10-projects-panel' },
    ],
  },
]

/**
 * 「插件解析」侧边栏：**自动生成**，不手写。
 *
 * 为什么自动生成：当前仓库已解析 5 个插件（bottom-bar / clipboard / context-menu / node-text / node-ui），
 * 每个插件一页总览 + 若干子页（/plugins/parsed/<插件>/<子页>）。以后每加一个解析目录
 * 就自动多一组，不用改这里；漏了就是"孤儿页"，audit 会报。
 *
 * 契约（各解析页必须遵守，见 plugins/parsed/index.md）：
 *   apps/docs/plugins/parsed/<插件目录>/index.md   ← 该插件的总览页（组名取它的 H1）
 *   apps/docs/plugins/parsed/<插件目录>/<子页>.md   ← 各类能力一页（子页名取该页 H1）
 * 页面 H1 就是侧边栏显示名 —— 改标题只改页面，不用动这里。
 */
function readParsedSidebar(): Array<{ text: string; collapsed: boolean; items: Array<{ text: string; link: string }> }> {
  const parsedRoot = path.resolve(__dirname, '../plugins/parsed')
  if (!fs.existsSync(parsedRoot)) return []
  // 子页顺序：总览先，其余按这张表排序（表里没有的排最后，按文件名字典序）
  const ORDER = [
    'service', 'node-type', 'tools', 'theme-slots', 'commands', 'shortcuts',
    'bottom-bar', 'appliers', 'ui-components', 'slots', 'events', 'server', 'config',
  ]
  const LABEL: Record<string, string> = {
    index: '总览',
    service: '服务',
    'node-type': '节点类型',
    tools: '工具',
    'theme-slots': '主题槽',
    commands: '命令',
    shortcuts: '快捷键',
    'bottom-bar': '底栏动作',
    appliers: '写入器',
    'ui-components': 'ui 组件',
    slots: 'UI 插槽',
    events: '事件',
    server: '后台半',
    config: '设置项',
  }
  /** 取某 md 的第一个 H1 当显示名（去掉尾部锚点符号）；取不到就回落 LABEL / 文件名 */
  const headingOf = (file: string): string => {
    const raw = fs.readFileSync(file, 'utf8')
    const m = raw.match(/^#\s+(.+)$/m)
    const title = m ? m[1].replace(/\s*#+\s*$/, '').trim() : ''
    return title
  }
  const groups: Array<{ text: string; collapsed: boolean; items: Array<{ text: string; link: string }> }> = []
  for (const dirName of fs.readdirSync(parsedRoot).sort()) {
    const dir = path.join(parsedRoot, dirName)
    if (!fs.statSync(dir).isDirectory()) continue
    const indexFile = path.join(dir, 'index.md')
    if (!fs.existsSync(indexFile)) continue // 没有总览页的目录不算（避免半成品进侧边栏）
    const base = '/plugins/parsed/' + dirName
    const items: Array<{ text: string; link: string }> = [{ text: '总览', link: base + '/' }]
    const subs = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'index.md')
    subs.sort((a, b) => {
      const ka = a.replace(/\.md$/, '')
      const kb = b.replace(/\.md$/, '')
      const ia = ORDER.indexOf(ka)
      const ib = ORDER.indexOf(kb)
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || ka.localeCompare(kb)
    })
    for (const f of subs) {
      const key = f.replace(/\.md$/, '')
      const file = path.join(dir, f)
      // 显示名优先级：页面 H1（作者自己定的标题）→ 固定表 → 文件名
      const heading = headingOf(file)
      items.push({ text: heading || LABEL[key] || key, link: base + '/' + key })
    }
    groups.push({ text: headingOf(indexFile) || dirName, collapsed: false, items })
  }
  return groups
}

const parsedSidebar = readParsedSidebar()

const pluginsSidebar = [
  {
    text: '插件总览',
    collapsed: false,
    items: [
      { text: '插件总览', link: '/plugins/' },
      { text: '活快照', link: '/plugins/live' },
      { text: '插件解析', link: '/plugins/parsed/' },
    ],
  },
  {
    text: '核心插件',
    collapsed: false,
    items: [
      { text: '默认主题', link: '/plugins/theme-canvas' },
      { text: '默认组件库', link: '/plugins/theme-components' },
      { text: 'UI 开发', link: '/plugins/ui-development' },
      { text: '热重载', link: '/plugins/hot-reload' },
      { text: '音频分轨与翻译', link: '/plugins/seed-audio-tools' },
    ],
  },
  {
    text: '前后端对接',
    collapsed: false,
    items: [
      { text: '桥接总览', link: '/plugins/bridge-overview' },
      { text: 'Agent 插件', link: '/plugins/agent' },
      { text: 'Agent A2UI', link: '/plugins/agent-a2ui' },
      { text: 'Agent 技能库', link: '/plugins/agent-skills' },
      { text: 'Cloud 客户端', link: '/plugins/cloud-client' },
    ],
  },
  {
    text: '默认主题组件',
    collapsed: false,
    items: [
      { text: '节点壳', link: '/plugins/theme-components/base-node' },
      { text: '连线', link: '/plugins/theme-components/custom-edge' },
      { text: '拖线临时线', link: '/plugins/theme-components/connection-line' },
      { text: '画布背景', link: '/plugins/theme-components/default-background' },
      { text: '设置面板', link: '/plugins/theme-components/plugin-settings-content' },
      { text: '下拉浮层', link: '/plugins/theme-components/dropdown' },
      { text: '气泡提示', link: '/plugins/theme-components/tooltip' },
      { text: '下拉选择器', link: '/plugins/theme-components/select' },
      { text: '全屏预览', link: '/plugins/theme-components/media-viewer' },
      { text: '节点加载态', link: '/plugins/theme-components/node-loading-state' },
      { text: '精细滑块', link: '/plugins/theme-components/precision-slider' },
      { text: '取色器', link: '/plugins/theme-components/color-field' },
      { text: '取色面板', link: '/plugins/theme-components/color-swatch-picker' },
      { text: '参数控件', link: '/plugins/theme-components/tool-param-field' },
      { text: '参数说明', link: '/plugins/theme-components/tool-param-hint' },
      { text: '参数组', link: '/plugins/theme-components/tool-param-group' },
      { text: '选项网格', link: '/plugins/theme-components/tool-option-grid' },
      { text: '比例网格', link: '/plugins/theme-components/tool-ratio-grid' },
      { text: '参数滑块', link: '/plugins/theme-components/tool-param-slider' },
      { text: '浮动端口', link: '/plugins/theme-components/moving-handle' },
    ],
  },
]

const apiSidebar = [
  {
    text: 'API 参考',
    collapsed: false,
    items: [
      { text: 'API 总览', link: '/api/' },
      { text: '上下文 ctx', link: '/api/ctx' },
      { text: '注册场', link: '/api/registry' },
      { text: '自省 surface', link: '/api/self-inspect' },
    ],
  },
  {
    text: '前端服务',
    collapsed: false,
    items: [
      { text: '服务索引', link: '/api/services/' },
      { text: '服务与场现状', link: '/api/services/map' },
      { text: 'doc 数据', link: '/api/services/doc' },
      { text: 'save 存储', link: '/api/services/save' },
      { text: 'selection', link: '/api/services/selection' },
      { text: 'slots 槽', link: '/api/services/slots' },
      { text: 'settings 配置', link: '/api/services/settings' },
      { text: 'resources', link: '/api/services/resources' },
      { text: 'view 视口', link: '/api/services/view' },
      { text: 'canvas 动作', link: '/api/services/canvas' },
      { text: 'nodeToolbar', link: '/api/services/node-toolbar' },
      { text: 'tools 工具', link: '/api/services/tools' },
    ],
  },
  {
    text: '后端能力',
    collapsed: false,
    items: [
      { text: '后端总览', link: '/api/server/' },
      { text: 'routes 接口', link: '/api/server/routes' },
      { text: 'store 存储', link: '/api/server/store' },
      { text: 'jobs 定时', link: '/api/server/jobs' },
      { text: 'mcp 工具', link: '/api/server/mcp' },
      { text: 'agent 中间件', link: '/api/server/agent' },
    ],
  },
]

// ============================================================================
export default withMermaid(defineConfig({
  // mermaid 图（流程文档大量使用）：插件会就地渲染 ```mermaid 代码块
  mermaid: {
    // 深浅色都跟随站点主题
    theme: 'default',
    themeVariables: { fontSize: '13px' },
  },
  // mermaid 及其 CJS 依赖需要预打包，否则 dev 下会报 "does not provide an export named 'default'"
  vite: {
    optimizeDeps: {
      include: ['mermaid', 'dayjs', 'dayjs/plugin/customParseFormat.js'],
    },
  },
  base: siteBase,
  lang: 'zh-CN',
  title: 'Plume 羽画',
  description: 'Plume 羽画：可堆叠插件的画布应用，文档含使用指南 · 入门 · 示例 · 插件 · API 参考',
  cleanUrls: true,
  lastUpdated: true,
  // 浏览器标签图标：与 apps/web 用同一套（源文件在 apps/web/public/）。
  // head 里的静态链接不会被自动加 base，需要自己拼。
  head: [
    ['link', { rel: 'icon', href: siteBase + 'favicon.ico', sizes: 'any' }],
    ['link', { rel: 'icon', type: 'image/png', sizes: '32x32', href: siteBase + 'favicon-32.png' }],
    ['link', { rel: 'icon', type: 'image/png', sizes: '192x192', href: siteBase + 'icon-192.png' }],
    ['link', { rel: 'apple-touch-icon', sizes: '180x180', href: siteBase + 'apple-touch-icon.png' }],
  ],
  themeConfig: {
    outline: { level: [2, 3], label: '本页目录' },
    // 右上角：五个平级分类；activeMatch 用正则覆盖整个分区（含子目录）
    nav: [
      { text: '使用指南', link: '/guide/', activeMatch: '^/guide/' },
      {
        text: '开发文档',
        link: '/start/',
        activeMatch: '^/(start|intro|kernel|canvas-data|canvas-render|theme)/',
      },
      { text: '示例', link: '/examples/', activeMatch: '^/examples/' },
      { text: '插件', link: '/plugins/', activeMatch: '^/plugins/' },
      { text: 'API', link: '/api/', activeMatch: '^/api/' },
    ],
    // 同一棵树对象被多个前缀共享 → 分类内任何页面左侧都显示整棵树
    sidebar: {
      '/guide/': guideSidebar,
      '/start/': devStartSidebar,
      '/intro/': devStartSidebar,
      '/kernel/': internalsSidebar,
      '/canvas-data/': internalsSidebar,
      '/canvas-render/': internalsSidebar,
      '/theme/': internalsSidebar,
      '/cloud-server/': cloudServerSidebar,
      '/examples/': examplesSidebar,
      // /plugins/ 一棵树：插件那几页 + 每个解析插件的自动分组
      '/plugins/': [...pluginsSidebar, ...parsedSidebar],
      '/api/': apiSidebar,
    },
    search: { provider: 'local' },
    docFooter: { prev: '上一页', next: '下一页' },
    darkModeSwitchLabel: '主题',
    lightModeSwitchTitle: '切换到浅色',
    darkModeSwitchTitle: '切换到深色',
    sidebarMenuLabel: '菜单',
    returnToTopLabel: '回到顶部',
    outlineTitle: '本页目录',
    lastUpdatedText: '最后更新',
  },
}))
