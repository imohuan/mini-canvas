/**
 * catalogTypes —— 插件清单的形状（与 cloud-server 的 src/plugins/catalog.ts 的 PluginCatalogEntry 同形）。
 *
 * 为什么在这里**再声明一份**而不是 import relay 的类型：插件是给浏览器用的成品，
 * 不该把「服务器包」拖进前端依赖图。清单是一份**线上契约**（JSON），两边各写一份同形接口，
 * 由测试钉住关键字段。真正的后台将来也照这个形状发。
 */

/** 清单里的一项（服务器 /catalog.json 的 plugins[i]） */
export interface CatalogEntry {
  id: string
  name: string
  /**
   * 插件真实的 npm 包名（package.json 的 name）。
   *
   * 更新 / 卸载必须按它找来源记录 —— 目录名不等于包名（第三方可能用 `plume-canvas-xxx`
   * 或自己的 scope）。缺省（老后台）时才退回 `@plume-canvas/<id>`。
   */
  pkg?: string
  title?: string
  description?: string
  /** 浏览器可直接请求的 js 地址 */
  url: string
  /**
   * 产物形态 —— 决定面板用哪条路把它装进内核。
   *
   * - 'umd'（缺省，向后兼容）：external 掉 vue/内核、靠 window 全局取依赖，只能用 <script> 加载；
   * - 'esm'：自包含 ES 模块（零裸模块名 import），交给宿主 manager.install({ url }) 走 import 加载。
   *
   * 为什么必须显式区分：两种形态的加载机制不通用 —— UMD 走 import 会炸、ESM 走 <script>
   * 取不到全局对象。混着猜就会"列出来了却装不上"。缺省按 UMD（既有插件全是 UMD）。
   */
  format?: 'umd' | 'esm'
  /** UMD 产物在 window 上暴露的全局名 */
  globalName?: string
  /**
   * 全局对象上**哪一个导出**才是插件模块（如 `themeCanvasPlugin`）。
   * 缺省 = 全局对象本身就是模块；有值时必须取 `window[globalName][moduleExport]`。
   */
  moduleExport?: string
  /** 该产物运行时需要哪些 window 全局（Vue / PlumeCore / …） */
  requiresGlobals?: string[]
  /** 是否默认安装 */
  defaultInstalled?: boolean
  /** 是否自带（随应用冷启动、只读展示，不给安装/卸载按钮） */
  builtin?: boolean
  /**
   * 这个目录是**从 NPM 安装落盘**的副本（安装路由写进 package.json 的显式标记）。
   * 详情面板据此区分「registry 上有 README」与「本地 / 第三方源件」。
   */
  npmInstalled?: boolean
  /**
   * 本插件**自带的**热重载 SSE 地址（可选）。
   *
   * 用户口径：插件作者在自己包里跑一个 watch 服务（盯 src → 自动 build → /sse 广播），
   * 把地址声明在这里。前端热重载管理器启动时读清单，见到就**自动登记监听**，
   * 清单里消失（插件卸载 / 服务没跑）就自动移除 —— 用户不用手动填链接。
   */
  hotReload?: string
  /**
   * 后台插件产物（同一个包里若还有 dist/server.js 就有这一项）。
   *
   * 用户要的体验：**一个插件 = 前后端一起装**。前后端是同一个发布单元的两半，
   * 用同一个 id 配对 —— 界面上显示成一张卡片、两个状态灯（前端 ✓ / 后台 ✓）。
   * 只有一半也合法（另一半留空）。
   */
  server?: {
    /** 后台产物地址（相对本服务；跨源时按清单地址的 origin 补全） */
    url: string
    /**
     * 后台产物的 sha256（清单声明的）。安装时原样带给服务端 ——
     * **但服务端以自己扫出来的那份为准**（防止"调用方现算自洽"式的假校验）。
     */
    sha256?: string
    /** 声明的权限（如 net / store / fs）；目前只展示，不做强制 */
    permissions?: string[]
  }
  version?: string
}

/** 整份清单 */
export interface Catalog {
  ok?: boolean
  version?: number
  plugins?: CatalogEntry[]
}

/**
 * 把来源不明的 JSON 归一成一份干净的清单。
 *
 * 为什么必须做：清单来自网络（中转后台 / 将来的真后台），字段可能缺、可能是垃圾。
 * 直接拿去渲染会让界面炸在某个 undefined 上；这里逐条剔掉不合格的，返回能安全用的那份。
 * 判据只有一条：**有 id 且有 url** 才算一条可用插件。
 */
export function normalizeCatalog(raw: unknown): CatalogEntry[] {
  const list = (raw as Catalog)?.plugins
  if (!Array.isArray(list)) return []
  const out: CatalogEntry[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const e = item as Partial<CatalogEntry>
    if (typeof e.id !== 'string' || !e.id) continue
    // 自带插件没有 url（不经 URL 加载，只读展示）—— 不该因为它没有 url 就被剔掉。
    // 可装卸的必须有 url，否则装不上（宁可少列也不列装不上的）。
    if (e.builtin !== true && (typeof e.url !== 'string' || !e.url)) continue
    if (seen.has(e.id)) continue
    seen.add(e.id)
    out.push({
      id: e.id,
      name: typeof e.name === 'string' && e.name ? e.name : e.id,
      ...(typeof e.pkg === 'string' && e.pkg ? { pkg: e.pkg } : {}),
      ...(typeof e.title === 'string' ? { title: e.title } : {}),
      ...(typeof e.description === 'string' ? { description: e.description } : {}),
      url: typeof e.url === 'string' ? e.url : '',
      ...(e.format === 'esm' || e.format === 'umd' ? { format: e.format } : {}),
      ...(typeof e.globalName === 'string' ? { globalName: e.globalName } : {}),
      ...(typeof e.moduleExport === 'string' && e.moduleExport ? { moduleExport: e.moduleExport } : {}),
      ...(Array.isArray(e.requiresGlobals)
        ? { requiresGlobals: e.requiresGlobals.filter((g): g is string => typeof g === 'string') }
        : {}),
      ...(typeof e.defaultInstalled === 'boolean' ? { defaultInstalled: e.defaultInstalled } : {}),
      ...(e.builtin === true ? { builtin: true } : {}),
      ...(e.npmInstalled === true ? { npmInstalled: true } : {}),
      ...(typeof e.hotReload === 'string' && e.hotReload ? { hotReload: e.hotReload } : {}),
      ...(e.server && typeof e.server === 'object' && typeof e.server.url === 'string' && e.server.url
        ? {
            server: {
              url: e.server.url,
              ...(typeof e.server.sha256 === 'string' ? { sha256: e.server.sha256 } : {}),
              ...(Array.isArray(e.server.permissions)
                ? { permissions: e.server.permissions.filter((p): p is string => typeof p === 'string') }
                : {}),
            },
          }
        : {}),
      ...(typeof e.version === 'string' ? { version: e.version } : {}),
    })
  }
  return out
}

/**
 * 一条清单条目**是否自愿**被"首次默认安装"。
 *
 * 用户要求（2026-10-11）：插件管理第一次打开时**一个都不自动装**，全部由用户在面板里自己挑。
 * 所以默认策略从"没声明就装"翻转成"**只有作者显式写 defaultInstalled: true 才装**"——
 * 这样"默认装什么"由插件作者明确声明，而不是系统替他决定；否则一旦自动装错，
 * 用户在这个插件上的一切都要先卸掉才能重来。
 *
 * 注意与"自带件"的区别：builtin 是应用冷启动装配的（插件管理根本不碰），不走这条。
 */
export function isOptInDefault(entry: CatalogEntry): boolean {
  return entry.defaultInstalled === true
}

/** 一条没有存档时该默认装哪些（用户要求：默认一个都不装，只有显式 opt-in 的才装） */
export function defaultInstalledIds(entries: CatalogEntry[]): string[] {
  // 自带插件不算"要装"（它们由应用冷启动装配，插件管理不碰）—— 只列 installable 的那些。
  return entries.filter((e) => e.builtin !== true && isOptInDefault(e)).map((e) => e.id)
}

/**
 * 决定「这次该装哪些」。
 *
 * 规则：**有存档就用存档**（用户上次卸过的不再自动装回来）；**没存档（首次）就默认全装**。
 * 存档里的 id 也可能已经不在清单里了（后台撤了某插件）—— 按清单过滤，只留还在的。
 *
 * ## 存档 id 的两种形态（用户 2026-12-18 实测的 bug）
 *
 * 同一个插件在清单里有两种 id：仓库目录名 `plugin-align-arrange`，与 NPM 安装副本的目录名
 * `plume-canvas__plugin-align-arrange`（包名去 @ 后把 / 换成 __）。用户从市场装过之后，
 * 清单里就变成带前缀那份；而**存档是装之前写的**，记的是不带前缀的旧 id。
 *
 * 原来这里是精确匹配（`ids.has(id)`），旧 id 一个都命中不上 → 用户明明装好的插件被当成
 * 「从没装过」，前端不再加载它。表现就是「插件装了、快捷键却完全没反应」。
 *
 * 所以匹配要按「去掉 scope 前缀后的名字」认，并且**返回清单里的真实 id**
 * （后续 install / persist 都按清单 id 走，不能把旧 id 原样带出去）。
 */
export function resolveDesiredIds(
  entries: CatalogEntry[],
  saved: string[] | undefined,
  /** 宿主注入的自带插件 id（首启装这些）；缺省沿用「一个都不装」 */
  initialIds?: readonly string[],
): string[] {
  // 只对"可装卸"的插件算意图；自带插件永不进这套（避免被当成待装项）。
  const installable = entries.filter((e) => e.builtin !== true)
  const ids = new Set(installable.map((e) => e.id))
  /** 去掉 `scope__` 前缀后的名字 → 清单里的真实 id（同名的取第一条，清单顺序稳定） */
  const byBareName = new Map<string, string>()
  for (const e of installable) {
    const bare = e.id.replace(/^[a-z0-9-]+__/, '')
    if (!byBareName.has(bare)) byBareName.set(bare, e.id)
  }
  const source = saved === undefined ? (initialIds && initialIds.length ? initialIds : defaultInstalledIds(entries)) : saved
  const out: string[] = []
  const seen = new Set<string>()
  for (const id of source) {
    // 先按原样认；认不出再按「去掉 scope 前缀」认（存档可能是另一种形态）
    const real = ids.has(id) ? id : byBareName.get(id.replace(/^[a-z0-9-]+__/, ''))
    if (real === undefined || seen.has(real)) continue
    seen.add(real)
    out.push(real)
  }
  return out
}
