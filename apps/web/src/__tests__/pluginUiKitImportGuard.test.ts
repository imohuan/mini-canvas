/**
 * 业务插件只能用 ui 目录按名取组件，不能直接 import @plume-canvas/ui-kit。
 *
 * 默认主题（plugin-theme-components）是 shadcn 组件登记进 `ui` 目录的唯一所有者，
 * 登记时包了 withComponentConfig（全局尺寸配置）与调试标记。业务插件直接 import
 * 组件库，就绕过了这两层 —— 设置里改控件尺寸不生效，换主题也换不掉。
 *
 * 规则：
 * - 扫 packages/plugins/<插件>/src 下的 .ts/.vue（跳过 __tests__ 与 node_modules）；
 * - 允许 `import type` / `export type`（以及纯 `{ type X }` 的具名导入，类型可擦除）；
 * - plugin-theme-components 整个包放行（它负责登记组件、本就是组件库的使用者）；
 * - 其它插件任何非类型 import（含子路径、动态 import()、require()、副作用 import）都报错，
 *   输出「文件:行号 :: 原行」。
 *
 * 最小例外表见 ALLOWED_RUNTIME_IMPORTS（每条都要写清理由，不允许放行整个插件）。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
// apps/web/src/__tests__ → 仓库根
const REPO_ROOT = resolve(HERE, '../../../..')
const PLUGINS_DIR = join(REPO_ROOT, 'packages', 'plugins')

/** 主题/组件库所有者：唯一允许直接引 @plume-canvas/ui-kit 的插件包。 */
const THEME_OWNER_PACKAGE = '@plume-canvas/plugin-theme-components'

/**
 * 最小例外表：路径相对 packages/plugins（统一用 / 分隔）。
 *
 * 只放行单个文件并写明理由；新增例外必须是真的没有宿主上下文、只能自带组件库的场景。
 */
const ALLOWED_RUNTIME_IMPORTS = new Map<string, string>([
  [
    'plugin-agent/src/ui/render/a2uiUi.ts',
    'A2UI 的 <plume-*> 外壳会打包进沙箱 iframe 独立 IIFE（见 vite.a2ui.ts / HtmlCardFrame.vue），' +
      'iframe 里没有宿主、没有 CanvasProvider，也没有默认主题登记的 ui 目录，必须自带这 9 个组件；' +
      '有宿主上下文时该入口仍优先走 useUiComponent。',
  ],
])

interface ImportHit {
  /** 1-based 行号 */
  line: number
  /** 命中的原行文本（trim 后） */
  text: string
}

interface PkgJson {
  name?: string
}

function readPkg(pluginDir: string): PkgJson {
  try {
    return JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8')) as PkgJson
  } catch {
    return {}
  }
}

/** 递归收集生产源码（.ts/.vue），跳过测试目录、node_modules、构建产物。 */
function collectSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === 'node_modules' || entry.name === 'dist') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectSources(full, out)
    else if (/\.(ts|vue)$/.test(entry.name)) out.push(full)
  }
  return out
}

/**
 * 把注释替换成等长空白（保留换行），避免注释/文档里的示例被误判成 import。
 * 字符串保留原样（import 来源本身就在字符串里）。
 */
function stripComments(source: string): string {
  let out = ''
  let i = 0
  let state: 'code' | 'single' | 'double' | 'template' | 'line' | 'block' | 'html' = 'code'
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line'
        out += '  '
        i += 2
      } else if (ch === '/' && next === '*') {
        state = 'block'
        out += '  '
        i += 2
      } else if (source.startsWith('<!--', i)) {
        state = 'html'
        out += '    '
        i += 4
      } else if (ch === "'") {
        state = 'single'
        out += ch
        i += 1
      } else if (ch === '"') {
        state = 'double'
        out += ch
        i += 1
      } else if (ch === '`') {
        state = 'template'
        out += ch
        i += 1
      } else {
        out += ch
        i += 1
      }
      continue
    }
    if (state === 'line') {
      if (ch === '\n') {
        state = 'code'
        out += '\n'
      } else {
        out += ' '
      }
      i += 1
      continue
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') {
        state = 'code'
        out += '  '
        i += 2
      } else {
        out += ch === '\n' ? '\n' : ' '
        i += 1
      }
      continue
    }
    if (state === 'html') {
      if (source.startsWith('-->', i)) {
        state = 'code'
        out += '   '
        i += 3
      } else {
        out += ch === '\n' ? '\n' : ' '
        i += 1
      }
      continue
    }
    // 字符串内部：原样保留，处理转义
    if (state === 'single' || state === 'double' || state === 'template') {
      if (ch === '\\') {
        out += ch + (next ?? '')
        i += 2
        continue
      }
      if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"') || (state === 'template' && ch === '`')) {
        state = 'code'
      }
      out += ch
      i += 1
    }
  }
  return out
}

/** 只要 import 子句里出现一个非 `type` 的具名绑定，就是运行时导入。 */
function isTypeOnlyClause(clause: string): boolean {
  const trimmed = clause.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false
  const parts = trimmed
    .slice(1, -1)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length > 0 && parts.every((part) => /^type\s+/.test(part))
}

/**
 * 找出一段源码里对 '@plume-canvas/ui-kit'（含子路径）的运行时导入。
 * 返回行号 + 原行文本，供测试报错直接指出位置。
 */
function findRuntimeUiKitImports(source: string): ImportHit[] {
  const code = stripComments(source)
  const originalLines = source.split(/\r?\n/)
  const lineOf = (index: number): number => {
    let line = 1
    for (let i = 0; i < index; i++) if (code[i] === '\n') line += 1
    return line
  }
  const hits = new Map<number, ImportHit>()
  const add = (index: number): void => {
    const line = lineOf(index)
    if (hits.has(line)) return
    hits.set(line, { line, text: (originalLines[line - 1] ?? '').trim() })
  }

  // 1) 静态 import/export ... from '...'（跨行具名导入也算一次，行号记在 import/export 起始行）
  const staticRe =
    /(?:^|[;}])[ \t]*(import|export)\s+([^;'"`]*?)\s+from\s*['"](@plume-canvas\/ui-kit(?:\/[^'"\n]*)?)['"]/gm
  for (const match of code.matchAll(staticRe)) {
    const keywordAt = match[0].search(/\b(?:import|export)\b/)
    const statement = match[0].slice(keywordAt)
    // `import type ...` / `export type ...`，或整条具名子句全是 `type X`
    if (/^(?:import|export)\s+type\b/.test(statement)) continue
    if (isTypeOnlyClause(match[2])) continue
    add((match.index ?? 0) + keywordAt)
  }

  // 2) 副作用 import '@plume-canvas/ui-kit...'
  const sideEffectRe = /(?:^|[;}])[ \t]*import\s+['"](@plume-canvas\/ui-kit(?:\/[^'"\n]*)?)['"]/gm
  for (const match of code.matchAll(sideEffectRe)) {
    add((match.index ?? 0) + match[0].search(/\bimport\b/))
  }

  // 3) 动态 import('...') / require('...')
  const dynamicRe = /\b(?:import|require)\s*\(\s*['"](@plume-canvas\/ui-kit(?:\/[^'"\n]*)?)['"]\s*\)/g
  for (const match of code.matchAll(dynamicRe)) add(match.index ?? 0)

  return [...hits.values()].sort((a, b) => a.line - b.line)
}

describe('业务插件不直接 import @plume-canvas/ui-kit（走 ui 目录按名取件）', () => {
  it('扫描器自检：能认出运行时导入，放行 type-only 与注释', () => {
    const sample = [
      "import type { Button } from '@plume-canvas/ui-kit'", // 1 允许
      "import { Input } from '@plume-canvas/ui-kit/componentConfig'", // 2 命中（子路径）
      "// import { Card } from '@plume-canvas/ui-kit'", // 3 注释忽略
      "const load = () => import('@plume-canvas/ui-kit')", // 4 命中（动态）
      "import { type Badge, Button } from '@plume-canvas/ui-kit'", // 5 命中（混入运行时）
      'import {', // 6 命中（跨行）
      '  Select,',
      "} from '@plume-canvas/ui-kit'",
      "import { type Label } from '@plume-canvas/ui-kit'", // 9 允许
      "export * from '@plume-canvas/ui-kit'", // 10 命中
      "import '@plume-canvas/ui-kit/styles.css'", // 11 命中（副作用）
      "const req = require('@plume-canvas/ui-kit')", // 12 命中（require）
    ].join('\n')
    expect(findRuntimeUiKitImports(sample).map((hit) => hit.line)).toEqual([2, 4, 5, 6, 10, 11, 12])
  })

  it('除主题所有者与最小例外外，没有插件源码直接 import @plume-canvas/ui-kit', () => {
    const offenders: string[] = []
    for (const dirName of readdirSync(PLUGINS_DIR)) {
      const pluginDir = join(PLUGINS_DIR, dirName)
      if (!statSync(pluginDir).isDirectory()) continue
      if (!existsSync(join(pluginDir, 'package.json'))) continue
      if (readPkg(pluginDir).name === THEME_OWNER_PACKAGE) continue
      const srcDir = join(pluginDir, 'src')
      if (!existsSync(srcDir)) continue
      for (const file of collectSources(srcDir)) {
        const rel = relative(PLUGINS_DIR, file).split(sep).join('/')
        if (ALLOWED_RUNTIME_IMPORTS.has(rel)) continue
        const source = readFileSync(file, 'utf8')
        for (const hit of findRuntimeUiKitImports(source)) {
          offenders.push(`${rel}:${hit.line} :: ${hit.text}`)
        }
      }
    }
    expect(
      offenders,
      '业务插件绕过了 ui 目录（请用 useUiComponent 按名取件）：\n' + offenders.join('\n'),
    ).toEqual([])
  })
})
