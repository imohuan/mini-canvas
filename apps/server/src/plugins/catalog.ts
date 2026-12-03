/**
 * catalog —— 「插件管理」要的清单：扫插件目录，生成「浏览器能装哪些插件、各自的 js 地址」。
 *
 * 与同目录 pluginRoutes 里那份 /plugin-manifest.json 的**分工**（别混）：
 *
 * | 清单 | 给谁用 | 收录什么 | 加载方式 |
 * | --- | --- | --- | --- |
 * | /plugin-manifest.json | 画布应用自己（ui 的 onReady） | **ESM** 产物（能被 import 进去） | import(data:text/javascript) |
 * | /plugin-catalog.json（本文件） | 「插件管理」插件（用户手动装卸） | **UMD** 产物（能被 script 加载） | script src |
 *
 * 为什么要两套而不是合一：两种产物形态的**加载机制不同**（ESM 靠 import、UMD 靠全局 + script），
 * 判据也不同（UMD 产物里没有顶层 export、但有一个 PlumePlugin* 全局）。混成一份清单，
 * 加载方必然要猜，猜错就是「列出来了却装不上」。分开之后各管一摊，互不干扰。
 *
 * 收录条件（两条都要满足，宁可少列也不列装不上的）：
 * 1. package.json 显式声明 plume.installable: true —— 这是「特意留给插件管理安装」的标记。
 *    默认不收录：theme-default / node-image 这类是应用**冷启动就装好**的基础件，
 *    列进来会被插件管理装第二遍 → 撞重名。
 * 2. 插件目录下的 dist/ 里有 .js，且它是**能被 script 直接加载的 UMD 产物**
 *    （判据：产物里有 PlumePlugin* 全局赋值）。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { BUILTIN_BY_DIR } from './builtinPlugins.js'
import { listPluginIds, resolvePluginDir, type PluginRoots } from './pluginRoots.js'

/** 清单里的一项 —— 插件管理据此渲染一行、并按 url 去加载 */
export interface PluginCatalogEntry {
  /** 稳定身份（目录名）；插件管理用它做「已装/未装」的键 */
  id: string
  /** 插件在画布里的**真实名字**（源码 export 的 name；可用 package.json 的 plume.pluginName 声明） */
  name: string
  /**
   * 插件**真实的 npm 包名**（package.json 的 name，如 `@plume-canvas/plugin-node-image`）。
   *
   * 为什么单列：目录名不等于包名 —— 第三方可能发 `plume-canvas-xxx` 或自定义 scope。
   * 前端更新 / 卸载要按真实包名找来源记录，不能再拿目录名拼 `@plume-canvas/`。
   */
  pkg?: string
  /** 面板上显示的名字（package.json 的 plume.title，缺省用 id） */
  title: string
  description?: string
  /** 浏览器可直接请求的地址（**相对本服务**，如 /plugins/<pkg>/<file>） */
  url: string
  /**
   * 产物形态 —— 决定面板用哪条路装它。
   *
   * - 'umd'（缺省）：external 掉 vue/内核、靠 window 全局取依赖，用 <script> 加载；
   * - 'esm'：自包含 ES 模块（零裸模块名 import），交宿主 manager.install({ url }) 走 import 加载。
   *
   * 为什么必须显式区分：两条路不通用（UMD 走 import 会炸；ESM 走 <script> 取不到全局对象）。
   * 缺省 'umd' 保持既有插件（全是 UMD）行为不变。
   */
  format?: 'umd' | 'esm'
  /** UMD 产物在 window 上暴露的全局名（加载后从这里取插件对象） */
  globalName: string
  /**
   * 全局对象上**哪一个导出**才是插件模块（如 `themeCanvasPlugin`）。
   *
   * 缺省表示「全局对象本身就是插件模块」（只导出 name/apply 的简单插件）。
   * 有值时必须取 `window[globalName][moduleExport]` —— 否则拿到的是整袋导出，
   * 内核会报 `apply is not a function`。
   */
  moduleExport?: string
  /** 该产物运行时需要哪些 window 全局（Vue / PlumeCore / …）；缺了会加载失败 */
  requiresGlobals: string[]
  /** 是否默认安装（缺省 true） */
  defaultInstalled: boolean
  /**
   * 是否**自带**（随应用冷启动装配、不可从插件管理页装卸）。
   *
   * 为什么要在清单里列出它们：用户要"即使自带的插件也显示出来，但不显示安装/卸载按钮" ——
   * 一个页面能看清"这台画布一共有哪些插件、哪些是我能动的"，比只列可装卸的更完整。
   * 判据是**项目自己的内置清单**（builtinPlugins.ts 的目录名），不读插件
   * package.json 里的 plume.builtin —— 同一个插件在别的发行版里可能只是可装卸件，
   * 归属该由发行方决定。前端据此**只读展示**。
   */
  builtin?: boolean
  /**
   * 这个目录是**从 NPM 安装落盘**的副本（安装路由写入 package.json 的显式标记）。
   *
   * 用途：同名插件（源码包 + NPM 副本）去重时优先保留副本 —— 卸载只删副本，不动源码。
   * 用显式标记而不是猜 id 里有没有 `scope__`：包名去 scope 后那个判据会失效（审查指出）。
   */
  npmInstalled?: boolean
  /**
   * 后台插件产物（同一个包里若还有 dist/server.js，则这一项有值）。
   *
   * 为什么放在同一条清单项里：用户要的是「一个插件 = 前后端一起装」的体验。
   * 前后端是**同一个发布单元**的两半，用同一个 id 配对，界面上显示成一张卡片、
   * 两个状态灯（前端 ✓ / 后台 ✓）。只有一半的插件也合法（另一半留空）。
   */
  server?: {
    /** 后台产物地址（相对本服务，如 /plugins/<pkg>/server.js） */
    url: string
    /**
     * 后台产物的 sha256（**服务端算的信任源**，不是调用方声明的）。
     * 安装时用它校验完整性；没有它 → 拒绝安装（见 routes/serverPlugins.ts 的说明）。
     */
    sha256?: string
    /** 声明的权限（如 net / store / fs）；目前只记录与展示，不做强制 */
    permissions?: string[]
  }
  version?: string
  /**
   * 该插件注册的节点类型（插件在 \`ctx.nodes.register({ type, label })\` 里声明的）。
   *
   * 用途：MCP 建节点要补中文默认名（「图片 1」），名字从**插件自己的声明**取，
   * 不再在服务端维护「类型 → 中文」的表（用户 2026-12-03 复查硬编码）。
   */
  nodeTypes?: Array<{ type: string; label: string }>
}

/** 整份清单 */
export interface PluginCatalog {
  ok: true
  /** 内容版本：清单一变就变；前端可据此省掉重复搬运 */
  version: number
  plugins: PluginCatalogEntry[]
  /** 扫到但没收进来的文件及原因（诊断用，不影响使用） */
  skipped: Array<{ file: string; reason: string }>
  /**
   * 自带插件（首启自动安装）的 id 列表。
   *
   * 归属由项目决定（src/plugins/builtinPlugins.ts），不读插件自己的 plume.builtin。
   * 前端首次启动时按它装；用户卸过之后以用户的选择为准。
   */
  builtinInstallIds?: string[]
  /** 首启时排在最前面的插件（cloud-client 必须先装，否则后台能力不可用） */
  firstInstallIds?: string[]
}

/**
 * 产物运行时可能需要的 window 全局。
 * 这份表用于从 UMD 产物头里认出「它依赖哪些全局」。
 * pluginCatalog.test.ts 会扫全部真产物，漏了哪个就会被抓出来。
 */
export const KNOWN_GLOBALS = [
  'Vue',
  'VueFlow',
  'PlumeCore',
  'PlumeKernel',
  'PlumeBase',
  'PlumeRender',
  'PlumeUiKit',
  'ProseMirrorEditorBundle',
] as const

/**
 * 从 UMD 产物文本里读出它的全局名。
 *
 * 打包时 css-injected-by-js 会先插一段很长的 style，真正的 UMD 头被挤到几千字符之后，
 * 所以**不能只看文件开头**；直接全文找那段 e.PlumePluginXxx={} 。
 */
export function parseUmdGlobalName(text: string): string | undefined {
  // 两种写法都要认：
  //   新版 Vite/Rollup：`e.<导出名> = { ... }`（导出名可能与构建配置的 name 不同）；
  //   老版：`e.PlumePluginXxx = {}`。
  // 不能只看开头：cssInjectedByJs 会把一大段样式表塞在最前面（实测可到 6 万字符），
  // 全局赋值被挤到后面。全文找即可 —— 这个模式（`x.PlumePluginY = {`）只出现在 UMD 头。
  return (
    text.match(/[,(]\s*[a-zA-Z_$][\w$]*\.(PlumePlugin[A-Za-z0-9_]+)\s*=\s*\{/)?.[1] ??
    text.match(/[,(]\s*[a-zA-Z_$][\w$]*\.(MiniCanvasPlugin[A-Za-z0-9_]+)\s*=\s*\{/)?.[1]
  )
}

/**
 * 只剥掉**注释**（等长空白替换，保留换行），字符串字面量原样保留。
 *
 * 为什么这里不能连字符串一起剥（踩过）：判断"有没有裸模块名 import"必须**看得到引号里的
 * specifier**（如 from "vue"）。若把字符串也抹掉，所有 import 都会因为找不到引号而漏判 →
 * 一份明明 import 'vue' 的产物会被误认成"自包含 ESM"，装到 data: URL 上直接炸。
 */
function stripComments(src: string): string {
  let out = ''
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    const next = src[i + 1]
    if (c === '/' && next === '/') {
      while (i < n && src[i] !== '\n') { out += ' '; i++ }
      continue
    }
    if (c === '/' && next === '*') {
      out += '  '
      i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++ }
      if (i < n) { out += '  '; i += 2 }
      continue
    }
    out += c
    i++
  }
  return out
}

/**
 * 是不是**自包含 ESM**（能安全交给 manager.install({ url }) 加载）。
 *
 * 两个条件都要：
 * 1. 有顶层 export（否则不是模块）；
 * 2. **没有任何裸模块名 import / export-from** —— 加载路是 fetch 文本 → import(data:text/javascript)，
 *    裸模块名（'vue' / '@plume-canvas/...'）在 data: URL 里解析不了，会直接抛
 *    "Failed to resolve module specifier"。相对路径（./x.js）与 data:/http(s): 地址是允许的
 *    （那种产物不是单文件，走 data: 也会缺兄弟文件，故这里同样按"不安全"处理 —— 只放行真正的单文件自包含件）。
 */
export function isSelfContainedEsm(text: string): boolean {
  const code = stripComments(text)
  if (!/(^|[\n;{}(])\s*export\b/.test(code)) return false
  // 动态 import('...') 也算裸模块名风险；静态 import 与 export ... from 一起扫
  const BARE = /(?:^|[\n;{}(])\s*(?:import|export)\b[^;\n]*?from\s*['"]([^'"]+)['"]/g
  const DYNAMIC = /\bimport\s*\(\s*['"]([^'"]+)['"]/g
  for (const re of [BARE, DYNAMIC]) {
    let m: RegExpExecArray | null
    while ((m = re.exec(code))) {
      const spec = m[1] ?? ''
      // 相对 / 绝对 / 协议地址之外的一律算裸模块名
      if (!/^(\.\/|\.\.\/|\/|data:|https?:|blob:)/.test(spec)) return false
    }
  }
  return true
}

/**
 * 读产物运行时需要的 window 全局名。
 * 只认 UMD 头那段参数列表里的 e.Vue 形态（require 分支里是字符串 'vue'，不算）——
 * 锚定到全局名之后 800 字符内，避免正文里的字符串误命中。
 */
export function parseRequiresGlobals(text: string): string[] {
  const anchor = text.match(/\.PlumePlugin[A-Za-z0-9_]+\s*=\s*\{\}/)
  if (!anchor || anchor.index === undefined) return []
  const header = text.slice(anchor.index, anchor.index + 800)
  return KNOWN_GLOBALS.filter((g) => new RegExp('[,(]\\s*[a-zA-Z_$][\\w$]*\\.' + g + '\\b').test(header))
}

/**
 * 从插件产物里读出它**自己声明的节点类型**（ctx.nodes.register({ type, label })）。
 *
 * 为什么从产物里扫而不是在服务端写表：节点中文名（「图片」「可视化」）属于插件作者的知识，
 * 写在插件注册处才有单一来源；在服务端再维护一份，新加节点插件必漏（用户 2026-12-03 复查）。
 *
 * 产物经压缩后长这样：`e.nodes.register({type:`image`,label:`图片`,...})`。
 * 只认紧邻的 type/label 对（允许二者中间夹其它键），认不出就跳过 —— 宁可少报，不瞎猜。
 */
export function parseNodeTypes(text: string): Array<{ type: string; label: string }> {
  const out: Array<{ type: string; label: string }> = []
  const seen = new Set<string>()
  /** 读取位置处的字面量：引号或无引号标识符（压缩后常写成 type:Ir），标识符再在产物里反查常量 */
  /** 引号字符：反引号 / 双引号 / 单引号（用码位，避免源码里出现裸反引号） */
  const QUOTES = [String.fromCharCode(96), String.fromCharCode(34), String.fromCharCode(39)]
  /** 读一个字面量：引号优先；无引号标识符（压缩后常写成 type:Ir）再在产物里反查常量 */
  function literalAt(from: number): string | undefined {
    let i = from
    while (i < text.length && /\s/.test(text[i] ?? '')) i++
    const quote = text[i]
    for (const q of QUOTES) {
      if (quote !== q) continue
      const end = text.indexOf(q, i + 1)
      return end > i ? text.slice(i + 1, end) : undefined
    }
    let j = i
    while (j < text.length && /[A-Za-z0-9_$]/.test(text[j] ?? '')) j++
    const name = text.slice(i, j)
    if (!/^[A-Za-z_$]/.test(name)) return undefined
    for (const q of QUOTES) {
      const at = text.indexOf(name + '=' + q)
      if (at < 0) continue
      const end = text.indexOf(q, at + name.length + 2)
      if (end > at) return text.slice(at + name.length + 2, end)
    }
    return undefined
  }
  const marker = 'nodes.register({'
  let at = text.indexOf(marker)
  while (at >= 0) {
    const body = text.slice(at, at + 400)
    const tKey = body.indexOf('type:')
    const lKey = body.indexOf('label:')
    const type = tKey >= 0 ? literalAt(at + tKey + 5) : undefined
    const label = lKey >= 0 ? literalAt(at + lKey + 6) : undefined
    if (type && label && !seen.has(type)) {
      seen.add(type)
      out.push({ type, label })
    }
    at = text.indexOf(marker, at + marker.length)
  }
  return out

}

/**
 * 从 UMD 产物末尾读「哪个导出才是插件模块」。
 *
 * 为什么需要：插件产物不只导出 name/apply，还导出一堆组件与工具函数（如
 * `e.themeCanvasPlugin`、`e.NodeToolbarService`）。整个全局对象**不是**插件模块，
 * 直接交给内核会报 `apply is not a function`（构建版首页白屏，2026-11-11 实测）。
 *
 * 判据按可信度排：
 *   1. 形如 `xxxPlugin` 的导出，且该名字与包名/pluginName 对得上（themeCanvasPlugin ↔ theme-canvas）；
 *   2. 导出的对象字面量里**同时**有 name 与 apply（`{name:…,inject:…,apply:…}`）。
 * 找不到就返回 undefined —— 由加载方退化成「按模块自身形状取」，不瞎猜。
 */
export function parseModuleExport(text: string, hints: readonly string[] = []): string | undefined {
  // 只看尾部：UMD 的导出赋值都在收尾处（正文里同名局部变量很多，全文扫会误命中）。
  const tail = text.slice(Math.max(0, text.length - 8000))
  // 导出赋值形如 `e.apply=zF` / `e.themeCanvasPlugin=BF`；`Object.defineProperty(e,"X",…)` 不是对象模块，跳过。
  // 每项都以「命名空间变量 + .」开头（`e.apply=zF` / `e.clipboardPlugin={…}`），
  // 因此按 `.` 切比按 `,` 切稳：`}e.x=…` 前面可能是花括号，不是逗号。
  const assign = /[A-Za-z_$][\w$]*\.([A-Za-z_$][\w$]*)\s*(?==)/g
  const exported = new Set<string>()
  let m: RegExpExecArray | null
  while ((m = assign.exec(tail))) exported.add(m[1]!)
  if (exported.size === 0) return undefined
  const names = [...exported]
  // 尾部里每个 `X=…` 的值也记下来，用于②判断它是不是对象字面量。
  const valueOf = new Map<string, string>()
  const withValue = /[A-Za-z_$][\w$]*\.([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*(?=[,;}]|$)/g
  while ((m = withValue.exec(tail))) valueOf.set(m[1]!, m[2]!)

  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const normalizedHints = hints.map(norm).filter(Boolean)
  // ① 名字带 Plugin 且与提示词对得上（themeCanvasPlugin / nodeTextPlugin / pluginBottomBar）
  for (const name of names) {
    if (!/plugin$/i.test(name) && !/^plugin/i.test(name)) continue
    const n = norm(name.replace(/^plugin/i, '').replace(/plugin$/i, ''))
    if (n && normalizedHints.some((h) => h === n || h.includes(n) || n.includes(h))) return name
  }
  // ①.5 只剩一个形如 `xxxPlugin` 的导出：没有歧义，就是它（clipboardPlugin / canvasExportPlugin 等
  //     名字与包名不同源，靠提示词对不上，但整个产物只有这一个 Plugin 结尾导出）。
  const pluginLike = names.filter((name) => /plugin$/i.test(name) || /^plugin[A-Z]/.test(name))
  if (pluginLike.length === 1) return pluginLike[0]
  // ② 逐个导出项：找到它赋的那个变量，再回到**全文**里看那个变量的定义是不是插件模块。
  //    （不能只看尾部：`e.clipboardPlugin={name:g,...}` 是内联字面量，而
  //     `e.themeCanvasPlugin=BF` 指向的对象定义在尾部之外，两种写法都要认。）
  for (const [exportedName, value] of valueOf) {
    if (isPluginModuleDefinition(text, value)) return exportedName
  }
  // ③ 内联字面量导出：`e.clipboardPlugin={name:g,inject:_,apply:b}`
  for (const name of names) {
    if (name === 'default') continue
    const at = tail.search(new RegExp('[A-Za-z_$][\\w$]*\\.' + name + '\\s*=\\s*\\{'))
    if (at < 0) continue
    const body = sliceBalanced(tail, tail.indexOf('{', at))
    if (body && isPluginModuleBody(body)) return name
  }
  return undefined
}

/** 对象字面量体里同时有 apply（函数）与 inject（依赖列表）= 插件模块的形状 */
function isPluginModuleBody(body: string): boolean {
  return /\bapply\s*:/.test(body) && /\binject\s*:/.test(body)
}

/**
 * 变量 `varName` 的定义是不是插件模块。
 *
 * 在**全文**里找 `varName = {`，然后从花括号起做一次括号配平截取对象体（对象里还嵌着
 * 方法体与数组，正则跨不过去 —— 这是第一版失败的原因）。
 */
function isPluginModuleDefinition(text: string, varName: string): boolean {
  const escaped = varName.replace(/\$/g, '\\$')
  const re = new RegExp('(?:^|[\\s,;(])' + escaped + '\\s*=\\s*\\{', 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const braceAt = text.indexOf('{', m.index + m[0].length - 1)
    const body = sliceBalanced(text, braceAt)
    if (body && isPluginModuleBody(body)) return true
  }
  return false
}

/** 从 `{` 开始截出配平的对象字面量（含两端花括号）；超长/不配平返回 undefined */
function sliceBalanced(text: string, braceAt: number): string | undefined {
  if (braceAt < 0) return undefined
  let depth = 0
  let quote: string | undefined
  const end = Math.min(text.length, braceAt + 20000)
  for (let i = braceAt; i < end; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = undefined
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return text.slice(braceAt, i + 1)
    }
  }
  return undefined
}

/** 把清单折成一个 32 位整数版本号（同内容同号，改了内容就变） */
export function catalogVersion(entries: PluginCatalogEntry[]): number {
  const s = entries.map((e) => e.id + '@' + e.url + '#' + (e.version ?? '') + (e.builtin ? '!b' : '')).join('|')
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

interface PkgJson {
  name?: string
  version?: string
  plume?: {
    title?: string
    description?: string
    defaultInstalled?: boolean
    /** 是否交给插件管理安装（默认 false，见文件头说明） */
    installable?: boolean
    /** 插件在画布里的真实名字（= 源码 export 的 name） */
    pluginName?: string
    /**
     * 这个目录是**从 NPM 安装落盘**的副本（由安装路由写入，作者不会手写）。
     *
     * 为什么要这个显式标记（而不是靠 id 有没有 `scope__` 猜）：包名去掉 scope 后
     * id 可能不含 `__`（如 @plume-canvas/plugin-showcase），旧判据会失效，导致
     * "源码包与 NPM 副本同时列入"的重复问题复发（审查指出）。
     */
    npmInstalled?: boolean
   /** 是否自带（随应用冷启动、不可装卸）；见 PluginCatalogEntry.builtin */
    /** 后台插件声明的权限（记录 + 展示用，暂不强制） */
    serverPermissions?: string[]
    /** 是否自带（随应用冷启动、不可装卸）；见 PluginCatalogEntry.builtin */
    builtin?: boolean
    /**
     * web 产物信息（作者在 package.json 里显式声明，比让服务端猜更稳）。
     * format 缺省时服务端按产物自己认（UMD 全局 / 自包含 ESM）。
     */
    web?: {
      entry?: string
      format?: 'umd' | 'esm'
    }
    /** 后台产物入口（相对插件目录），如 `dist/server.js`。缺省表示没有后台半。 */
    server?: {
      entry?: string
    }
    /**
     * 自带插件是否**配套一个后台半**（已在 cloud-server 内置跑着）。
     *
     * 为什么要有：自带件（如 Agent）的前端半随应用启动，另一半是后台内置路由 ——
     * 用户希望列表里也能看出"这个自带件有没有后台"。声明 true 时清单给 server 标记。
     */
    serverBuiltin?: boolean
  }
}

async function readPkgJson(dir: string): Promise<PkgJson> {
  try {
    return JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8')) as PkgJson
  } catch {
    return {}
  }
}

/** 包内相对路径 → URL 路径（Windows 反斜杠转正斜杠，并去掉 ./ 前缀） */
function toUrlPath(rel: string): string {
  return rel.split(path.sep).join('/').replace(/^\.\//, '')
}

/**
 * 扫插件目录，生成插件管理要的清单。
 * 目录不存在 → 空清单（不是错误：可能一个插件都还没构建）。
 */
/**
 * 读一个包的**后台产物**（dist/server.js 或 dist/plugin-server.js），算它的 sha256。
 * 没有产物 / 读不出来 → undefined（缺了不报错：很多插件只有前端）。
 *
 * 为什么要抽出来：自带插件与可装卸插件**都要**这个哈希。
 * 安装路由拿清单里的哈希当唯一可信源，清单不给就连自己的自带件也装不上
 *（2026-10-13 实测：装可视化节点的后台半被「未列入清单，拒绝安装」挡掉）。
 */
export async function readServerArtifact(
  pkgDir: string,
  pkgName: string,
  permissions: unknown,
  /** 配置里声明的后台入口（相对插件目录）；缺省才回退到 server.js / plugin-server.js */
  declaredEntry?: string,
): Promise<PluginCatalogEntry["server"]> {
  const candidate = declaredEntry ? [path.join(pkgDir, declaredEntry)] : [path.join(pkgDir, "dist", "server.js"), path.join(pkgDir, "dist", "plugin-server.js")]
  for (const file of candidate) {
    let text: string
    try {
      text = await fs.readFile(file, "utf8")
    } catch {
      continue
    }
    return {
      /*
       * 地址保留**配置里的相对路径**（dist/server.js 不能砍成 server.js）。
       *
       * 用户 2026-12-03 实测「平台页没有调用记录」：清单里写的是 /plugins/<插件>/web.js，
       * 而安装副本的根目录恰好也有一份**旧** web.js，静态层优先命中它 → 页面加载旧字节，
       * 界面上看不到新标签。保留 dist/ 前缀后地址与新产物一一对应，不会再撞到旧副本。
       */
      url: "/plugins/" + pkgName + "/" + toUrlPath(declaredEntry ?? path.relative(pkgDir, file)),
      sha256: createHash("sha256").update(text, "utf8").digest("hex"),
      ...(Array.isArray(permissions)
        ? { permissions: permissions.filter((p): p is string => typeof p === "string") }
        : {}),
    }
  }
  return undefined
}

/**
 * 扫插件目录，生成插件管理要的清单。
 *
 * 入参可以是**单个目录**（兼容旧调用），也可以是两级根（全局优先、随包兜底）。
 * 后者是 2026-11-12 的口径：同一个插件在两个目录里都有时，**全局那份生效**，
 * 首启不再把随包插件复制到全局目录。
 */
export async function buildPluginCatalog(
  pluginsDir: string | PluginRoots | undefined,
): Promise<PluginCatalog> {
  const plugins: PluginCatalogEntry[] = []
  const skipped: Array<{ file: string; reason: string }> = []
  if (!pluginsDir) {
    return { ok: true, version: 0, plugins, skipped: [{ file: '(未配置插件目录)', reason: '服务没有找到 packages/plugins' }] }
  }

  const roots: PluginRoots = typeof pluginsDir === 'string' ? { global: pluginsDir } : pluginsDir
  const names = await listPluginIds(roots)
  if (names.length === 0) {
    return { ok: true, version: 0, plugins, skipped: [{ file: roots.global, reason: '插件目录不存在或为空' }] }
  }

  for (const pkgName of names.sort()) {
    if (pkgName.startsWith('_') || pkgName.startsWith('.')) continue
    // **按插件**解析实际目录：全局优先，全局没有才用随包那份
    const pkgDir = await resolvePluginDir(roots, pkgName)
    if (!pkgDir) continue

    const pkg = await readPkgJson(pkgDir)
    // 收录条件：声明了 plume.web.entry（能不能装载）。installable / builtin 只影响面板分类。
    // 是否自带只看**项目清单**（builtinPlugins.ts），不读插件自己的 plume.builtin。
    // 是否自带只看**项目清单**（builtinPlugins.ts）。
    // 目录名有两种形态：仓库目录名（plugin-clipboard）与 NPM 安装副本（plume-canvas__plugin-clipboard），
    // 两种都要认，否则从 npm 装回来的自带插件在面板上会显示成「非自带」（实测踩过）。
    const bareDir = pkgName.replace(/^[a-z0-9-]+__/, '')
    const isBuiltin = BUILTIN_BY_DIR.has(pkgName) || BUILTIN_BY_DIR.has(bareDir)

    const id = pkgName
    const name = pkg.plume?.pluginName ?? (pkg.name ?? pkgName).replace(/^@[^/]+\//, '')
    const title = pkg.plume?.title ?? pkgName
    // 这个目录是不是"NPM 安装落盘的副本"（安装路由写进 package.json 的显式标记）
    const isNpmCopy = pkg.plume?.npmInstalled === true

    // 收录条件：声明了 plume.web.entry（能装载）。installable / builtin 只决定面板分类，
    // 不决定装不装；是否自带由项目清单（builtinPlugins.ts）决定。
    const declaredEntry = pkg.plume?.web?.entry
    if (!declaredEntry) {
      skipped.push({ file: pkgName, reason: '缺少 plume.web.entry（要在 package.json 的 plume 段声明前端入口）' })
      continue
    }
    let text: string
    try {
      text = await fs.readFile(path.join(pkgDir, declaredEntry), 'utf8')
    } catch {
      skipped.push({ file: pkgName, reason: '声明的 plume.web.entry 不存在：' + declaredEntry })
      continue
    }

    // 判形态：作者声明优先（plume.web.format）；没写就按产物自己认。
    // UMD 走 <script> + window 全局；ESM 必须自包含（裸模块名在 data: URL 里解析不了）。
    const declaredFormat = pkg.plume?.web?.format
    const globalName = parseUmdGlobalName(text)
    const format: 'umd' | 'esm' | undefined =
      declaredFormat === 'esm' || (declaredFormat === undefined && !globalName && isSelfContainedEsm(text))
        ? 'esm'
        : globalName
          ? 'umd'
          : undefined
    if (!format) {
      skipped.push({
        file: pkgName,
        reason: '产物既不是可脚本加载的 UMD（无 PlumePlugin* 全局）、也不是自包含 ESM（有裸模块名 import 或没有顶层 export）',
      })
      continue
    }

    /**
     * 声明指向前端入口 → 这个插件没有后台半（用户 2026-11-25 实测）。
     *
     * 只判 url/文件名不够：清单是插件管理页“后台 ✓ / ✗”的唯一来源。
     * 前端产物被当成后台半时，面板会显示已装后台，但启动时那条 import 必然失败。
     */
    const serverDecl = pkg.plume?.server?.entry
    const server =
      serverDecl === declaredEntry
        ? undefined
        : await readServerArtifact(pkgDir, pkgName, pkg.plume?.serverPermissions, serverDecl)
    plugins.push({
      id,
      name,
      ...(typeof pkg.name === 'string' && pkg.name ? { pkg: pkg.name } : {}),
      title,
      ...(pkg.plume?.description ? { description: pkg.plume.description } : {}),
      // 相对地址：与 ui 同源时直接能用；跨源时前端按清单地址的 origin 补全。
      // 保留相对路径（dist/web.js 不要砍成 web.js）：安装副本根部可能还留着旧的同名产物，
      // 砍掉目录就会命中旧字节（用户 2026-12-03 实测「调用记录」标签消失）。
      url: '/plugins/' + pkgName + '/' + toUrlPath(declaredEntry),
      format,
      globalName: format === 'umd' ? (globalName ?? '') : '',
      ...(format === 'umd'
        ? (() => {
            const exp = parseModuleExport(text, [pkgName, name, pkg.plume?.pluginName ?? ''])
            return exp ? { moduleExport: exp } : {}
          })()
        : {}),
      requiresGlobals: format === 'umd' ? parseRequiresGlobals(text) : [],
      // 默认安装是显式 opt-in；首启装哪些由项目的自带清单决定（见 builtinInstallIds）。
      defaultInstalled: pkg.plume?.defaultInstalled === true,
      ...(isBuiltin ? { builtin: true } : {}),
      ...(server ? { server } : {}),
      ...(isNpmCopy ? { npmInstalled: true } : {}),
      ...(pkg.version ? { version: pkg.version } : {}),
      // 节点类型与中文名由插件自己声明（ctx.nodes.register），从产物里读出来给 MCP 补默认名用。
      ...(() => {
        const nodeTypes = parseNodeTypes(text)
        return nodeTypes.length > 0 ? { nodeTypes } : {}
      })(),
    })
  }

  // 按插件运行时名去重：NPM 装进来的前端半（id 形如 scope__name）与仓库里的源码包
  // （id 形如 plugin-name）的 plume.pluginName 相同（如都是 showcase）。内核按插件名
  // 索引，装一个会顶掉另一个 —— 清单里列两行是**假的重复项**（用户实测：看到两个一样的
  // 插件展示）。这里只保留一份。
  // 保留谁：优先保留 **NPM 装进来的那份**（id 带 scope__ 前缀）。
  // 理由（安全）：管理页的"卸载"会删掉该条对应的目录 —— 若清单指向仓库源码目录，
  // 卸载就把作者的源码删了。指向 NPM 副本则只删副本，源码包原地不动（之后会重新列出来）。
  const deduped: PluginCatalogEntry[] = []
  const seenName = new Map<string, number>()
  for (const p of plugins) {
    const prev = seenName.get(p.name)
    if (prev === undefined) {
      seenName.set(p.name, deduped.length)
      deduped.push(p)
    } else {
      const incumbent = deduped[prev]!
      // 保留"NPM 安装副本"那份：看**安装路由写入的显式标记** npmInstalled，
      // 不靠 id 里有没有 scope__（那个判据在包名去 scope 后会失效 —— 审查指出）。
      // 两份都不是副本（或都是）时保留先来的。
      const incumbentIsNpmCopy = incumbent.npmInstalled === true
      const keepIncumbent = incumbentIsNpmCopy || p.npmInstalled !== true
      const loser = keepIncumbent ? p : incumbent
      const winner = keepIncumbent ? incumbent : p
      skipped.push({ file: loser.id, reason: '与 ' + winner.id + ' 同为一个插件（运行时名 ' + p.name + '），只列一份' })
      deduped[prev] = winner
    }
  }
  return { ok: true, version: catalogVersion(deduped), plugins: deduped, skipped }
}
