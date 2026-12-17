/**
 * 全局红线（用户口径 2026-11-06）：仓库源码（apps/ + packages/）禁止再用浏览器原生
 * confirm / alert / prompt。
 *
 * 为什么做成全仓扫描而不是逐组件单测：这类回退往往是「临时加一行 window.confirm」引入的，
 * 逐组件测很难覆盖到新文件；扫一遍源码最直接。测试、注释、backup 与依赖目录跳过。
 *
 * 允许的例外只有两类（都在本文件的 EXCEPTIONS 里点名）：
 * - 反馈服务自己的方法名 confirm / prompt / alert（不是在调浏览器全局）；
 * - 调试窗口测试桩里注入的 alert 回调（纯逻辑接口，不是浏览器全局）。
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
/** 代码根：apps 与 packages 都是产品源码；docs/backup 不在其中。 */
const codeRoots = [path.join(repoRoot, 'apps'), path.join(repoRoot, 'packages')]
const SOURCE_EXT = new Set(['.ts', '.tsx', '.vue', '.js', '.mjs'])

/** 明确允许出现的文件（相对仓库根、统一用 / 分隔） */
const EXCEPTIONS = new Set([
  // 统一服务的定义处：这里的 confirm / prompt / alert 是服务方法名
  'packages/engine/vue-render/src/contracts/feedback.ts',
  // 调试窗口的纯逻辑接口：deps.alert 由调用方注入，不是浏览器全局
  'packages/plugins/plugin-node-ui/src/debugWindow.ts',
])

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    // assets = 已构建产物（cloud-server/assets 里那份旧 bundle）；源码扫描只看 src。
    if (name === 'node_modules' || name === 'dist' || name === 'assets' || name === '__tests__' || name === 'e2e') continue
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) {
      // backup 跳过；`.plume` / `.plume-backup-*` 是后台运行数据（git 忽略），
      // 里面的东西是画布数据与 Agent 技能脚本副本，不是产品源码。
      if (name === 'backup' || name === '.plume' || name.startsWith('.plume-backup-')) continue
      walk(full, out)
    } else if (SOURCE_EXT.has(path.extname(name))) {
      out.push(full)
    }
  }
  return out
}

/** 去掉注释，避免文档里写“禁止 window.confirm”被当成违规 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

/**
 * notDefinition：命中处是「函数定义」时不算违规（见下方 isDefinition）。
 * 只有裸调用那三条需要它 —— window./globalThis. 那六条不可能是定义。
 */
const PATTERNS: Array<{ name: string; re: RegExp; notDefinition?: boolean }> = [
  { name: 'window.confirm', re: /\bwindow\s*\.\s*confirm\s*\(/ },
  { name: 'window.alert', re: /\bwindow\s*\.\s*alert\s*\(/ },
  { name: 'window.prompt', re: /\bwindow\s*\.\s*prompt\s*\(/ },
  { name: 'globalThis.confirm', re: /\bglobalThis\s*\.\s*confirm\s*\(/ },
  { name: 'globalThis.alert', re: /\bglobalThis\s*\.\s*alert\s*\(/ },
  { name: 'globalThis.prompt', re: /\bglobalThis\s*\.\s*prompt\s*\(/ },
  /**
   * 裸调用：排除对象方法与**函数定义**。
   *
   * 为什么要在前面多排除 `function` / 方法名声明：
   * `function confirm(): void {` 里 `confirm` 前面是「空格」，而空格匹配 `[^\w.$]` ——
   * 于是**自定义一个叫 confirm 的函数**也会被当成原生弹窗调用（2026-12-17 误报：
   * A2UIConfirmation.vue 的 `function confirm()` 是它自己的审批确认函数，不碰 window）。
   * 真正要拦的是「直接调全局 confirm()」，定义处不算调用。
   */
  { name: '裸 confirm()', re: /(^|[^\w.$])confirm\s*\(/m, notDefinition: true },
  { name: '裸 alert()', re: /(^|[^\w.$])alert\s*\(/m, notDefinition: true },
  { name: '裸 prompt()', re: /(^|[^\w.$])prompt\s*\(/m, notDefinition: true },
]

/** 命中处是不是「函数定义 / 声明」而不是调用：`function confirm(`、`const confirm = (`、方法简写 `confirm() {` */
const DEFINITION_RE = /(?:function\s+|const\s+|let\s+|var\s+|async\s+function\s+|async\s+)\s*$/
/** 命中处紧跟着的下一个非空字符是 `{` = 方法简写定义（`confirm() {`），不是调用 */
function isDefinition(code: string, matchIndex: number, matchLength: number): boolean {
  const before = code.slice(Math.max(0, matchIndex - 30), matchIndex)
  if (DEFINITION_RE.test(before)) return true
  const after = code.slice(matchIndex + matchLength, matchIndex + matchLength + 12)
  return /^\s*:\s*[\w<>\[\]|&, ]*\s*\{/.test(after) || /^\s*\)\s*:\s*[\w<>\[\]|&, ]*\s*\{/.test(after)
}

describe('全仓禁止浏览器原生弹窗', () => {
  const files = codeRoots.flatMap((root) => walk(root))

  it('扫描到了真实源码（防止路径写错导致空扫描白白通过）', () => {
    expect(files.length).toBeGreaterThan(200)
  })

  it('没有 window/globalThis 上的 confirm / alert / prompt', () => {
    const hits: string[] = []
    for (const file of files) {
      const rel = path.relative(repoRoot, file).split(path.sep).join('/')
      if (EXCEPTIONS.has(rel)) continue
      const code = stripComments(readFileSync(file, 'utf-8'))
      for (const { name, re } of PATTERNS.slice(0, 6)) {
        if (re.test(code)) hits.push(rel + ' → ' + name)
      }
    }
    expect(hits, '请改用 ctx.get<FeedbackService>(\'feedback\') 或 feedbackService()').toEqual([])
  })

  it('没有裸 confirm() / alert() / prompt() 调用', () => {
    const hits: string[] = []
    for (const file of files) {
      const rel = path.relative(repoRoot, file).split(path.sep).join('/')
      if (EXCEPTIONS.has(rel)) continue
      const code = stripComments(readFileSync(file, 'utf-8'))
      for (const { name, re } of PATTERNS.slice(6)) {
        const m = re.exec(code)
        if (!m) continue
        // 定义处不算调用（自定义同名函数不是原生弹窗）
        if (isDefinition(code, m.index + (m[1]?.length ?? 0), m[0].length - (m[1]?.length ?? 0))) continue
        hits.push(rel + ' → ' + name)
      }
    }
    expect(hits).toEqual([])
  })
})
