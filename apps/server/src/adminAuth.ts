/**
 * 管理令牌：从固定环境变量或数据目录里的文件取一个 64 位 hex 令牌。
 *
 * 固定令牌优先：设了就不读也不写文件，避免「改了文件为什么没用」。
 * 比较一律走 timingSafeEqual；长度不同先返回 bad，避免它抛异常。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { AuditAction } from './audit.js'

export interface AdminAuth {
  readonly token: string
  readonly tokenFile: string | null
  readonly source: 'file' | 'env' | 'disabled'
  verify(v: string | undefined): 'ok' | 'missing' | 'bad'
}

/** 一条受保护路由的鉴权声明（由注册场给出） */
export type RouteAuthDecl = 'admin' | 'public'

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * 宿主直挂、不在插件注册场里的**公开写接口**（明确例外，必须逐个列）。
 *
 * 目前只有本地测试模型端点：Agent 对话走它，不登录也要能用。
 * 其余宿主直挂写接口（`/api/publish`、`/api/updates/*` 等）都按「写方法要登录」处理。
 */
export const PUBLIC_HOST_DIRECT_WRITE_PREFIXES = ['/api/test-model/'] as const

/**
 * 这条请求要不要登录。
 *
 * - 路由显式 `public` → 不要；
 * - 路由显式 `admin` → 要；
 * - 路由未声明（宿主直挂、不在注册场里）→ 读方法放行；写方法默认要，
 *   只有 `PUBLIC_HOST_DIRECT_WRITE_PREFIXES` 里的例外放行。
 *
 * 插件路由（含 adopt 搬进来的）都由注册场给出显式声明，不落到最后一个分支。
 */
export function needsAuthFor(
  method: string,
  pathname: string,
  decl: RouteAuthDecl | undefined,
): boolean {
  if (decl === 'public') return false
  if (decl === 'admin') return true
  if (!WRITE_METHODS.has(method.toUpperCase())) return false
  return !PUBLIC_HOST_DIRECT_WRITE_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix))
}

/**
 * 前缀匹配（宿主直挂的公开写例外用）：带尾斜杠的前缀按「目录」算；
 * 不带尾斜杠的必须**整段相等**或后面接 `/`，避免误伤同名前缀的兄弟路径。
 */
function matchesPrefix(pathname: string, prefix: string): boolean {
  if (prefix.endsWith('/')) return pathname.startsWith(prefix) || pathname === prefix.slice(0, -1)
  return pathname === prefix || pathname.startsWith(prefix + '/')
}

/**
 * 把「受保护的写入口」归类成审计里的 action（审计日志用它回答「谁改了什么」）。
 *
 * 只做路径归类，不判断令牌：调用方拿到 action 后自己记 attempt / ok / rejected。
 */
export function adminActionFor(method: string, pathname: string): AuditAction {
  if (pathname.startsWith('/api/canvases/')) return method.toUpperCase() === 'PUT' ? 'canvas/overwrite' : 'canvas/write'
  if (pathname.startsWith('/api/canvas/')) return 'canvas/write'
  if (pathname.startsWith('/api/task/')) return 'task/call'
  if (pathname.startsWith('/api/agent/canvases/')) return 'agent/session-write'
  if (pathname.startsWith('/api/agent/mcp')) return pathname.includes('/remove') ? 'agent/mcp-remove' : 'agent/mcp-add'
  if (pathname.startsWith('/api/npm-plugins/')) {
    if (pathname.includes('/mirrors')) return 'npm-mirror/update'
    if (pathname.includes('/uninstall')) return 'npm-plugin/uninstall'
    if (pathname.includes('/update')) return 'npm-plugin/update'
    return 'npm-plugin/install'
  }
  if (pathname.startsWith('/api/providers/')) {
    if (pathname.endsWith('/enable')) return 'provider/enable'
    if (pathname.endsWith('/disable')) return 'provider/disable'
    if (pathname.endsWith('/config')) return 'provider/config'
    return 'provider/delete'
  }
  return 'write'
}

const TOKEN_RE = /^[0-9a-f]{64}$/i

function verifyWith(expected: string, v: string | undefined): 'ok' | 'missing' | 'bad' {
  if (v === undefined || v === '') return 'missing'
  const got = Buffer.from(v, 'utf8')
  const want = Buffer.from(expected, 'utf8')
  if (got.length !== want.length) return 'bad'
  return timingSafeEqual(got, want) ? 'ok' : 'bad'
}

export async function createAdminAuth(opts: {
  dataDir: string
  enabled?: boolean
  fixedToken?: string
}): Promise<AdminAuth> {
  if (opts.enabled === false) {
    return {
      token: '',
      tokenFile: null,
      source: 'disabled',
      verify: () => 'ok',
    }
  }

  const fixed = opts.fixedToken ?? process.env.PLUME_ADMIN_TOKEN
  if (fixed) {
    /*
     * 固定令牌**不强制** hex：有人用长随机串 / 带前缀的都行。
     * 但要去掉首尾空白（复制粘贴最常见的事故），并且拒绝空串 ——
     * 空串会让 verify('') 变成「缺令牌」，等于鉴权被悄悄关掉。
     */
    const token = fixed.trim()
    if (!token) {
      throw new Error(
        'PLUME_ADMIN_TOKEN 是空串。要么给它一个非空值，要么删掉它让服务自己生成文件令牌。',
      )
    }
    return {
      token,
      tokenFile: null,
      source: 'env',
      verify: (v) => verifyWith(token, v),
    }
  }

  await fs.mkdir(opts.dataDir, { recursive: true })
  const tokenFile = path.join(opts.dataDir, 'admin-token')
  let token: string | undefined
  try {
    const raw = (await fs.readFile(tokenFile, 'utf8')).trim()
    if (TOKEN_RE.test(raw)) token = raw
    else console.warn('[admin-auth] 令牌文件格式不合法，已重新生成：' + tokenFile)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[admin-auth] 读取令牌文件失败，将重新生成：' + tokenFile)
    }
  }

  if (!token) {
    token = randomBytes(32).toString('hex')
    // 创建时就带 0o600；Windows 会忽略 mode，下面再按平台收紧。
    await fs.writeFile(tokenFile, token, { encoding: 'utf8', mode: 0o600 })
    if (process.platform !== 'win32') {
      await fs.chmod(tokenFile, 0o600)
    }
    // Windows 上不调用 icacls：它在部分测试环境不可用，也容易把文件锁住。
    // 需要更严格的 ACL 时，由部署文档单独说明。
  }

  const expected = token
  return {
    token: expected,
    tokenFile,
    source: 'file',
    verify: (v) => verifyWith(expected, v),
  }
}
