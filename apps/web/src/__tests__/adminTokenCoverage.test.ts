/**
 * 管理令牌覆盖守卫。
 *
 * ## 为什么需要这条
 *
 * 后台现在按「每条路由自己的声明」鉴权：**写接口默认都要登录**，只有显式列出的
 * 公开写例外不用（登录 / 在场心跳 / 动作文案 / 本地测试模型）。调用方漏带令牌的表现
 * 是「某个功能点下去就 403」，而且报错常常只说「请求失败」。
 *
 * 真实踩到的三次：复制画布（projectsApi 裸 fetch）、导出节点包（nodePack 裸 fetch）、
 * showcase 测试台（整段没令牌，已随该插件移除）。都是这里能提前抓到的。
 *
 * ## 怎么判
 *
 * 扫源码（不扫测试 / 构建产物 / 文档），找同时满足这几个条件的请求：
 *   1. 打的是 `/api/...` 的**写方法**（POST / PUT / PATCH / DELETE，缺省按 GET）；
 *   2. 不是后台明确公开的写例外（登录 / 在场心跳 / 动作文案 / 本地测试模型）；
 *   3. 这一行是**请求调用**（fetch / doFetch / json / request / req）。
 * 然后要求：要么同一块里带令牌，要么调用了可追溯到 withAdminToken 的包装函数，
 * 要么所在函数体里有一处统一加令牌的出口。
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
 * 写接口默认都要令牌，所以这里不再抄一份「受保护前缀」；只列**放行**的例外。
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

/**
 * 找「包装函数」：定义体里真的调用了 withAdminToken 的那些函数名。
 *
 * 为什么不能只看名字：某个带令牌的包装函数若被改成 `return extra`（不带令牌），
 * 调用点看起来仍然像有包装，守卫就失效了。所以包装必须**可追溯到**真正的
 * withAdminToken 调用 —— 定义后 12 行内出现它才算数（包装函数都很短）。
 */
function wrapperNamesOf(src: string): string[] {
  const lines = src.split(/\r?\n/)
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    // 允许泛型：`async function req<T>(` —— 漏掉 `<T>` 会让所有泛型出口函数认不出来
    const m = /(?:export\s+)?function\s+([A-Za-z0-9_$]+)\s*(?:<[^>]*>)?\s*\(/.exec(lines[i]!)
    if (!m) continue
    const body = lines.slice(i, i + 12).join('\n')
    if (/withAdminToken\s*\(/.test(body)) out.push(m[1]!)
  }
  return out
}

/** 这一行是不是真的把令牌放进了请求头（不含注释、不含纯 import） */
function isAuthUseLine(line: string): boolean {
  if (/^\s*(\*|\/\/)/.test(line)) return false
  if (/^\s*import\b/.test(line)) return false
  return /withAdminToken\s*\(|ADMIN_TOKEN_HEADER\]?\s*[=,)]|['"]x-admin-token['"]\s*:|['"]x-task-token['"]\s*:/.test(line)
}

describe('管理令牌覆盖：受保护路径的调用都带令牌', () => {
  it('★ 没有漏带令牌的请求调用点', () => {
    const roots = [join(uiPkg, 'src'), join(packagesDir, 'plugins')]
    const files = roots.flatMap((r) => collect(r))
    // 全仓扫一遍「包装函数名」：定义体里真的调用了 withAdminToken 的才算
    const allWrappers = [...new Set(files.flatMap((f) => wrapperNamesOf(readFileSync(f, 'utf8'))))]

    const offenders: string[] = []
    for (const file of files) {
      const src = readFileSync(file, 'utf8')
      const lines = src.split(/\r?\n/)
      const wrappers = allWrappers
      /** 这个行号落在哪个函数的定义体里（往上找最近的一个 function 声明） */
      const ownerOf = (at: number): { start: number; end: number } => {
        let start = 0
        for (let k = at; k >= 0; k--) {
          if (/^\s*(export\s+)?(async\s+)?function\s+[A-Za-z0-9_$]+\s*(?:<[^>]*>)?\s*\(/.test(lines[k]!)) { start = k; break }
        }
        return { start, end: lines.length }
      }
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!
        if (/^\s*(\*|\/\/)/.test(line)) continue // 注释里提到路径不算
        const pathMatch = /\/api\/[A-Za-z0-9_\-/:${}.]*/.exec(line)
        if (!pathMatch) continue
        const path = pathMatch[0]
        // 只关心「真的发请求」的行
        if (!/\b(fetch|doFetch|this\.json|this\.request|req)\s*\(/.test(line)) continue
        // 看**整个调用块**（fetch(...) 的 headers 通常写在后面几行），不只这一行
        const block = lines.slice(i, i + 8).join('\n')
        // 只管**写方法**：GET/HEAD 不需要令牌（后台读接口公开）
        const m = /method:\s*['"]([A-Z]+)['"]/.exec(block)
        const method = (m?.[1] ?? 'GET').toUpperCase()
        if (method === 'GET' || method === 'HEAD') continue
        // 后台明确公开的写例外不要求令牌
        if (PUBLIC_WRITE_PATHS.some((re) => re.test(path))) continue
        // ① 同一块里直接把令牌写进头；② 调用了可追溯的包装函数 —— 直接算覆盖
        if (block.split('\n').some((l) => isAuthUseLine(l))) continue
        if (wrappers.some((w) => new RegExp('\\b' + w + '\\s*\\(').test(block))) continue
        // ③ 所在函数体里有令牌（统一出口那种：函数里只写一次，所有调用都受益）
        const fn = ownerOf(i)
        const fnBody = lines.slice(fn.start, fn.end).join('\n')
        if (isAuthUseLine(fnBody)) continue
        const rel = file.replace(repoRoot, '').replace(/\\/g, '/')
        offenders.push(rel + ':' + (i + 1) + '  ' + line.trim())
      }
    }

    expect(
      offenders,
      '这些写请求打的是后台受保护接口，但所在文件没有统一加令牌：\n' + offenders.join('\n'),
    ).toEqual([])
  })
})
