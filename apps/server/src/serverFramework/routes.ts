/**
 * routes —— `ctx.routes` 路由注册能力段的实现（后台插件系统的「用户点 1：路由注册」）。
 *
 * 目标：**后台新增一个接口 = 装一个插件**。插件在自己的 apply 里写
 * `ctx.routes.get('/api/x', handler)`；卸载插件时这条路由自动消失。
 *
 * ## 三条实测结论（决定了实现方式，别改回去）
 *
 * 1. **Hono 首次 `app.fetch` 后路由表冻结**：之后再 `app.get()` / `app.on()` 抛
 *    `Can not add a route since the matcher is already built.`（实测）。
 *    所以「运行期往 Hono 动态加/删路由」这条路根本走不通。
 * 2. **Hono 没有反注册 API**：`app.routes` 只增不减（实测），加进去就摘不掉。
 * 3. **`app.all('*')` 兜底能拿到 method + path，且可反复 fetch**（实测）——
 *    所以「一次性挂代理、代理内部查表」是可行的。
 *
 * ## 由此得到的实现：启动期一次性挂代理 + 每次请求查注册场
 *
 * - 插件把 handler 写进**内核注册场**（`server/route`），条目归注册方插件，
 *   用 `ctx.registryOf` 的 `ctx.effect` 绑定 → **卸载即从表里移除**。
 * - `flushRoutes()` 在 `ctx.start()` 结束时（`ctx:ready`）执行一次：
 *   给注册场里**已出现过的每个 path** 往 Hono 挂一个**代理 handler**；
 *   代理每次请求现查注册场 —— 命中就调真 handler，没命中就 `next()`。
 * - **Hono 的路由表自始至终不动**，所以结论 1、2 的两个限制都不存在；
 *   连带好处：**卸载/重装即时生效**（表是活的），比「装载期一次性翻译成静态路由」更强。
 *
 * ## 匹配语义（写明，免得作者误解）
 *
 * - **同 method + 同 path：先注册者优先**（与 Hono 原生行为一致，实测）。
 *   实现方式 = 每个注册用「插件名」当 id → 不同插件各成一条、互不覆盖；
 *   读取时取该 key 下**第一条**（注册场按插入序返回）。先装的那个赢，卸载它下一个顶上。
 * - `mount(prefix, subApp)`：整段转发到子应用（剥掉 prefix 再 `subApp.fetch`）。
 *   子应用路由在 **mount 之前**必须建齐（Hono `route()` 的固有行为）。
 * - ⚠️ **路由必须在 `ctx.start()` 之前注册**（装载期）。运行期新注册的 path 没有代理，会 404。
 */
import { Hono, type Handler } from 'hono'
import type { Context, PluginScope } from '@plume-canvas/kernel'

/** 注册场名：路由条目（key = `METHOD path`，id = 注册方插件名） */
export const ROUTE_FIELD = 'server/route'
/** 注册场名：挂载的子应用（key = 前缀，id = 注册方插件名） */
export const MOUNT_FIELD = 'server/route-mount'

/** 一条已注册的路由（opaque 交给 Hono 处理函数） */
export interface RouteEntry {
  /** HTTP 方法（大写；'USE' = 中间件） */
  method: string
  /** 已归一的路径 */
  path: string
  /**
   * 这条路由要不要登录（缺省 = 写方法要、读方法不要）。
   *
   * `'admin'` 明确要验；`'public'` 明确放行（图片 / 资源读取、SSE）。
   * 插件不写时，写方法一律按 `'admin'` 处理 —— 新路由不会再“漏”在名单外。
   */
  auth?: RouteAuth
  /** Hono 处理函数 */
  handler: Handler
}

/** 一次挂载：前缀 → 子应用 */
export interface MountEntry {
  prefix: string
  app: Hono
  /** 同 RouteEntry.auth：不写按“写方法要验”处理 */
  auth?: RouteAuth
}

/** `ctx.routes` 的形状（插件作者用的那个对象） */
export interface RouteRegistrar {
  get(path: string, handler: Handler, auth?: RouteAuth): void
  post(path: string, handler: Handler, auth?: RouteAuth): void
  put(path: string, handler: Handler, auth?: RouteAuth): void
  patch(path: string, handler: Handler, auth?: RouteAuth): void
  delete(path: string, handler: Handler, auth?: RouteAuth): void
  /** 所有方法都收（含 HEAD/OPTIONS） */
  all(path: string, handler: Handler, auth?: RouteAuth): void
  /** 挂中间件（对该 path 前缀生效；先于方法路由执行） */
  use(path: string, mw: Handler): void
  /** 挂子应用（先把子应用路由建齐，再 mount）；按前缀整段转发 */
  mount(prefix: string, app: Hono, auth?: RouteAuth): void
  /**
   * 把已建好的子应用的**路由逐条摊平**进来（前缀由子应用自己写在 path 里）。
   * 用于「把现有 xxxRoutes(honoApp) 原样变成一个插件的路由」——
   * 比 mount 更贴合现有代码（那些路由本来就写全了路径，如 /api/canvases/:id）。
   */
  adopt(app: Hono): void
}

/** 路由的鉴权声明 */
export type RouteAuth = 'admin' | 'public'

/**
 * 按「当前请求方法 + 路径」找它对应的鉴权声明。
 *
 * 中间件在路由匹配**之前**跑，所以这里自己按注册场查一遍（模板路径也认）。
 * 找不到（例如宿主直挂的 `/api/auth/*`）返回 undefined，由调用方按默认规则处理。
 */
export function authDeclForRoute(
  ctx: Context,
  method: string,
  pathname: string,
): RouteAuth | undefined {
  const field = ctx.registryOf<RouteEntry>(ROUTE_FIELD)
  const upper = method.toUpperCase()
  const routes = field
    .keys()
    .filter((k) => !k.startsWith('USE '))
    .flatMap((k) => field.list(k).map((e) => e.value))
  const hit = findRouteByPath(routes, upper, pathname)
  if (hit) return hit.auth
  const mounts = ctx.registryOf<MountEntry>(MOUNT_FIELD)
  for (const prefix of mounts.keys()) {
    if (pathname === prefix || pathname.startsWith(prefix + '/')) {
      return mounts.list(prefix)[0]?.value.auth
    }
  }
  return undefined
}

/** 需要令牌的写方法（与 adminAuth 的 WRITE_METHODS 同口径） */
export const AUTH_WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** 路径归一：补前导 `/`、去尾斜杠（根除外）。空串 → '/' */
export function normalizePath(path: string): string {
  if (!path) return '/'
  const p = path.startsWith('/') ? path : '/' + path
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p
}

/**
 * 路径模板 → 正则（只认 Hono/Express 风格的 `:name` 段）。
 *
 * 运行期热装的兜底路由没有 Hono 的代理，只能自己比对。此前用
 * `field.list(method + ' ' + pathname)` 精确查表，于是 `/api/agent/canvases/:canvasId/...`
 * 这类带参数的路径在热装后永远查不到，表现为 404（见 debugDocsRouteWiring 的注释）。
 *
 * 只做**分层匹配**：`/a/:id/b` 匹配 `/a/9/b`，不匹配 `/a/9/9/b`；
 * 不解析通配符 `*` —— 那种路径启动期已经由 Hono 自己挂了代理。
 */
export function pathPatternToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .split('/')
    .map((segment) => (segment.startsWith(':') ? '[^/]+' : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/')
  return new RegExp('^' + escaped + '$')
}

/** 在候选模板里找第一条 `method + path` 命中的（保持注册场顺序 = 先注册者优先）。 */
export function findRouteByPath(
  routes: RouteEntry[],
  method: string,
  pathname: string,
): RouteEntry | undefined {
  for (const entry of routes) {
    if (entry.method !== method && entry.method !== 'ALL') continue
    if (entry.path === pathname || pathPatternToRegExp(entry.path).test(pathname)) return entry
  }
  return undefined
}

/**
 * 按**模板**执行一个热装路由的处理器。
 *
 * 为什么不能直接 `handler(c, next)`：`c.req.param('canvasId')` 的解析由 Hono 的
 * 路由层在匹配时写入（取的是那条 route 的 path 参数）。直接调 handler 时匹配层没跑，
 * `param()` 全是 undefined —— 实测表现为「路由命中了、响应是 {}」。
 * 这里用一次性子应用按原模板挂同一条 handler，再 fetch 原始请求，让 Hono 自己解析参数。
 */
export function runRouteWithParams(
  entry: RouteEntry,
  request: Request,
): Response | Promise<Response> {
  const sub = new Hono()
  const method = (entry.method === 'ALL' ? 'ALL' : entry.method) as 'GET'
  sub.on(method, entry.path, entry.handler as never)
  return sub.fetch(request)
}

/**
 * 建一个绑定到某插件作用域的路由注册器。
 *
 * 同一个 kind 的注册场是全插件共享的一张表；这里用**插件名当条目 id**，
 * 于是「不同插件注册同 path」= 同一 key 下两条并列（先注册者在前），
 * 「同一插件重复注册同 path」= 替换自己那条（热更语义）。
 *
 * @param ctx       调用方插件的 scope（能力层为每个 scope 各建一个注册器）
 * @param scopeName 放置方名字（写进条目 id；根上下文是 '<host>'）
 */
export function createRouteRegistrar(ctx: PluginScope, scopeName: string): RouteRegistrar {
  const field = ctx.registryOf<RouteEntry>(ROUTE_FIELD)
  const mounts = ctx.registryOf<MountEntry>(MOUNT_FIELD)

  function add(method: string, path: string, handler: Handler, auth?: RouteAuth): void {
    const p = normalizePath(path)
    /*
     * 「注册时声明、默认要验」只对**改后端状态**的写方法生效。
     * GET / HEAD / OPTIONS 默认公开：图片、资源、SSE、模型清单这些读接口
     * 一旦被要求登录，浏览器里 `<img src>` 与 EventSource 直接全部失效。
     * ALL 也按写方法处理（它同时接写请求，缺省公开会让 `routes.all(...)` 悄悄免检）。
     */
    const upper = method.toUpperCase()
    const resolvedAuth: RouteAuth =
      auth ?? (AUTH_WRITE_METHODS.has(upper) || upper === 'ALL' ? 'admin' : 'public')
    /*
     * ⚠️ 键上的 method 必须统一大写：`a.req.method` 给的是大写，但 adopt(app) 里
     * Hono 的 `r.method` 可能是小写/`ALL`。热装兜底按 method 做模板匹配时，
     * 大小写不一致会让「启动期代理命中、热装期 404」这种最难查的差异出现。
     */
    field.add(
      method.toUpperCase() + ' ' + p,
      {
        method: method.toUpperCase(),
        path: p,
        handler,
        auth: resolvedAuth,
      },
      { id: scopeName },
    )
  }

  return {
    get: (path, handler, auth) => add('GET', path, handler, auth),
    post: (path, handler, auth) => add('POST', path, handler, auth),
    put: (path, handler, auth) => add('PUT', path, handler, auth),
    patch: (path, handler, auth) => add('PATCH', path, handler, auth),
    delete: (path, handler, auth) => add('DELETE', path, handler, auth),
    all: (path, handler, auth) => add('ALL', path, handler, auth),
    use: (path, mw) => add('USE', path, mw, 'public'),
    mount: (prefix, app, auth) => {
      const p = normalizePath(prefix)
      mounts.add(p, { prefix: p, app, ...(auth !== undefined ? { auth } : {}) }, { id: scopeName })
    },
    adopt: (app) => {
      for (const r of app.routes) {
        // 逐一登记，**严格保持子应用原本的注册顺序**。
        // 这条是正确性要求（实测）：Hono 的路由匹配是"先注册者优先"，
        // 而现有路由里有 /api/kv/events（静态）与 /api/kv/:type（动态）这种同层冲突，
        // 顺序一反，静态的就被动态的吃掉（events 会返回 kvtype:events）。
        // 子应用内部的注册顺序本来就是对的（eventsRoutes 刻意排在 kvRoutes 前），
        // 这里原样搬过来即可。
        /*
         * `adopt` 是“把现成的 Hono 子应用原样搬进来”，没有地方写声明。
         * 默认按**写方法要验、读方法放行**（同新注册的路由）——
         * 确实要公开的写接口，用 registerAdoptedRoutes 的 publicWrites 显式列出来。
         */
        add(r.method, r.path, r.handler as unknown as Handler)
      }
    },
  }
}

/**
 * 把现成的 Hono 子应用逐条摊平进注册场，并**逐条写明鉴权声明**：
 * - 读方法（GET / HEAD 等）→ `'public'`
 * - 写方法（POST / PUT / PATCH / DELETE / ALL）→ `'admin'`
 * - `opts.publicWrites` 明确列出的写路由 → `'public'`
 *
 * 保持子应用原本的注册顺序（Hono 先注册者优先）。
 * `app.use` 在 Hono 的 `app.routes` 里是 `ALL` + 通配路径，按中间件（`use`）登记，
 * 否则会被当成一条普通路由吃掉其它方法。
 */
export interface AdoptRoutesOptions {
  /** 明确公开的写路由：`'METHOD /path'` 精确匹配，或 RegExp（匹配 `'METHOD /path'`） */
  publicWrites?: Array<string | RegExp>
}

function matchesPublicWrite(method: string, path: string, patterns: Array<string | RegExp>): boolean {
  const key = method.toUpperCase() + ' ' + normalizePath(path)
  return patterns.some((p) => {
    if (typeof p !== 'string') return p.test(key)
    const sp = p.indexOf(' ')
    const normalized =
      sp < 0 ? p : p.slice(0, sp).toUpperCase() + ' ' + normalizePath(p.slice(sp + 1).trim())
    return normalized === key
  })
}

export function registerAdoptedRoutes(
  ctx: PluginScope,
  app: Hono,
  opts: AdoptRoutesOptions = {},
): void {
  const publicWrites = opts.publicWrites ?? []
  for (const r of app.routes) {
    const method = r.method.toUpperCase()
    const handler = r.handler as unknown as Handler
    if (method === 'ALL' && r.path.endsWith('*')) {
      ctx.routes.use(r.path, handler)
      continue
    }
    const isWrite = method === 'ALL' || AUTH_WRITE_METHODS.has(method)
    const auth: RouteAuth =
      isWrite && !matchesPublicWrite(method, r.path, publicWrites) ? 'admin' : 'public'
    switch (method) {
      case 'GET':
        ctx.routes.get(r.path, handler, auth)
        break
      case 'POST':
        ctx.routes.post(r.path, handler, auth)
        break
      case 'PUT':
        ctx.routes.put(r.path, handler, auth)
        break
      case 'PATCH':
        ctx.routes.patch(r.path, handler, auth)
        break
      case 'DELETE':
        ctx.routes.delete(r.path, handler, auth)
        break
      default:
        ctx.routes.all(r.path, handler, auth)
        break
    }
  }
}

/**
 * 把注册场里已有的路由，一次性翻成 Hono 上的代理 handler。
 *
 * **只能调一次**，且必须在任何 `app.fetch` 之前（`ctx:ready` 时）。
 * 之后再调用会重复挂代理 / 撞上 Hono 的路由冻结。
 */
export function flushRoutes(app: Hono, ctx: Context, opts: { hotFallback?: boolean } = {}): void {
  const field = ctx.registryOf<RouteEntry>(ROUTE_FIELD)
  const mounts = ctx.registryOf<MountEntry>(MOUNT_FIELD)

  /** 每条代理：现查注册场，命中调真 handler，否则交给下游（下一个代理 / 404） */
  const proxyFor = (key: string) => (c: Parameters<Handler>[0], next: () => Promise<void>) => {
    const e = field.list(key)[0]
    return e ? (e.value.handler as (c: unknown, next: unknown) => unknown)(c, next) : next()
  }

  // ① 中间件先挂：Hono 的 use 只对它之后注册的路由生效，故必须排在方法路由之前
  for (const key of field.keys()) {
    if (!key.startsWith('USE ')) continue
    app.use(key.slice('USE '.length), proxyFor(key) as never)
  }

  // ② 方法路由
  for (const key of field.keys()) {
    if (key.startsWith('USE ')) continue
    const sp = key.indexOf(' ')
    const method = key.slice(0, sp)
    const path = key.slice(sp + 1)
    app.on(method as 'GET', path, proxyFor(key) as never)
  }

  // ③ 挂载：整段转发到子应用（剥掉前缀后交给子应用自己的 router）
  for (const prefix of mounts.keys()) {
    const proxy = (c: Parameters<Handler>[0], next: () => Promise<void>) => {
      const e = mounts.list(prefix)[0]
      if (!e) return next()
      const url = new URL(c.req.url)
      url.pathname = url.pathname.slice(prefix.length) || '/'
      return e.value.app.fetch(new Request(url, c.req.raw))
    }
    app.all(prefix, proxy as never)
    app.all(prefix + '/*', proxy as never)
  }

  // ④ **运行期热装兜底**：挂一条 catch-all，按 method+path 现查注册场。
  //
  // 为什么需要：② 只为"启动那一刻已存在的 path"挂了代理 —— Hono 路由表之后会冻死，
  // 运行期新注册的 path 在 Hono 里没有对应路由，请求会漏到 404。catch-all 让运行期装进来的
  // 后台插件（例如从 NPM 现装的）无需重启即可命中（实测：加它之前 404、加了之后 200）。
  //
  // 它排在 ② 之后 → 只接管 ② 没覆盖的 path，不改变既有路由优先级。
  // 只在"服务可能运行期装插件"时开（cloud-server）；测试里的纯 framework 默认不开，
  // 避免改变既有断言语义。
  /**
   * ⑤ `/api/*` 的 404 兜底 —— 必须在所有代理与挂载**之后**。
   *
   * 为什么放在框架层而不是某个插件里：插件注册的通配路由会被当成普通 path 挂到 Hono，
   * 按注册顺序可能排在后装插件之前，把真实路由吃掉（实测：热装插件全 404）。
   * 挂在这里时，上面的代理已经全部跑过；只有确实没人接手（`next()` 走到了末尾）才回 404。
   *
   * 只拦 `/api/`：页面路由（刷新画布 / 深链）仍要落到外层 SPA。
   */
  app.all('/api/*', ((c: Parameters<Handler>[0], next: () => Promise<void>) => {
    /*
     * 运行期热装兜底（原来是一条 `all('*')`，实测被这条更具体的 `/api/*` 抢先命中，
     * 热装路由永远到不了 —— 见 agentHotRoute 的回归测试）。
     * 挪到这里：它本来就是“启动期代理都没命中时”的分支，顺序天然正确。
     */
    if (opts.hotFallback) {
      const pathname = new URL(c.req.url).pathname
      // 先按精确 key 查（快路径，语义与启动期代理逐字一致），
      // 再按模板匹配（运行期热装的动态路由）。两步都保持注册场的先后序。
      const exact = field.list(c.req.method + ' ' + pathname)[0]
      if (exact) return (exact.value.handler as (c: unknown, n: unknown) => unknown)(c, next)
      // 注册场给的是 Entry（{ id, value, order, source }）—— 匹配必须拿 value 里的 RouteEntry，
      // 直接拿 Entry 会得到一堆 undefined（实测：这就是“热装路由永远 404”的真因之一）。
      const routes = field
        .keys()
        .filter((k) => !k.startsWith('USE '))
        .flatMap((k) => field.list(k).map((e) => e.value))
      const matched = findRouteByPath(routes, c.req.method, pathname)
      // 用子应用按模板执行：让 Hono 自己解析 :canvasId / :sessionId，直接调 handler 会拿到空 param。
      if (matched) return runRouteWithParams(matched, c.req.raw)
    }
    return next()
  }) as never)

  /** 真 404：上面所有代理与热装兜底都跑过仍无人接手时，回 JSON（不是 SPA 的 index.html）。 */
  app.all('/api/*', ((c: Parameters<Handler>[0]) =>
    c.json({ ok: false, error: '接口不存在: ' + c.req.path }, 404)) as never)
}
