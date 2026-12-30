/**
 * 管理令牌覆盖守卫。
 *
 * ## 为什么需要这条
 *
 * 后台现在按「每条路由自己的声明」鉴权：**写接口默认都要登录**，只有显式列出的
 * 公开写例外不用（登录 / 在场心跳 / 动作文案 / 本地测试模型）。调用方漏带凭据的表现
 * 是「某个功能点下去就 403」，而且报错常常只说「请求失败」。
 *
 * 真实踩到的三次：复制画布（projectsApi 裸 fetch）、导出节点包（nodePack 裸 fetch）、
 * showcase 测试台（整段没令牌，已随该插件移除）；另有底栏 KV 写入打到跨源 baseUrl
 * 时漏带令牌 / cookie。都是这里能提前抓到的。
 *
 * ## 怎么判
 *
 * 扫源码（不扫测试 / 构建产物 / 文档），找写方法的请求调用（POST / PUT / PATCH / DELETE）：
 *   1. 路径可能是字面量 `/api/...`，也可能是同文件常量 / 路径函数拼出来的（如
 *      `base + ACTIONS_PATH`、`presetPathOf(...)`、`urlFor(...)`），两种都要认；
 *   2. 不是后台明确公开的写例外（登录 / 在场心跳 / 动作文案 / 本地测试模型）；
 *   3. 要求所在请求块 / 所在函数 / 可追溯的 withAdminToken 包装函数里带凭据
 *      （withAdminToken、x-admin-token、x-task-token，或跨源写请求的 credentials: 'include'）。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const uiPkg = resolve(here, '../..') // apps/web
const repoRoot = resolve(uiPkg, '../..')
const packagesDir = resolve(repoRoot, 'packages')

/**
 * 后台明确公开的写例外（与 apps/server 的鉴权审计保持一致）。
 *
 * 写接口默认都要令牌，所以这里不抄「受保护前缀」；只列**放行**的例外。
 */
const PUBLIC_WRITE_PATHS: RegExp[] = [
  /^\/api\/auth\//,
  /^\/api\/plugin-presence\//, // 只收本机回环（路由里自校验 Host）
  /^\/api\/actions\/labels$/, // 只读计算文案：不建任务、不读写文件、不扣费
  /^\/api\/test-model\//, // 本地测试模型端点：Agent 对话走它
]

/** 递归收集源码（跳过测试 / 构建产物 / node_modules） */
function collect(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '__tests__') continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) collect(p, out)
    else if (/\.(ts|vue|mjs|js)$/.test(name) && !/\.test\./.test(name)) out.push(p)
  }
  return out
}

/** 这一行是不是真的把凭据放进了请求（不含注释、不含纯 import） */
function isAuthUseLine(line: string): boolean {
  if (/^\s*(\*|\/\/)/.test(line)) return false
  if (/^\s*import\b/.test(line)) return false
  return (
    /withAdminToken\s*\(|ADMIN_TOKEN_HEADER\]?\s*[=,)]|['"]x-admin-token['"]\s*:|['"]x-task-token['"]\s*:|credentials\s*:\s*['"]include['"]/.test(
      line,
    )
  )
}

/**
 * 找「包装函数」：定义体里真的带凭据的 function 声明或箭头函数常量。
 *
 * 允许泛型 `async function req<T>(`；箭头函数覆盖 `const doFetch = (url, init) => ...`。
 */
function wrapperNamesOf(src: string): string[] {
  const lines = src.split(/\r?\n/)
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fn =
      /(?:export\s+)?function\s+([A-Za-z0-9_$]+)\s*(?:<[^>]*>)?\s*\(/.exec(line) ??
      /(?:export\s+)?(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>/.exec(
        line,
      )
    if (!fn) continue
    const body = lines.slice(i, i + 16).join('\n')
    if (body.split('\n').some(isAuthUseLine) || /withAdminToken\s*\(/.test(body)) out.push(fn[1]!)
  }
  return out
}

/**
 * 从文本里抽出站内 `/api/...` 路径。
 *
 * 要求 `/api/` 前面是引号/空白/括号/加号等边界，避免把第三方地址
 * `https://ark.cn-beijing.volces.com/api/v3` 误认成后台接口。
 */
function extractApiPath(text: string): string | undefined {
  return /(?:^|['"`\s(+])(\/api\/[A-Za-z0-9_\-/:${}.]*)/.exec(text)?.[1]
}

/**
 * 同文件里「定义值/函数体含站内 /api/」的符号名 → 它对应的路径。
 * 用来识别 `base + ACTIONS_PATH` / `presetPathOf(...)` / `urlFor(...)` 这类非字面量路径，
 * 以及把 `/api/plugin-presence/*` 这类公开写例外解析出来。
 */
function apiSymbolsOf(lines: string[]): Map<string, string> {
  const names = new Map<string, string>()
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const constM =
      /(?:export\s+)?(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*(?::[^=]+)?=\s*(.+)$/.exec(line)
    if (constM) {
      const rhs = constM[2]!
      const direct = extractApiPath(rhs)
      if (direct) names.set(constM[1]!, direct)
      else if (/=>|\bfunction\b/.test(rhs)) {
        const fromBody = extractApiPath(lines.slice(i, i + 12).join('\n'))
        if (fromBody) names.set(constM[1]!, fromBody)
      }
    }
    const fnM = /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/.exec(line)
    if (fnM) {
      const fromBody = extractApiPath(lines.slice(i, i + 20).join('\n'))
      if (fromBody) names.set(fnM[1]!, fromBody)
    }
  }
  return names
}

/** 向上找最近的 function 声明，并截到下一个顶层 function 之前（避免把后面函数的令牌算进来） */
function ownerBodyOf(lines: string[], at: number): string {
  let start = 0
  for (let k = at; k >= 0; k--) {
    if (/^\s*(?:export\s+)?(?:async\s+)?function\s+[A-Za-z0-9_$]+\s*(?:<[^>]*>)?\s*\(/.test(lines[k]!)) {
      start = k
      break
    }
  }
  let end = lines.length
  for (let k = start + 1; k < lines.length; k++) {
    if (/^(?:export\s+)?(?:async\s+)?function\s+[A-Za-z0-9_$]+\s*(?:<[^>]*>)?\s*\(/.test(lines[k]!)) {
      end = k
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

interface SourceFile {
  rel: string
  src: string
}

function collectOffenders(files: SourceFile[]): string[] {
  const wrappers = [...new Set(files.flatMap((f) => wrapperNamesOf(f.src)))]
  const offenders: string[] = []

  for (const file of files) {
    const lines = file.src.split(/\r?\n/)
    const symbols = apiSymbolsOf(lines)

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      if (/^\s*(\*|\/\/)/.test(line)) continue
      if (!/method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/i.test(line)) continue

      // 找最近的一行请求调用（方法字段通常在 fetch 调用块里）
      const from = Math.max(0, i - 6)
      const to = Math.min(lines.length, i + 7)
      let best = -1
      let bestDist = Infinity
      for (let k = from; k < to; k++) {
        const l = lines[k]!
        if (/^\s*(\*|\/\/)/.test(l)) continue
        if (!/\b(fetch|doFetch|f|this\.json|this\.request|request|req|json|post|put)\s*\(/.test(l)) continue
        const d = Math.abs(k - i)
        if (d < bestDist) {
          bestDist = d
          best = k
        }
      }
      if (best < 0) continue

      const block = lines.slice(Math.max(0, best - 2), Math.min(lines.length, i + 4)).join('\n')

      // 路径：先看块内字面量 /api/...，再看是否引用了同文件的 API 常量/路径函数
      let path = extractApiPath(block)
      if (!path) {
        const ids = block.match(/\b[A-Za-z_$][\w$]*\b/g) ?? []
        const hit = ids.find((id) => symbols.has(id))
        if (!hit) continue
        path = symbols.get(hit)!
      }
      if (PUBLIC_WRITE_PATHS.some((re) => re.test(path))) continue

      // ① 同一请求块里带凭据；② 调用可追溯的包装函数；③ 所在函数体里统一带凭据
      const authBlock = lines
        .slice(Math.max(0, best - 4), Math.min(lines.length, i + 8))
        .join('\n')
      if (authBlock.split('\n').some(isAuthUseLine)) continue
      if (wrappers.some((w) => new RegExp('\\b' + w + '\\s*\\(').test(authBlock))) continue
      if (ownerBodyOf(lines, best).split('\n').some(isAuthUseLine)) continue

      const hit = file.rel + ':' + (best + 1) + '  ' + lines[best]!.trim()
      if (!offenders.includes(hit)) offenders.push(hit)
    }
  }

  return offenders
}

function toSourceFiles(files: string[]): SourceFile[] {
  return files.map((file) => ({
    rel: file.replace(repoRoot, '').replace(/\\/g, '/'),
    src: readFileSync(file, 'utf8'),
  }))
}

describe('管理令牌覆盖：受保护路径的调用都带凭据', () => {
  it('★ 没有漏带令牌的请求调用点', () => {
    const roots = [join(uiPkg, 'src'), join(packagesDir, 'plugins')]
    const files = roots.flatMap((r) => collect(r))
    const offenders = collectOffenders(toSourceFiles(files))
    expect(
      offenders,
      '这些写请求打的是后台受保护接口，但所在文件没有统一加令牌：\n' + offenders.join('\n'),
    ).toEqual([])
  })

  it('守卫能识别常量 / 路径函数拼出来的写请求，并放行带凭据与公开写例外', () => {
    const base = `
const ACTIONS_PATH = '/api/kv/config/actions'
function presetPathOf(x) { return '/api/kv/config/' + x }
async function save(list, f) {
  const res = await f(baseUrl + ACTIONS_PATH, { method: 'PUT', headers: { 'content-type': 'application/json' } })
  return res
}
`
    expect(collectOffenders([{ rel: 'bad.ts', src: base }])).toContain("bad.ts:5  const res = await f(baseUrl + ACTIONS_PATH, { method: 'PUT', headers: { 'content-type': 'application/json' } })")

    const fixed = base.replace(
      "headers: { 'content-type': 'application/json' }",
      "headers: withAdminToken({ 'content-type': 'application/json' }), credentials: 'include'",
    )
    expect(collectOffenders([{ rel: 'good.ts', src: fixed }])).toEqual([])

    const presetFixed = `
function presetPathOf(x) { return '/api/kv/config/' + x }
async function save(list, f) {
  const res = await fetch(baseUrl + presetPathOf('image'), {
    method: 'PUT',
    headers: withAdminToken({ 'content-type': 'application/json' }),
  })
  return res
}
`
    expect(collectOffenders([{ rel: 'preset.ts', src: presetFixed }])).toEqual([])

    const publicWrite = `
async function labels(f) {
  const res = await fetch('/api/actions/labels', { method: 'POST', headers: withAdminToken({}) })
  return res
}
`
    expect(collectOffenders([{ rel: 'public.ts', src: publicWrite }])).toEqual([])
  })
})
