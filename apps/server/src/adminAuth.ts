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

/** 一条受保护路由的鉴权声明（由注册场给出；缺省按写方法处理） */
export type RouteAuthDecl = 'admin' | 'public' | 'legacy'

/**
 * 这条请求要不要登录。
 *
 * 规则（2026-11-12 收口，替换原来的“手写前缀表”）：
 * - 路由显式 `public` → 不要；
 * - 路由显式 `admin` → 要；
 * - 路由没声明 → 写方法要、读方法不要（和历史行为一致）；
 * - `legacy`（adopt 搬进来的内置路由）→ 沿用旧前缀表 `isAdminPath` 的判断。
 *
 * 为什么要分 `legacy`：内置那 12 组路由本来就是按前缀表设计的（读一律放行、
 * 写入口逐个列出），一次性改成“所有读也要令牌”会让 <img src> 全部失效。
 * 新插件注册的路由没有这个包袱，默认按“写要验、读放行”执行。
 */
export function needsAuthFor(
  method: string,
  pathname: string,
  decl: RouteAuthDecl | undefined,
): boolean {
  if (decl === 'public') return false
  if (decl === 'admin') return true
  if (decl === 'legacy') return isAdminPath(method, pathname)
  /*
   * 没声明（宿主直挂的路由，例如 `/api/test-model/...`、MCP 相关的旁路）：
   * 回退到原来的前缀白名单。
   *
   * 为什么**不能**直接按“写方法就要验”处理：那条规则会把本来公开的本地测试模型端点
   * （`/api/test-model/v1/chat/completions`）一起拦掉，Agent 每次对话都 403
   * （2026-11-12 用户实测：启动成功、密码也输过，但对话仍报“需要登录”）。
   * 插件新注册的路由不受影响：它们走 `authDeclForRoute` 拿到 `'admin'` 或 `'public'`，
   * 不会落到这个分支（缺省即写要验，见 serverFramework/routes.ts 的 RouteEntry.auth）。
   */
  return isAdminPath(method, pathname)
}

/**
 * 任意写方法都保护的路径前缀（结尾带斜杠，避免误伤同名前缀的兄弟路径）。
 *
 * **只影响写方法**。资源读取（GET / HEAD）一律不在这里拦：
 *   - 风格库 `/api/style-library/file?name=…`
 *   - 特效库 `/api/effect-library/file?name=…`
 *   - 画布资源 `/api/canvases/:id/resources/:name`（上传后拿到的 URL）
 *   - 资产文件 `/api/assets/files/:name`
 * 这几类地址会进 `<img src>`、参考图、导出，挂上令牌就全变成「图片失效」。
 * 下面虽然列了 `/api/style-library/` 等前缀，但 `isAdminPath` 先按方法过滤，
 * GET / HEAD 永远返回 false。
 */
export const ADMIN_WRITE_PREFIXES = [
  '/api/npm-plugins/',
  '/api/providers/',
  '/api/agent/mcp',
  '/api/agent/skills',
  '/api/agent/system-prompt',
  '/api/agent/template/',
  '/api/agent/prompts',
  '/api/agent/policy',
  '/api/agent/title-model',
  '/api/agent/models',
  '/api/agent/chat/completion',
  '/api/task/',
  '/api/node-packages/',
  '/api/node-ui/debug-',
  '/api/style-library/',
  '/api/effect-library/',
  '/api/agent/canvases/',
  '/api/jobs',
  // 发布 / 更新检查的写接口（宿主直挂，不在插件注册场里，必须列入前缀表）：
  //   POST /api/publish（打 tgz 并推 registry，等于发布产物）、
  //   POST /api/updates/read（改写通知状态）、POST /api/updates/refresh（强制联网重算）。
  '/api/publish',
  '/api/updates/',
] as const

/** 只保护 POST 的路径前缀：PUT 是整画布保存，首版不在范围。 */
export const ADMIN_POST_ONLY_PREFIXES = ['/api/canvases/', '/api/canvas/'] as const

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * 前缀匹配：带尾斜杠的前缀按「目录」算；不带尾斜杠的必须**整段相等**或后面接 `/`。
 *
 * 2026-10-20 审查：原来对不带的直接 `startsWith`，`/api/jobs` 会连带保护 `/api/jobsfoo`、
 * `/api/agent/mcp` 会连带 `/api/agent/mcpfoo`。方向是「多保护」，不会漏，但会和注释说的
 * 「避免误伤兄弟路径」相反，也让排查 403 时多一层困惑。
 */
function matchesPrefix(pathname: string, prefix: string): boolean {
  if (prefix.endsWith('/')) return pathname.startsWith(prefix) || pathname === prefix.slice(0, -1)
  // 例外：以 `-` 结尾的前缀是**名字前缀**（`/api/node-ui/debug-accept`、`debug-result`），
  // 它们本来就没有「目录」语义，硬加 `/` 边界会把这两条漏掉。
  if (prefix.endsWith('-')) return pathname.startsWith(prefix)
  return pathname === prefix || pathname.startsWith(prefix + '/')
}

/** method + path 判断是否受令牌保护（首版白名单）。 */
export function isAdminPath(method: string, pathname: string): boolean {
  if (!WRITE_METHODS.has(method)) return false
  if (ADMIN_WRITE_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix))) return true
  if (method === 'POST' && ADMIN_POST_ONLY_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix))) return true
  return false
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
