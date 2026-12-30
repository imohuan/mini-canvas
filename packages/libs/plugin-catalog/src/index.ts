/**
 * plugin-catalog —— 插件目录扫描与清单计算的**单一实现**。
 *
 * 生产（cloud-server 的 /plugin-catalog.json 与 /plugin-manifest.json）和开发
 * （apps/web 的 vite 插件同两条路由）都走这里，避免两份实现各扫各的、口径慢慢漂移。
 *
 * 两条清单的分工（别混）：
 *
 * | 清单 | 给谁用 | 收录什么 | 加载方式 |
 * | --- | --- | --- | --- |
 * | /plugin-manifest.json | 画布应用自己（历史外部装载路径） | **ESM** 产物（能按 URL import） | import(data:text/javascript) |
 * | /plugin-catalog.json | 「插件管理」插件（用户手动装卸 + 首启自带件） | **UMD** 或自包含 **ESM** 产物 | script src / import(data:) |
 *
 * 规则只此一份：
 * - 前端入口优先取 package.json 的 `plume.web.entry`（按作者声明，不猜文件名）；
 *   没声明才在 dist/ 里按文件名排序挑，且排除后台半 `server.js` / `plugin-server.js`。
 * - 是否「自带」只看调用方传入的 `builtinDirs`（项目自己的内置清单）；
 *   绝不读插件 package.json 里的 `plume.builtin` —— 同一个插件在别的发行版里
 *   可能只是可装卸件，归属该由发行方决定。
 * - 扫描结果按目录名排序；同一运行时名的重复插件按 npmInstalled 标记去重。
 *
 * 本包是纯 Node 代码，只依赖 node 内置模块。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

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
   */
  format?: 'umd' | 'esm'
  /** UMD 产物在 window 上暴露的全局名（加载后从这里取插件对象） */
  globalName: string
  /**
   * 全局对象上**哪一个导出**才是插件模块（如 `themeCanvasPlugin`）。
   *
   * 缺省表示「全局对象本身就是插件模块」（只导出 name/apply 的简单插件）。
   */
  moduleExport?: string
  /** 该产物运行时需要哪些 window 全局（Vue / PlumeCore / …）；缺了会加载失败 */
  requiresGlobals: string[]
  /** 是否默认安装（缺省 false：首启装哪些由项目自带清单决定） */
  defaultInstalled: boolean
  /**
   * 是否**自带**（随应用冷启动装配、不可从插件管理页装卸）。
   *
   * 判据只来自调用方传入的 `builtinDirs`（项目内置清单的目录名），
   * 不读插件 package.json 里的 plume.builtin。前端据此**只读展示**。
   */
  builtin?: boolean
  /**
   * 这个目录是**从 NPM 安装落盘**的副本（安装路由写入 package.json 的显式标记）。
   *
   * 用途：同名插件（源码包 + NPM 副本）去重时优先保留副本 —— 卸载只删副本，不动源码。
   */
  npmInstalled?: boolean
  /**
   * 后台插件产物（同一个包里若还有 dist/server.js，则这一项有值）。
   * 前后端是同一个发布单元的两半，用同一个 id 配对。
   */
  server?: {
    /** 后台产物地址（相对本服务，如 /plugins/<pkg>/server.js） */
    url: string
    /**
     * 后台产物的 sha256（**服务端算的信任源**，不是调用方声明的）。
     * 安装时用它校验完整性；没有它 → 拒绝安装。
     */
    sha256?: string
    /** 声明的权限（如 net / store / fs）；目前只记录与展示，不做强制 */
    permissions?: string[]
  }
  version?: string
  /**
   * 该插件注册的节点类型（插件在 `ctx.nodes.register({ type, label })` 里声明的）。
   * 用途：MCP 建节点要补中文默认名（「图片 1」），名字从插件自己的声明取。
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
  /** 自带插件（首启自动安装）的 id 列表；由 server 清单层按项目内置清单补齐 */
  builtinInstallIds?: string[]
  /** 首启时排在最前面的插件（cloud-client 必须先装） */
  firstInstallIds?: string[]
}

/** 外部 ESM 清单里的一项（/plugin-manifest.json） */
export interface PluginManifestEntry {
  /** 稳定身份（取自 package.json 的 name，退回落目录名） */
  id: string
  /** 浏览器要 fetch 的插件地址（同源） */
  url: string
  disabled?: boolean
}

/** 两级插件根：全局目录（可写）+ 随包目录（只读兜底） */
export interface PluginRoots {
  global: string
  packaged?: string
}

/** 可注入的文件读取（测试替身用）；默认走 node:fs */
export type PluginCatalogReadFile = (file: string) => Promise<string>

export interface BuildPluginCatalogOptions {
  /** 单个插件目录，或两级根（全局优先、随包兜底，按插件解析） */
  pluginsRoot?: string | PluginRoots
  /** 项目自带插件目录名列表（唯一事实源；不读 package.json 的 plume.builtin） */
  builtinDirs?: Iterable<string>
  readFile?: PluginCatalogReadFile
}

export interface BuildPluginManifestOptions {
  pluginsRoot?: string | PluginRoots
  builtinDirs?: Iterable<string>
  readFile?: PluginCatalogReadFile
}

/**
 * 产物运行时可能需要的 window 全局。
 * 这份表用于从 UMD 产物头里认出「它依赖哪些全局」。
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
  //   老版：`e.PlumePluginXxx = {}` / `e.MiniCanvasPluginXxx = {}`。
  return (
    text.match(/[,(]\s*[a-zA-Z_$][\w$]*\.(PlumePlugin[A-Za-z0-9_]+)\s*=\s*\{/)?.[1] ??
    text.match(/[,(]\s*[a-zA-Z_$][\w$]*\.(MiniCanvasPlugin[A-Za-z0-9_]+)\s*=\s*\{/)?.[1]
  )
}

/**
 * 只剥掉**注释**（等长空白替换，保留换行），字符串字面量原样保留。
 *
 * 判「有没有裸模块名 import」必须看得到引号里的 specifier（如 from "vue"）。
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
 *    裸模块名（'vue' / '@plume-canvas/...'）在 data: URL 里解析不了。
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
 * 产物经压缩后长这样：`e.nodes.register({type:`image`,label:`图片`,...})`。
 * 只认紧邻的 type/label 对（允许二者中间夹其它键），认不出就跳过 —— 宁可少报，不瞎猜。
 */
export function parseNodeTypes(text: string): Array<{ type: string; label: string }> {
  const out: Array<{ type: string; label: string }> = []
  const seen = new Set<string>()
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
 * 判据按可信度排：
 *   1. 形如 `xxxPlugin` 的导出，且该名字与包名/pluginName 对得上（themeCanvasPlugin ↔ theme-canvas）；
 *   2. 导出的对象字面量里**同时**有 name 与 apply（`{name:…,inject:…,apply:…}`）。
 * 找不到就返回 undefined —— 由加载方退化成「按模块自身形状取」，不瞎猜。
 */
export function parseModuleExport(text: string, hints: readonly string[] = []): string | undefined {
  // 只看尾部：UMD 的导出赋值都在收尾处（正文里同名局部变量很多，全文扫会误命中）。
  const tail = text.slice(Math.max(0, text.length - 8000))
  // 导出赋值形如 `e.apply=zF` / `e.themeCanvasPlugin=BF`；`Object.defineProperty(e,"X",…)` 不是对象模块，跳过。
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
  // ①.5 只剩一个形如 `xxxPlugin` 的导出：没有歧义，就是它。
  const pluginLike = names.filter((name) => /plugin$/i.test(name) || /^plugin[A-Z]/.test(name))
  if (pluginLike.length === 1) return pluginLike[0]
  // ② 逐个导出项：找到它赋的那个变量，再回到**全文**里看那个变量的定义是不是插件模块。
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

/** 变量 `varName` 的定义是不是插件模块；在全文里找 `varName = {` 再括号配平截取对象体 */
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

/**
 * 是否存在顶层 `export` 语句（词法扫描，跳过注释与字符串）。
 * 外部 ESM 清单用它判断产物能不能直接按 URL import。
 */
export function hasTopLevelExport(source: string): boolean {
  const code = stripCommentsAndStrings(source)
  return /(^|[\n;{}(])\s*export\b/.test(code)
}

/** 把注释与字符串字面量替换成等长空白（保留换行，行号/位置关系不被打乱） */
function stripCommentsAndStrings(src: string): string {
  let out = ''
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    const next = src[i + 1]
    // 行注释
    if (c === '/' && next === '/') {
      while (i < n && src[i] !== '\n') {
        out += ' '
        i++
      }
      continue
    }
    // 块注释
    if (c === '/' && next === '*') {
      out += '  '
      i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' '
        i++
      }
      if (i < n) {
        out += '  '
        i += 2
      }
      continue
    }
    // 字符串字面量（' " ` 三种引号；模板串里的 ${} 也一并当字符串处理，足够用）
    if (c === '"' || c === "'" || c === '`') {
      const quote = c
      out += ' '
      i++
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\') {
          out += '  '
          i += 2
          continue
        }
        out += src[i] === '\n' ? '\n' : ' '
        i++
      }
      if (i < n) {
        out += ' '
        i++
      }
      continue
    }
    out += c
    i++
  }
  return out
}

interface PkgJson {
  name?: string
  version?: string
  plume?: {
    title?: string
    description?: string
    defaultInstalled?: boolean
    /** 是否交给插件管理安装（默认 false） */
    installable?: boolean
    /** 插件在画布里的真实名字（= 源码 export 的 name） */
    pluginName?: string
    /** 这个目录是从 NPM 安装落盘的副本（由安装路由写入，作者不会手写） */
    npmInstalled?: boolean
    /** 后台插件声明的权限（记录 + 展示用，暂不强制） */
    serverPermissions?: string[]
    /** web 产物信息（作者在 package.json 里显式声明，比让服务端猜更稳） */
    web?: {
      entry?: string
      format?: 'umd' | 'esm'
    }
    /** 后台产物入口（相对插件目录），如 `dist/server.js`。缺省表示没有后台半。 */
    server?: {
      entry?: string
    }
    /** 自带插件是否配套后台半（历史字段；清单只为真实产物出 server） */
    serverBuiltin?: boolean
  }
}

const defaultReadFile: PluginCatalogReadFile = (file) => fs.readFile(file, 'utf8')

function normalizeBuiltinDirs(builtinDirs: Iterable<string> | undefined): Set<string> {
  const out = new Set<string>()
  if (!builtinDirs) return out
  for (const dir of builtinDirs) {
    if (typeof dir === 'string' && dir) out.add(dir)
  }
  return out
}

/** NPM 安装副本目录名 plume-canvas__<dir> → 仓库目录名 <dir> */
function bareDir(name: string): string {
  return name.replace(/^[a-z0-9-]+__/, '')
}

/** 目录名是否属于项目自带清单（仓库目录名与 NPM 副本名两种形态都认） */
function isBuiltinDir(name: string, builtinDirs: ReadonlySet<string>): boolean {
  return builtinDirs.has(name) || builtinDirs.has(bareDir(name))
}

function normalizeRoots(root: string | PluginRoots | undefined): PluginRoots | undefined {
  if (!root) return undefined
  return typeof root === 'string' ? { global: root } : root
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory()
  } catch {
    return false
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile()
  } catch {
    return false
  }
}

async function readPkgJson(dir: string, readFile: PluginCatalogReadFile): Promise<PkgJson> {
  try {
    return JSON.parse(await readFile(path.join(dir, 'package.json'))) as PkgJson
  } catch {
    return {}
  }
}

/** 取 package.json 的 plume.web.entry / plume.server.entry（去 ./ 前缀；缺省/空 → undefined） */
function declaredEntryOf(section: { entry?: unknown } | undefined): string | undefined {
  const entry = section?.entry
  if (typeof entry !== 'string') return undefined
  const trimmed = entry.trim().replace(/^\.\//, '')
  return trimmed || undefined
}

/** 包内相对路径 → URL 路径（Windows 反斜杠转正斜杠，并去掉 ./ 前缀） */
function toUrlPath(rel: string): string {
  return rel.split(path.sep).join('/').replace(/^\.\//, '')
}

/** 相对插件目录解析入口，越出插件目录 → undefined */
function resolveInside(pkgDir: string, rel: string): string | undefined {
  const base = path.resolve(pkgDir)
  const abs = path.resolve(base, rel)
  const root = base.endsWith(path.sep) ? base : base + path.sep
  return abs.startsWith(root) ? abs : undefined
}

/** 两个根里出现过的插件目录名（并集，排好序；跳过 `.` / `_` 开头的临时目录） */
async function listPluginIds(roots: PluginRoots): Promise<string[]> {
  const ids = new Set<string>()
  for (const root of [roots.global, roots.packaged]) {
    if (!root) continue
    let names: string[]
    try {
      names = await fs.readdir(root)
    } catch {
      continue
    }
    for (const name of names) {
      if (name.startsWith('.') || name.startsWith('_')) continue
      if (await isDir(path.join(root, name))) ids.add(name)
    }
  }
  return [...ids].sort()
}

async function isNpmInstalledDir(dir: string, readFile: PluginCatalogReadFile): Promise<boolean> {
  const pkg = await readPkgJson(dir, readFile)
  return pkg.plume?.npmInstalled === true
}

/**
 * 单个插件实际生效的目录（与 cloud-server 的 pluginRoots 同口径）：
 * - 自带插件默认用随包那份（除非全局那份是 NPM 安装副本）；
 * - 非自带插件全局优先。
 */
async function resolvePluginDir(
  roots: PluginRoots,
  id: string,
  builtinDirs: ReadonlySet<string>,
  readFile: PluginCatalogReadFile,
): Promise<string | undefined> {
  if (id.startsWith('.') || id.startsWith('_') || id.includes('/') || id.includes('\\')) return undefined
  const globalDir = roots.global ? path.join(roots.global, id) : undefined
  const packagedDir = roots.packaged ? path.join(roots.packaged, id) : undefined
  const globalExists = globalDir ? await isDir(globalDir) : false
  const packagedExists = packagedDir ? await isDir(packagedDir) : false

  if (isBuiltinDir(id, builtinDirs)) {
    if (globalExists && globalDir && (await isNpmInstalledDir(globalDir, readFile))) return globalDir
    if (packagedExists) return packagedDir
    if (globalExists) return globalDir
    return undefined
  }
  if (globalExists) return globalDir
  if (packagedExists) return packagedDir
  return undefined
}

/**
 * 读一个包的**后台产物**（dist/server.js 或 dist/plugin-server.js），算它的 sha256。
 * 没有产物 / 读不出来 → undefined（缺了不报错：很多插件只有前端）。
 */
export async function readServerArtifact(
  pkgDir: string,
  pkgName: string,
  permissions: unknown,
  /** 配置里声明的后台入口（相对插件目录）；缺省才回退到 server.js / plugin-server.js */
  declaredEntry?: string,
  readFile: PluginCatalogReadFile = defaultReadFile,
): Promise<PluginCatalogEntry['server']> {
  const candidate = declaredEntry
    ? [path.join(pkgDir, declaredEntry)]
    : [path.join(pkgDir, 'dist', 'server.js'), path.join(pkgDir, 'dist', 'plugin-server.js')]
  for (const file of candidate) {
    let text: string
    try {
      text = await readFile(file)
    } catch {
      continue
    }
    return {
      /*
       * 地址保留**配置里的相对路径**（dist/server.js 不能砍成 server.js）：
       * 安装副本的根目录可能还有一份旧同名产物，保留目录后地址与新产物一一对应。
       */
      url: '/plugins/' + pkgName + '/' + toUrlPath(declaredEntry ?? path.relative(pkgDir, file)),
      sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
      ...(Array.isArray(permissions)
        ? { permissions: permissions.filter((p): p is string => typeof p === 'string') }
        : {}),
    }
  }
  return undefined
}

interface ResolvedWebEntry {
  ok: true
  /** 相对插件目录的入口路径（如 dist/web.js） */
  rel: string
  text: string
}
interface WebEntryError {
  ok: false
  reason: string
}

const MISSING_WEB_ENTRY_REASON =
  '缺少 plume.web.entry（要在 package.json 的 plume 段声明前端入口）'

/**
 * 解析前端入口并读出产物文本（目录清单与外部清单共用同一套规则）：
 * 1. 优先作者声明的 `plume.web.entry`（必须仍在插件目录内）；
 * 2. 没声明才扫 dist/：只认 .js（排除 .min.js），**排除后台半 server.js / plugin-server.js**，
 *    按文件名排序取第一个 —— 确定性，且不会把 plugin-hot-reload 的后台半当成前端。
 */
async function resolveWebEntry(
  pkgDir: string,
  declaredEntry: string | undefined,
  readFile: PluginCatalogReadFile,
): Promise<ResolvedWebEntry | WebEntryError> {
  if (declaredEntry) {
    const abs = resolveInside(pkgDir, declaredEntry)
    if (!abs) return { ok: false, reason: 'plume.web.entry 越出插件目录：' + declaredEntry }
    try {
      return { ok: true, rel: declaredEntry, text: await readFile(abs) }
    } catch {
      return { ok: false, reason: '声明的 plume.web.entry 不存在：' + declaredEntry }
    }
  }
  const distDir = path.join(pkgDir, 'dist')
  let files: string[]
  try {
    files = (await fs.readdir(distDir)).filter(
      (f) => f.endsWith('.js') && !f.endsWith('.min.js') && f !== 'server.js' && f !== 'plugin-server.js',
    )
  } catch {
    return { ok: false, reason: MISSING_WEB_ENTRY_REASON }
  }
  const file = files.sort()[0]
  if (!file) return { ok: false, reason: MISSING_WEB_ENTRY_REASON }
  try {
    return { ok: true, rel: 'dist/' + file, text: await readFile(path.join(distDir, file)) }
  } catch {
    return { ok: false, reason: MISSING_WEB_ENTRY_REASON }
  }
}

function classifyFormat(text: string, declaredFormat: 'umd' | 'esm' | undefined): 'umd' | 'esm' | undefined {
  const globalName = parseUmdGlobalName(text)
  return declaredFormat === 'esm' || (declaredFormat === undefined && !globalName && isSelfContainedEsm(text))
    ? 'esm'
    : globalName
      ? 'umd'
      : undefined
}

/**
 * 扫插件目录，生成插件管理要的清单（/plugin-catalog.json）。
 *
 * 入参 pluginsRoot 可以是单个目录，也可以是两级根（全局优先、随包兜底）。
 * 目录不存在/为空 → 空清单加 skipped 诊断，不抛错。
 */
export async function buildPluginCatalog(options: BuildPluginCatalogOptions = {}): Promise<PluginCatalog> {
  const plugins: PluginCatalogEntry[] = []
  const skipped: Array<{ file: string; reason: string }> = []
  const readFile = options.readFile ?? defaultReadFile
  const builtinDirs = normalizeBuiltinDirs(options.builtinDirs)
  const roots = normalizeRoots(options.pluginsRoot)
  if (!roots) {
    return { ok: true, version: 0, plugins, skipped: [{ file: '(未配置插件目录)', reason: '服务没有找到 packages/plugins' }] }
  }

  const names = await listPluginIds(roots)
  if (names.length === 0) {
    return { ok: true, version: 0, plugins, skipped: [{ file: roots.global, reason: '插件目录不存在或为空' }] }
  }

  for (const pkgName of names) {
    if (pkgName.startsWith('_') || pkgName.startsWith('.')) continue
    // 按插件解析实际目录：自带件默认随包，NPM 副本 / 非自带件全局优先
    const pkgDir = await resolvePluginDir(roots, pkgName, builtinDirs, readFile)
    if (!pkgDir) continue

    const pkg = await readPkgJson(pkgDir, readFile)
    const mc = pkg.plume ?? {}
    // 是否自带只看项目清单（调用方传入的 builtinDirs），不读插件自己的 plume.builtin。
    // 目录名有两种形态：仓库目录名与 NPM 安装副本（plume-canvas__…），两种都要认。
    const isBuiltin = isBuiltinDir(pkgName, builtinDirs)

    const id = pkgName
    const name = mc.pluginName ?? (pkg.name ?? pkgName).replace(/^@[^/]+\//, '')
    const title = mc.title ?? pkgName
    // 这个目录是不是"NPM 安装落盘的副本"（安装路由写进 package.json 的显式标记）
    const isNpmCopy = mc.npmInstalled === true
    const declaredEntry = declaredEntryOf(mc.web)

    const resolved = await resolveWebEntry(pkgDir, declaredEntry, readFile)
    if (!resolved.ok) {
      // 自带件即使尚未构建（dev 下由源码直接装配）也列出来，只读展示、url 留空。
      if (isBuiltin) {
        plugins.push({
          id,
          name,
          ...(typeof pkg.name === 'string' && pkg.name ? { pkg: pkg.name } : {}),
          title,
          ...(mc.description ? { description: mc.description } : {}),
          url: '',
          globalName: '',
          requiresGlobals: [],
          defaultInstalled: mc.defaultInstalled === true,
          builtin: true,
          ...(isNpmCopy ? { npmInstalled: true } : {}),
          ...(pkg.version ? { version: pkg.version } : {}),
        })
        continue
      }
      skipped.push({ file: pkgName, reason: resolved.reason })
      continue
    }

    const { rel: entryRel, text } = resolved
    // 判形态：作者声明优先（plume.web.format）；没写就按产物自己认。
    // UMD 走 <script> + window 全局；ESM 必须自包含（裸模块名在 data: URL 里解析不了）。
    const format = classifyFormat(text, mc.web?.format)
    if (!format) {
      skipped.push({
        file: pkgName,
        reason: '产物既不是可脚本加载的 UMD（无 PlumePlugin* 全局）、也不是自包含 ESM（有裸模块名 import 或没有顶层 export）',
      })
      continue
    }

    /**
     * 声明指向前端入口 → 这个插件没有后台半（用户 2026-11-25 实测）。
     * 只判 url/文件名不够：清单是插件管理页“后台 ✓ / ✗”的唯一来源。
     */
    const serverDecl = declaredEntryOf(mc.server)
    const server =
      serverDecl === declaredEntry
        ? undefined
        : await readServerArtifact(pkgDir, pkgName, mc.serverPermissions, serverDecl, readFile)

    const globalName = parseUmdGlobalName(text)
    const exp =
      format === 'umd' ? parseModuleExport(text, [pkgName, name, mc.pluginName ?? '']) : undefined
    const nodeTypes = parseNodeTypes(text)

    plugins.push({
      id,
      name,
      ...(typeof pkg.name === 'string' && pkg.name ? { pkg: pkg.name } : {}),
      title,
      ...(mc.description ? { description: mc.description } : {}),
      // 相对地址：与 ui 同源时直接能用；保留入口相对路径（dist/web.js 不砍成 web.js），
      // 安装副本根部可能还留着旧的同名产物，砍掉目录就会命中旧字节。
      url: '/plugins/' + pkgName + '/' + toUrlPath(entryRel),
      format,
      globalName: format === 'umd' ? (globalName ?? '') : '',
      ...(format === 'umd' && exp ? { moduleExport: exp } : {}),
      requiresGlobals: format === 'umd' ? parseRequiresGlobals(text) : [],
      // 默认安装是显式 opt-in；首启装哪些由项目的自带清单决定（见 builtinInstallIds）。
      defaultInstalled: mc.defaultInstalled === true,
      ...(isBuiltin ? { builtin: true } : {}),
      ...(server ? { server } : {}),
      ...(isNpmCopy ? { npmInstalled: true } : {}),
      ...(pkg.version ? { version: pkg.version } : {}),
      ...(nodeTypes.length > 0 ? { nodeTypes } : {}),
    })
  }

  // 按插件运行时名去重：NPM 装进来的前端半（id 形如 scope__name）与仓库里的源码包
  // 的 plume.pluginName 相同（如都是 showcase）。内核按插件名索引，清单里列两行是假的重复项。
  // 保留谁：优先保留 **NPM 装进来的那份**（npmInstalled 显式标记）——
  // 管理页的"卸载"会删掉该条对应的目录，指向 NPM 副本只删副本、不动作者的源码。
  const deduped: PluginCatalogEntry[] = []
  const seenName = new Map<string, number>()
  for (const p of plugins) {
    const prev = seenName.get(p.name)
    if (prev === undefined) {
      seenName.set(p.name, deduped.length)
      deduped.push(p)
    } else {
      const incumbent = deduped[prev]!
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

interface ManifestCandidate {
  name: string
  /** 目录型插件的目录；单文件插件为 undefined */
  dir?: string
  /** 单文件插件的绝对/完整路径 */
  flatFile?: string
}

async function listManifestCandidates(
  roots: PluginRoots,
  builtinDirs: ReadonlySet<string>,
  readFile: PluginCatalogReadFile,
): Promise<ManifestCandidate[]> {
  const names = new Set<string>()
  const rootDirs = [roots.global, roots.packaged].filter((r): r is string => !!r)
  for (const root of rootDirs) {
    let entries: string[]
    try {
      entries = await fs.readdir(root)
    } catch {
      continue
    }
    for (const name of entries) {
      if (name.startsWith('_') || name.startsWith('.')) continue
      names.add(name)
    }
  }
  const out: ManifestCandidate[] = []
  for (const name of [...names].sort()) {
    if (name.endsWith('.js') && !name.endsWith('.min.js')) {
      let flatFile: string | undefined
      for (const root of rootDirs) {
        const candidate = path.join(root, name)
        if (await isFile(candidate)) {
          flatFile = candidate
          break
        }
      }
      if (flatFile) out.push({ name, flatFile })
      continue
    }
    const dir = await resolvePluginDir(roots, name, builtinDirs, readFile)
    if (dir) out.push({ name, dir })
  }
  return out
}

/**
 * 扫描插件目录，生成外部 ESM 清单（/plugin-manifest.json）。
 *
 * 只收**能按 URL 当 ES 模块加载**的产物（顶层 export；UMD 会被拒）：
 * - 形态一：目录下直接放的单个 .js 文件；
 * - 形态二：<包>/dist 下的前端产物 —— 入口解析与清单同一套规则
 *   （优先 plume.web.entry，否则 dist 排序扫描并排除 server.js / plugin-server.js）。
 *
 * 冷启动自带件（builtinDirs 里的目录）不进外部清单：它们由应用冷启动装配，
 * 产物多为 external @plume-canvas/* 的 ESM，走 data: URL 解析不了裸模块名。
 * 例外：显式声明 plume.installable: true 的自带件（如 plugin-cloud-client）
 * 仍是可加载的独立 ESM，dev 的 /plugin-manifest.json 契约要求列出它。
 */
export async function buildPluginManifest(options: BuildPluginManifestOptions = {}): Promise<PluginManifestEntry[]> {
  const roots = normalizeRoots(options.pluginsRoot)
  if (!roots) return []
  const readFile = options.readFile ?? defaultReadFile
  const builtinDirs = normalizeBuiltinDirs(options.builtinDirs)
  const candidates = await listManifestCandidates(roots, builtinDirs, readFile)
  const out: PluginManifestEntry[] = []

  for (const candidate of candidates) {
    // 形态一：目录下直接放的单个 .js 文件（手写小插件试水）
    if (candidate.flatFile) {
      let text: string
      try {
        text = await readFile(candidate.flatFile)
      } catch {
        continue
      }
      if (!hasTopLevelExport(text)) continue
      out.push({ id: candidate.name.slice(0, -'.js'.length), url: '/plugins/' + candidate.name })
      continue
    }
    if (!candidate.dir) continue
    const { name, dir } = candidate

    const pkg = await readPkgJson(dir, readFile)
    const isBuiltin = isBuiltinDir(name, builtinDirs)
    // 冷启动自带件不进外部清单；显式 installable 的自带件（cloud-client）例外。
    if (isBuiltin && pkg.plume?.installable !== true) continue

    const declared = declaredEntryOf(pkg.plume?.web)
    const resolved = await resolveWebEntry(dir, declared, readFile)
    if (!resolved.ok) continue
    if (!hasTopLevelExport(resolved.text)) continue

    // 入口在 dist 下 → URL 用 dist 内相对路径（/plugins/<dir>/<file>）；
    // 入口在 dist 外 → 保留相对插件目录的路径（资源路由会先按原路径找）。
    const entryAbs = path.resolve(dir, resolved.rel)
    const distDir = path.join(dir, 'dist')
    const relToDist = path.relative(distDir, entryAbs)
    const inDist = !!relToDist && !relToDist.startsWith('..') && !path.isAbsolute(relToDist)
    const urlRel = toUrlPath(inDist ? relToDist : path.relative(dir, entryAbs))

    let id = name
    if (typeof pkg.name === 'string' && pkg.name) id = pkg.name.replace(/^@[^/]+\//, '')
    out.push({ id, url: '/plugins/' + name + '/' + urlRel })
  }
  return out
}
