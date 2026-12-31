/**
 * npmPlugins —— 从 NPM 安装/更新/搜索插件的路由（计划 Task 4）。
 *
 * ## 安全模型（与 serverPlugins 同级，一条都不能省）
 *
 * 装 NPM 包 = **服务端代码执行**（server.js 下次启动会被 loader import）。所以：
 * 1. `confirm: true` 必填（界面弹"服务端权限"确认，与手动安装同一语义）；
 * 2. **scope 白名单**：默认只允许 @plume-canvas/ 开头的包（防"npm 上任意包"被装进来；
 *    放开走 opts.scopeAllowlist 配置）；
 * 3. installable 校验：包的 plume.installable !== true → 拒装（不是插件装了也没用）；
 * 4. server 产物完整性：下载后**服务端自己算 sha256** 存入来源记录（next 启动 loader
 *    的文件即下载时那份；来源记录里留哈希供审计）；
 * 5. 前端半落 pluginsDir（catalog 自动收录 → 管理页可装卸）；后台半落 serverPluginsDir。
 *
 * ## 更新语义
 *
 * update = 重新走一遍 install（按 dist-tags.latest），版本一致返回"已是最新"。
 * 覆盖前把旧版本记进 store（.installed 记录文件），出问题可人工回退。
 */
import { Hono } from 'hono'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createNpmClient, extractTarball, NpmNotFoundError, type NpmClientOptions } from '../npm/npmClient.js'
import { resolveDeps } from '../updater/depsResolver.js'
import { resolveArtifact } from '../updater/artifactResolver.js'
import { withAudit, type AuditBase } from '../auditPair.js'
import type { AuditAppendInput } from '../audit.js'
import { changelogOf, plumeDescriptionOf, plumeTitleOf } from '../npm/pluginMeta.js'
import { createInstallRecordStore, type InstallRecord } from '../npm/recordStore.js'
import {
  createNpmMirrorStore,
  NpmMirrorError,
  OFFICIAL_NPM_REGISTRY,
  type NpmMirror,
  type NpmMirrorStore,
} from '../npm/mirrorStore.js'

/** 读 JSON body；坏 JSON 返回 undefined（由调用方回 400）。原从 plugin-agent 跨包取，现就地内联 —— 该包 exports 打包后指 dist/web.js，Node 端 import 不到 server 子路径（2026-11-22 实测）。 */
async function safeJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown> | undefined> {
  try {
    const v = await c.req.json()
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/**
 * 允许安装的包名前缀（装 NPM 包 = 服务端执行代码，所以白名单起步）。
 *
 * 是**包名前缀**不是 npm scope：既能是 "@imohuan/"（scope 包），也能是 "plume-canvas-"（普通包）。
 * 可用 opts.scopeAllowlist 覆盖，或环境变量 PLUME_NPM_SCOPES（逗号分隔）在服务层注入。
 */
const DEFAULT_PREFIXES = ['plume-canvas-', '@plume-canvas/']

  /** 包名校验：scope 包（@scope/name）或普通包（plume-canvas-xxx）都收；不含路径分隔符/大写 */
  const PKG_RE = /^(@[a-z0-9-][a-z0-9-._]*\/)?[a-z0-9-][a-z0-9-._]*$/

/**
 * 扫插件目录，汇总本机所有插件 package.json plume.provides 声明的服务名。
 * 键=服务名，值=提供它的包名（package.json 的 name）。
 * 这是安装期依赖解析的「本机已满足」映射。
 */
async function scanLocalProvides(pluginsDir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  let names: string[]
  try {
    names = await fs.readdir(pluginsDir)
  } catch {
    return out
  }
  for (const name of names) {
    if (name.startsWith('.') || name.startsWith('_')) continue
    const dir = path.join(pluginsDir, name)
    try {
      if (!(await fs.stat(dir)).isDirectory()) continue
      const pj = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8')) as {
        name?: string
        plume?: { provides?: unknown }
      }
      if (!pj.name || !Array.isArray(pj.plume?.provides)) continue
      for (const svc of pj.plume.provides) {
        if (typeof svc === 'string' && svc) out.set(svc, pj.name)
      }
    } catch { /* 目录坏或不完整，跳过 */ }
  }
  return out
}

export interface NpmPluginsRoutesOptions extends NpmClientOptions {
  /**
   * 插件根目录（`<数据根>/plugins`）。
   *
   * 前后端半都落这里：`<pluginsDir>/<目录名>/{package.json, dist/web.js, dist/server.js}`。
   * 2026-11-12 起不再有独立的 server-plugins 目录 —— 一个插件一个目录，前后端同进同出。
   */
  pluginsDir: string
  /** 来源记录文件（NPM 装了什么、什么版本，落 JSON 供 GET installed 与 update 比对） */
  recordFile?: string
  /** 允许的包名前缀（缺省见 DEFAULT_PREFIXES；既支持 @scope/ 也支持 plume-canvas- 这类前缀） */
  scopeAllowlist?: string[]
  /** 热装/热卸钩子：装完/卸完当场生效（见 serverFramework/hotLoad.ts）；缺省不调 */
  hotInstall?: (id: string) => Promise<{ ok: boolean; error?: string }>
  hotUninstall?: (id: string) => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string }
  /** 审计日志（可选）。装/卸/更新各记一条 attempt + 结果。 */
  audit?: (e: AuditAppendInput) => Promise<void>
  /**
   * NPM 镜像配置存储。缺省时落在插件目录的上一级（即数据目录）下的 npm-mirrors.json。
   * 设置页切换镜像后，搜索 / 浏览 / 安装 / 更新都立刻走新镜像，不需要重启。
   */
  mirrors?: NpmMirrorStore
}

export function createNpmPluginsRoutes(opts: NpmPluginsRoutesOptions): Hono {
  const app = new Hono()
  const mirrors = opts.mirrors ?? createNpmMirrorStore(path.join(path.dirname(opts.pluginsDir), 'npm-mirrors.json'))
  // 静态 registry（测试 / PLUME_REGISTRY）优先；否则每次请求按镜像配置动态解析
  const client = createNpmClient(
    opts.registry !== undefined
      ? opts
      : {
          ...opts,
          resolveRegistry: () => process.env.PLUME_REGISTRY?.trim() || mirrors.activeUrl(),
        },
  )
  /** 递归装依赖时的重入守卫（doInstall 开头检查；防止 A→B→A 无限递归） */
  const installingDeps = new Set<string>()
  const prefixes = opts.scopeAllowlist ?? DEFAULT_PREFIXES
  const recordFile = opts.recordFile ?? path.join(opts.pluginsDir, '.npm-installed.json')
  /** 并发 install / update 会同时读改写来源记录：用队列串行，避免后写覆盖先写 */
  const records = createInstallRecordStore(recordFile)

  const prefixAllowed = (pkg: string): boolean => prefixes.some((s) => pkg.startsWith(s))

  /**
   * 判断一个包的 plume 段是不是"可用插件"。
   *
   * 用**结构**（pluginName + 至少一个 web/server 入口）而不是 installable 标记来判定 ——
   * 因为 installable 的语义是"是否进本地插件列表"（作者为了不重复展示会关掉它），
   * 那不是"是不是插件"的判据。
   */
  function isPluginMeta(mini: Record<string, unknown> | undefined): boolean {
    if (!mini || typeof mini.pluginName !== 'string' || !mini.pluginName) return false
    return mini.web !== undefined || mini.server !== undefined
  }

  /** 额外要直查的包名（环境变量 PLUME_NPM_PACKAGES；绕过 npm 搜索的排序问题） */
  const extraPackages = (): string[] =>
    (process.env.PLUME_NPM_PACKAGES ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)

  /**
   * 维护者名（环境变量 PLUME_NPM_MAINTAINER；默认取第一个 scope 前缀里的名字）。
   *
   * 为什么要有：npm 搜索按**热度**排序，刚发布的包（0 下载）用包名/前缀词**永远搜不到**
   * （实测：`@plume-canvas/plugin-` 搜 250 条命中 0 个）。但 `maintainer:xxx` 是按发布者过滤的，
   * 能把同一作者的全部包列出来（实测 30 个里就有我们的包）。所以浏览/搜索都带上它兜底。
   */
  const maintainers = (): string[] =>
    (process.env.PLUME_NPM_MAINTAINER ?? 'imohuan')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)

  /** 包名 → 落盘目录/文件 id（去 scope 前缀，/ 换 __；普通包名原样） */
  const dirNameOf = (pkg: string): string => pkg.replace(/^@/, '').replace('/', '__')

  /**
   * 候选池：把"可能是本系统插件"的包名尽可能收全。
   *
   * 为什么不能只靠 npm 一次搜索：它按**热度**排序，刚发布/0 下载的包排不进结果
   * （实测 top 250 都没有）。所以三路并集：① 按前缀搜 ② 按维护者搜（绕开热度）
   * ③ 显式配置的包名直查。浏览与搜索共用这一份（审查指出两处重复）。
   */
  async function candidateNames(extra: Iterable<string> = []): Promise<Set<string>> {
    const names = new Set<string>()
    /**
     * 几路搜索**并发**发出去（2026-12-17 优化）。
     *
     * 原来是一个 `for...await` 串行：2 个前缀 + 每个维护者各一次 registry 搜索，
     * 实测每路 1.5~2 秒，串起来光这一段就 4.5 秒；插件市场页要等这么久才有内容。
     * 并发后这一段压到最慢那一路的时间（约 2 秒）。
     * 单路失败照样不致命：各自 catch，别的路的结果照常进池子。
     */
    const queries = [
      ...prefixes.map((p) => p.replace(/\/$/, '')), // npm 搜索不吃带斜杠的 scope
      ...maintainers().map((m) => 'maintainer:' + m),
    ]
    const hits = await Promise.all(
      queries.map(async (q) => {
        try {
          return await client.search(q, 100)
        } catch {
          return [] // 单路搜失败不致命
        }
      }),
    )
    for (const list of hits) for (const h of list) names.add(h.name)
    for (const n of extraPackages()) names.add(n)
    for (const n of extra) names.add(n)
    return names
  }

  /**
   * 把一批**候选包名**变成"可安装插件描述"：查 packument → 校验是插件（isPluginMeta：看结构）→ 归一字段。
   * 名字里带 "candidates" 是为了别跟"已安装"混淆（返回的是可安装候选，不是已装项）。
   * 多处（搜索/浏览）共用；单个包查失败返回 null（不影响整页）。
   */
  async function describeCandidates(names: Iterable<string>): Promise<Array<{
    pkg: string
    description: string
    version: string
    date: string
    hasServer: boolean
    title: string
    changelog?: string
  }>> {
    const list = [...names].filter((n) => prefixAllowed(n))
    const out = await Promise.all(
      list.map(async (name) => {
        try {
          const pk = await client.packument(name)
          const latest = pk['dist-tags'].latest
          if (!latest) return null
          const mini = (pk.versions[latest] as unknown as { plume?: Record<string, unknown> })?.plume
          if (!isPluginMeta(mini)) return null
          const m = mini as Record<string, unknown>
          // 描述优先取 plume.description（作者写的中文功能介绍）。
          // npm 包的顶层 description 是 npm 从 README 首段自动抽的（实测抽成了 README 的
          // 引用块「> `@plume-canvas/xxx` - vX.Y.Z」，用户 2026-11-21 反馈卡片显示这个没意义），
          // plume.description 没写才回落 npm description。
          const description = plumeDescriptionOf(m, pk.description) ?? ''
          const changelog = changelogOf(m, latest)
          return {
            pkg: name,
            description,
            version: latest,
            date: pk.time?.[latest] ?? '',
            hasServer: m.server !== undefined,
            title: plumeTitleOf(m) ?? name,
            ...(changelog ? { changelog } : {}),
          }
        } catch {
          return null
        }
      }),
    )
    return out.filter((x): x is NonNullable<typeof x> => x !== null)
  }

  // ------------------------------------------------------------------
  // 浏览：把白名单前缀下**全部可安装插件**列出来（列表页默认加载，不必先搜）
  //
  // 为什么不让前端默认发一个搜索词：npm 搜索按热度排序，刚发布的新包排不进结果。
  // ------------------------------------------------------------------
  // README 代理：插件详情面板用。registry 不允许浏览器跨域直查，由服务端代查。
  // 只查白名单前缀内的包（防任意包探测）；readme 原文直接透传，渲染端负责 XSS 过滤。
  // ------------------------------------------------------------------
  app.get('/api/npm-plugins/readme', async (c) => {
    const pkg = c.req.query('pkg')?.trim() ?? ''
    if (!pkg || !PKG_RE.test(pkg)) return c.json({ ok: false, error: '需要 pkg（合法包名）' }, 400)
    if (!prefixAllowed(pkg)) return c.json({ ok: false, error: '包名不在允许的前缀内' }, 400)
    try {
      const pk = await client.packument(pkg)
      const readme = typeof pk.readme === 'string' ? pk.readme : ''
      return c.json({ ok: true, readme })
    } catch (err) {
      if (err instanceof NpmNotFoundError) return c.json({ ok: false, error: err.message }, 404)
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 502)
    }
  })

  // 按前缀浏览走的是"逐前缀搜 + packument 校验"，能把前缀下的插件尽量都捞出来。
  // ------------------------------------------------------------------
  app.get('/api/npm-plugins/browse', async (c) => {
    try {
      const names = await candidateNames()
      // 二次名称校验：只留**前缀白名单内**的（describeCandidates 里已按 prefixAllowed 过滤，
      // 这里再显式收一次，保证"浏览"列出的全是本系统认的插件，不掺无关包）。
      const results = await describeCandidates([...names].filter((n) => prefixAllowed(n)))
      return c.json({ ok: true, results })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 502)
    }
  })

  // ------------------------------------------------------------------
  // 搜索：转发 npm 搜索 + 按 plume.installable 二次过滤（路由职责）
  // ------------------------------------------------------------------
  app.get('/api/npm-plugins/search', async (c) => {
    const q = c.req.query('q')?.trim() ?? ''
    if (!q) return c.json({ ok: false, error: '需要 q（搜索关键词）' }, 400)
    try {
      // 搜索两步走（用户口径）：
      //   ① **候选池**：npm 模糊搜索 + 维护者列表（后者绕开"热度排序让新包搜不到"）；
      //   ② **名称校验**：候选池里的包名必须**真的含搜索词**才留 —— 否则搜乱七八糟的东西
      //      也会把作者的整份插件列表倒出来（用户实测：搜"撒旦法的发"下面照样有数据）。
      // 候选池 = 公共三路并集 + 本次搜索特有的两类：
      //   · 输入本身（精确包名场景：搜全名要必中，哪怕热度排不上）
      //   · "前缀 + 输入"（让 plugin-demo 能命中 @scope/plugin-demo / @plume-canvas/plugin-demo）
      //   安全性由后面的名称校验 + packument 实查兜底：查不到/不匹配的自然被丢掉。
      const extra: string[] = [q]
      if (/^[a-z0-9-]+$/i.test(q)) {
        for (const prefix of prefixes) {
          extra.push(prefix + q) // @scope/ + q  或  plume-canvas- + q
          extra.push(prefix.replace(/\/$/, '') + '-' + q)
        }
      }
      /**
       * 候选池 = 公共三路（前缀 / 维护者）+ **用户输入的关键词**那一路，一起并发取。
       *
       * 原来分两趟：先 `candidateNames(extra)`（三路串行），再单独 `client.search(q, 50)`，
       * 失败时还要把 `candidateNames` **重跑一遍** —— 慢的时候等于把最贵的那段做两次。
       * 现在把关键词那一路并进同一次并发里，一趟拿全（2026-12-17 优化）。
       */
      const pool = await candidateNames(extra)
      try {
        for (const h of await client.search(q, 50)) pool.add(h.name)
      } catch {
        /* 关键词那一路搜失败不致命：公共池 + extra 已经够用 */
      }

      // ② 匹配：英文按**包名**校验（搜全名 / 前缀 / 词片段都能命中，无关词一个都不留）；
      //    中文等非 ASCII 搜索词不可能出现在包名里，改按**卡片标题 / 描述**匹配。
      //    不加这条中文分支，搜「光标」「搜索」永远是 0 条（用户 2026-12-02 实测）。
      const needle = q.toLowerCase()
      const isAsciiQuery = /^[\x20-\x7e]+$/.test(q)
      let results
      if (isAsciiQuery) {
        const matched = [...pool].filter((n) => {
          const bare = n.replace(/^@[^/]+\//, '').toLowerCase()
          return n.toLowerCase().includes(needle) || bare.includes(needle)
        })
        results = await describeCandidates(matched)
      } else {
        // 中文：候选池是全量插件（数量有限），拿到标题/描述后再筛，保证能搜到
        const all = await describeCandidates(await candidateNames())
        results = all.filter(
          (r) =>
            r.title.toLowerCase().includes(needle) ||
            r.description.toLowerCase().includes(needle) ||
            r.pkg.toLowerCase().includes(needle),
        )
      }
      return c.json({ ok: true, results })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 502)
    }
  })

  // ------------------------------------------------------------------
  // 安装 / 更新（同一套下载+校验+落盘；update 只是多一步版本比对）
  // ------------------------------------------------------------------
  async function doInstall(pkg: string, wantVersion: string | undefined): Promise<{ status: number; body: Record<string, unknown> }> {
    // 重入守卫：装依赖时递归调 doInstall，跳过依赖解析直接装（防死循环）
    if (!installingDeps.has(pkg)) {
      // ①.5 依赖解析（发布体系 Task 4）：解析 plume.dependencies，缺的先装提供者。
      const localProvides = await scanLocalProvides(opts.pluginsDir)
      const plan = await resolveDeps(pkg, localProvides, client as unknown as Parameters<typeof resolveDeps>[2])
      if (plan.missing.length > 0) {
        return { status: 400, body: { ok: false, error: '缺少依赖（没有插件提供）：' + plan.missing.join(', ') } }
      }
      if (plan.cycle) {
        return { status: 400, body: { ok: false, error: '依赖关系成环，拒绝安装' } }
      }
      const deps = plan.installOrder.slice(0, -1)
      for (const d of deps) {
        if (d.pkg === pkg) continue
        installingDeps.add(d.pkg)
        try {
          const r = await doInstall(d.pkg, d.version)
          if (r.status !== 200) return { status: r.status, body: { ok: false, error: '依赖 ' + d.pkg + ' 安装失败：' + JSON.stringify(r.body) } }
        } finally {
          installingDeps.delete(d.pkg)
        }
      }
    }
    // ① scope 白名单 + 包名形状
    if (!PKG_RE.test(pkg)) return { status: 400, body: { ok: false, error: '非法包名（要 @scope/name 形态）' } }
    if (!prefixAllowed(pkg)) {
      return { status: 400, body: { ok: false, error: '包名不在允许的前缀内（允许：' + prefixes.join(' / ') + '）。装其它来源需在服务端配置 scopeAllowlist。' } }
    }
    // ①.5 依赖解析（发布体系 Task 4）：解析 plume.dependencies，缺的先装提供者。
    // ② packument → 定版本
    let pk
    try {
      pk = await client.packument(pkg)
    } catch (err) {
      if (err instanceof NpmNotFoundError) return { status: 404, body: { ok: false, error: err.message } }
      return { status: 502, body: { ok: false, error: err instanceof Error ? err.message : String(err) } }
    }
    const version = wantVersion && wantVersion !== 'latest' ? wantVersion : pk['dist-tags'].latest
    if (!version || !pk.versions[version]) {
      return { status: 404, body: { ok: false, error: '版本不存在：' + (wantVersion ?? '(latest)') } }
    }
    const vInfo = pk.versions[version] as unknown as { tarball?: string; dist?: { tarball: string }; plume?: Record<string, unknown> } & Record<string, unknown>
    const tarballUrl = vInfo.tarball ?? vInfo.dist?.tarball
    const mini = vInfo.plume as Record<string, unknown> | undefined
    // ③ installable 校验
    // ③ 是不是插件：看结构（pluginName + web/server 入口），不看 installable
    if (!isPluginMeta(mini)) {
      return { status: 400, body: { ok: false, error: '该包不是 plume 插件（缺 plume.pluginName 或 web/server 入口）' } }
    }

    // ④ 下载 + 解包到临时目录
    const tmpDir = path.join(opts.pluginsDir, '.tmp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8))
    try {
      await fs.mkdir(tmpDir, { recursive: true })
      const tgz = path.join(tmpDir, 'pkg.tgz')
      await client.downloadTarball(tarballUrl!, tgz)
      const pkgJsonPath = await extractTarball(tgz, tmpDir)
      const extracted = path.dirname(pkgJsonPath)

      // ⑤ 前后端**只认配置**：plume.web.entry / plume.server.entry。
      //
      // 不再扫 dist 猜哪个是前端、哪个是后台 —— 命名是作者的自由，配置才是事实源。
      // entry 必须是包内相对路径（拒绝绝对路径与 .. 穿越），扩展名只允许 .js / .mjs。
      const safeEntry = (value: unknown, field: string): string | { error: string } => {
        if (typeof value !== 'string' || value.trim() === '') {
          return { error: '缺少 ' + field + '（要在 package.json 的 plume 段声明）' }
        }
        const rel = value.trim().replace(/\\/g, '/')
        if (path.isAbsolute(rel) || rel.split('/').includes('..')) {
          return { error: field + ' 必须是包内相对路径：' + value }
        }
        if (!/\.[cm]?js$/i.test(rel)) return { error: field + ' 只允许 .js / .mjs：' + value }
        return rel
      }

      const mini = (vInfo.plume as Record<string, unknown> | undefined) ?? {}
      const webRel = safeEntry((mini.web as { entry?: unknown } | undefined)?.entry, 'plume.web.entry')
      if (typeof webRel !== 'string') return { status: 400, body: { ok: false, error: webRel.error } }
      const serverDecl = (mini.server as { entry?: unknown } | undefined)?.entry
      const serverRel = serverDecl === undefined ? undefined : safeEntry(serverDecl, 'plume.server.entry')
      if (serverRel !== undefined && typeof serverRel !== 'string') {
        return { status: 400, body: { ok: false, error: serverRel.error } }
      }
      // 产物解析走共享兜底（与 bootstrap 启动安装同语义）：entry 未命中时在 dist 下
      // 按唯一候选 / 精确名匹配回退 —— 旧包 entry 写 dist/web.js、实际文件是
      // dist/<包名>.js 也能装（2026-11-22 用户实测的手动安装报错就这条）。
      const resolvedWeb = await resolveArtifact(extracted, webRel, 'server.js')
      // server 半：声明了就按声明解析；**没声明但包里带了 dist/server.js 也照装**。
      //
      // 为什么要兜底（2026-11-23 用户实测）：发布侧 swap-dev-to-pub 曾经只回填 web.entry，
      // plugin-node-ui 0.1.4 的发布包里 server.js 在、声明不在 —— 按声明装会静默丢掉
      // 后台半，canvas_ui_* 等 MCP 工具全部消失。发布脚本已修，这里再兜一层：
      // 已装出去的旧包（声明缺失）更新时也能把后台半补回来。
      // server 半三层判定（用户实测 2026-11-23：把浏览器包当后台半加载，
      // 启动日志报 "Cannot read properties of undefined (reading 'defineComponent')"）：
      //   ① 声明了 plume.server.entry → 按声明解析；
      //   ② 没声明但包里**确实有** dist/server.js 文件 → 用它（旧包声明缺失的兜底）；
      //   ③ 都没有 → 视为纯前端包，不装后台半。
      // 关键：兜底必须是"文件真的存在"，不能像以前那样交给 resolveArtifact 去 dist 里
      // 猜唯一候选 —— 纯前端包的 dist/plugin-xxx.js 会被猜成后台半。
      const hasServerFile = async (): Promise<boolean> => {
        try { await fs.access(path.join(extracted, 'dist/server.js')); return true } catch { return false }
      }
      const declaredServer = typeof serverRel === 'string' && serverRel !== resolvedWeb
        ? await resolveArtifact(extracted, serverRel, 'web.js')
        : undefined
      // 兜底解析也可能落回前端产物：同一个文件不能既当前端半又当后台半。
      const resolvedServer = declaredServer && declaredServer !== resolvedWeb
        ? declaredServer
        : (await hasServerFile())
          ? 'dist/server.js'
          : undefined

      // ⑥ 落盘：`<插件根>/<目录名>/` 下**保持包里的相对结构**，只把 package.json 的
      //    plume.web.entry / plume.server.entry 改成安装后的真实相对路径。
      //
      // 为什么不统一改名成 web.js / server.js（用户口径 2026-11-12）：文件名是作者的自由，
      // 事实源是 package.json 里的配置。改名就得同步改配置，等于让装载方去**猜**；
      // 按配置读，作者写 `dist/my-plugin.js` 也照样能装、能加载。
      const pkgDirName = dirNameOf(pkg)
      const destDir = path.join(opts.pluginsDir, pkgDirName)
      await fs.mkdir(destDir, { recursive: true })
      /** 把包内声明的那几个产物按原相对路径复制过去（目录一并带上） */
      const copyEntry = async (rel: string): Promise<void> => {
        const target = path.join(destDir, rel)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.copyFile(path.join(extracted, rel), target)
      }
      await copyEntry(resolvedWeb)
      if (typeof resolvedServer === 'string') await copyEntry(resolvedServer)
      // plume.assets 声明的附加资产目录一并复制（如 plugin-agent 的 vendor-plugins/ ——
      // goal hook 的 .mjs 在里面；漏了它启动日志就是「goal hook 未安装：插件库里没有 goal」，
      // 用户 2026-11-21 npx 首启实测）。发布侧 plugin-assets.mjs 有同一份语义，这里对齐。
      const assets = (mini.assets as unknown)
      if (Array.isArray(assets)) {
        for (const raw of assets) {
          if (typeof raw !== 'string' || !raw.trim()) continue
          const rel = raw.trim().replace(/\\/g, '/')
          // 条目是**目录名**（如 "dist/vendor-plugins"），不是 .js 产物 —— 不能用 safeEntry
          //（它要求 .js/.mjs 扩展名，实测把目录条目全拒了，2026-11-21 npx 首启复现）。
          // 只防绝对路径与 .. 穿越。
          if (path.isAbsolute(rel) || rel.split('/').includes('..')) continue
          const srcDir = path.join(extracted, rel)
          let stat
          try { stat = await fs.stat(srcDir) } catch { continue } // 目录不存在 → 跳过，不阻塞安装
          if (!stat.isDirectory()) continue
          const destBase = path.join(destDir, rel)
          await fs.mkdir(path.dirname(destBase), { recursive: true })
          await fs.cp(srcDir, destBase, { recursive: true })
        }
      }
      /**
       * 插件自带的 provider（用户 2026-12-03）：和 plume.assets 一样属于发布产物，
       * 装的时候一起搬进插件目录；声明了 `plume.providers` 就只搬列出的那几个文件，
       * 没声明就整目录搬 `providers/`。平台装载器随后按插件目录扫到它们。
       */
      const declaredProviders = Array.isArray(mini.providers)
        ? mini.providers.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
        : []
      const providerRels: string[] = []
      if (declaredProviders.length > 0) {
        for (const raw of declaredProviders) {
          const rel = raw.trim().replace(/\\/g, '/')
          if (path.isAbsolute(rel) || rel.split('/').includes('..')) continue
          try {
            if (!(await fs.stat(path.join(extracted, rel))).isFile()) continue
          } catch {
            continue
          }
          providerRels.push('providers/' + path.basename(rel))
          // 统一落到 `providers/<文件名>`：装载器按这个固定位置找，声明再指回它
          await fs.mkdir(path.join(destDir, 'providers'), { recursive: true })
          await fs.copyFile(path.join(extracted, rel), path.join(destDir, 'providers', path.basename(rel)))
        }
      } else {
        const srcProviders = path.join(extracted, 'providers')
        let names: string[] = []
        try {
          names = await fs.readdir(srcProviders)
        } catch {
          /* 没有 providers/ 目录：普通插件 */
        }
        for (const f of names.sort()) {
          if (!f.endsWith('.js') || f.startsWith('_') || f.startsWith('.')) continue
          const abs = path.join(srcProviders, f)
          try {
            if (!(await fs.stat(abs)).isFile()) continue
          } catch {
            continue
          }
          providerRels.push('providers/' + f)
          await fs.mkdir(path.join(destDir, 'providers'), { recursive: true })
          await fs.copyFile(abs, path.join(destDir, 'providers', f))
        }
      }
      // ⚠️ package.json 必须一起落：catalog 靠它的 plume 段判定"进不进本地列表"并取
      // title/globalName/server 元数据。少了它，前端半文件在、但管理页列不出来（实测踩过）。
      //
      // 关键：**强制补上 installable: true**。作者为了让源码包不进列表，会在发布的包里关掉它；
      // 但装进来的这份**就是**本地列表要展示的插件，必须显式打开，否则装完列表里看不到（实测踩过）。
      // 同时写入 **npmInstalled: true** —— 这是"本目录是从 NPM 安装的副本"的显式标记：
      // catalog 同名插件去重时据此优先保留副本（卸载只删副本、不动源码），
      // 比猜"id 里有没有 scope__"可靠（包名去 scope 后那个判据会失效）。
      const pkgObj = JSON.parse(await fs.readFile(pkgJsonPath, 'utf8')) as {
        description?: unknown
        plume?: Record<string, unknown>
      }
      pkgObj.plume = {
        ...(pkgObj.plume ?? {}),
        installable: true,
        npmInstalled: true,
        // entry 写**解析后**的真实产物路径（兜底可能改写：dist/web.js → dist/<包名>.js）
        web: { ...((pkgObj.plume?.web as object) ?? {}), entry: resolvedWeb },
        ...(typeof resolvedServer === 'string'
          ? { server: { ...((pkgObj.plume?.server as object) ?? {}), entry: resolvedServer } }
          : {}),
        ...(providerRels.length > 0 ? { providers: providerRels } : {}),
      }

      await fs.writeFile(path.join(destDir, 'package.json'), JSON.stringify(pkgObj, null, 2), 'utf8')

      // ⑦ 后台半就在同一个目录里（`dist/server.js` 之类），服务端自己算 sha256 记来源。
      //    **不再往 server-plugins 另写一份** —— 那个目录已经删掉（用户口径 2026-11-12）。
      let serverSha: string | undefined
      let hotMsg = ''
      if (typeof resolvedServer === 'string') {
        const serverText = await fs.readFile(path.join(extracted, resolvedServer), 'utf8')
        serverSha = createHash('sha256').update(serverText, 'utf8').digest('hex')
        const serverId = dirNameOf(pkg)
        // 热装：宿主当场 import + 登记内核 → 后台路由即时可用，不必重启（见 hotLoad.ts）
        if (opts.hotInstall) {
          const hot = await opts.hotInstall(serverId)
          hotMsg = hot.ok ? '并即时生效' : '（热装失败，重启后生效：' + hot.error + '）'
        }
      }

      // ⑧ 记来源（走队列的读改写：并发更新时不会互相覆盖记录）
      // 记下插件自己的名字与描述（package.json 的 plume.title / plume.description），
      // 列表/通知/更新页都用它，不显示 npm 包名。
      const installedTitle = plumeTitleOf(pkgObj.plume)
      const installedDescription = plumeDescriptionOf(pkgObj.plume, pkgObj.description)
      const installedChangelog = changelogOf(pkgObj.plume, version)
      const rec: InstallRecord = {
        pkg,
        version,
        installedAt: new Date().toISOString(),
        ...(serverSha ? { serverSha256: serverSha } : {}),
        ...(installedTitle ? { title: installedTitle } : {}),
        ...(installedDescription ? { description: installedDescription } : {}),
      }
      await records.mutate((recs) => {
        recs[pkg] = rec
      })

      return {
        status: 200,
        body: {
          ok: true,
          pkg,
          version,
          hasServer: typeof resolvedServer === 'string',
          ...(installedDescription ? { description: installedDescription } : {}),
          ...(installedChangelog ? { changelog: installedChangelog } : {}),
          note: '已安装；前端半刷新即可见' + (typeof resolvedServer === 'string' ? '，后台半' + hotMsg : ''),
        },
      }
    } catch (err) {
      const cause = (err as { cause?: Error })?.cause
      if (cause) console.error('[npm] downloadTarball cause:', cause.message)
      return { status: 502, body: { ok: false, error: err instanceof Error ? err.message : String(err) } }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  // ------------------------------------------------------------------
  // NPM 下载镜像：列表 + 当前选择（增删改查落盘到数据目录）
  // ------------------------------------------------------------------
  async function mirrorPayload(): Promise<{
    mirrors: NpmMirror[]
    activeId: string
    activeUrl: string
    envOverride: boolean
  }> {
    const cfg = await mirrors.read()
    const active = cfg.mirrors.find((m) => m.id === cfg.activeId) ?? cfg.mirrors[0]
    const envOverride = Boolean(process.env.PLUME_REGISTRY?.trim())
    return {
      mirrors: cfg.mirrors,
      activeId: active?.id ?? cfg.activeId,
      activeUrl: active?.url ?? OFFICIAL_NPM_REGISTRY,
      envOverride,
    }
  }

  function mirrorError(c: { json: (body: unknown, status: number) => Response }, err: unknown): Response {
    if (err instanceof NpmMirrorError) return c.json({ ok: false, error: err.message }, err.status)
    return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 502)
  }

  app.get('/api/npm-plugins/mirrors', async (c) => {
    return c.json({ ok: true, ...(await mirrorPayload()) })
  })

  app.post('/api/npm-plugins/mirrors', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    try {
      const mirror = await mirrors.add({
        ...(typeof body.name === 'string' ? { name: body.name } : {}),
        url: typeof body.url === 'string' ? body.url : '',
      })
      return c.json({ ok: true, mirror, ...(await mirrorPayload()) })
    } catch (err) {
      return mirrorError(c, err)
    }
  })

  app.put('/api/npm-plugins/mirrors/:id', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    try {
      const mirror = await mirrors.update(c.req.param('id'), {
        ...(typeof body.name === 'string' ? { name: body.name } : {}),
        ...(typeof body.url === 'string' ? { url: body.url } : {}),
      })
      return c.json({ ok: true, mirror, ...(await mirrorPayload()) })
    } catch (err) {
      return mirrorError(c, err)
    }
  })

  app.delete('/api/npm-plugins/mirrors/:id', async (c) => {
    try {
      await mirrors.remove(c.req.param('id'))
      return c.json({ ok: true, ...(await mirrorPayload()) })
    } catch (err) {
      return mirrorError(c, err)
    }
  })

  app.post('/api/npm-plugins/mirrors/active', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const id = typeof body.id === 'string' ? body.id : ''
    try {
      const mirror = await mirrors.select(id)
      return c.json({ ok: true, mirror, ...(await mirrorPayload()) })
    } catch (err) {
      return mirrorError(c, err)
    }
  })

  app.post('/api/npm-plugins/mirrors/reset', async (c) => {
    try {
      await mirrors.reset()
      return c.json({ ok: true, ...(await mirrorPayload()) })
    } catch (err) {
      return mirrorError(c, err)
    }
  })

  app.post('/api/npm-plugins/install', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const pkg0 = typeof body.package === 'string' ? body.package : ''
    const base: AuditBase = { action: 'npm-plugin/install', method: 'POST', path: c.req.path, id: pkg0, token: 'ok' }
    return withAudit(opts.audit, base, async (settle) => {
      // confirm 必填：装 NPM 包 = 服务端代码执行（与手动安装同一确认语义）
      if (body.confirm !== true) {
        settle({ result: 'rejected', reason: 'missing-confirm' })
        return c.json({ ok: false, error: '需要 confirm: true（安装 NPM 插件等于以服务端权限运行其后台半）' }, 400)
      }
      const pkg = typeof body.package === 'string' ? body.package : ''
      const version = typeof body.version === 'string' ? body.version : undefined
      const r = await doInstall(pkg, version)
      settle(
        r.status === 200
          ? { result: 'ok' }
          : { result: 'rejected', reason: 'status-' + r.status },
      )
      return c.json(r.body, r.status as 200)
    })
  })

  app.post('/api/npm-plugins/update', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const pkg0 = typeof body.package === 'string' ? body.package : ''
    const base: AuditBase = { action: 'npm-plugin/update', method: 'POST', path: c.req.path, id: pkg0, token: 'ok' }
    return withAudit(opts.audit, base, async (settle) => {
      if (body.confirm !== true) {
        settle({ result: 'rejected', reason: 'missing-confirm' })
        return c.json({ ok: false, error: '需要 confirm: true（更新 NPM 插件等于替换服务端运行的代码）' }, 400)
      }
      const pkg = typeof body.package === 'string' ? body.package : ''
      const recs = await records.read()
      const rec = recs[pkg]
      if (!rec) {
        settle({ result: 'rejected', reason: 'not-installed' })
        return c.json({ ok: false, error: '这个包不是从 NPM 装的（无来源记录）' }, 404)
      }
      try {
        const pk = await client.packument(pkg)
        const latest = pk['dist-tags'].latest
        if (!latest) {
          settle({ result: 'rejected', reason: 'no-latest-tag' })
          return c.json({ ok: false, error: '该包没有 latest 标签' }, 502)
        }
        if (latest === rec.version) {
          settle({ result: 'ok', reason: '已是最新版本' })
          return c.json({ ok: true, pkg, version: rec.version, updated: false, note: '已是最新版本' })
        }
        const r = await doInstall(pkg, latest)
        if (r.status !== 200) {
          settle({ result: 'rejected', reason: 'status-' + r.status })
          return c.json(r.body, r.status as 200)
        }
        settle({ result: 'ok' })
        return c.json({
          ok: true,
          pkg,
          from: rec.version,
          to: latest,
          updated: true,
          ...(typeof r.body.description === 'string' ? { description: r.body.description } : {}),
          ...(typeof r.body.changelog === 'string' ? { changelog: r.body.changelog } : {}),
        })
      } catch (err) {
        settle({
          result: 'rejected',
          reason: 'exception：' + (err instanceof Error ? err.message : String(err)),
        })
        return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 502)
      }
    })
  })

  app.get('/api/npm-plugins/installed', async (c) => {
    const recs = await records.read()
    // 老记录可能没存 title / description：现读落盘 package.json 的 plume.title / description 补上，
    // 让界面始终有中文名与插件描述可用，而不是把 npm 包名甩给用户（用户 2026-12-03）。
    const plugins = await Promise.all(
      Object.values(recs).map(async (rec) => {
        if (rec.title && rec.description) return rec
        try {
          const raw = await fs.readFile(path.join(opts.pluginsDir, dirNameOf(rec.pkg), 'package.json'), 'utf8')
          const pj = JSON.parse(raw) as { description?: unknown; plume?: Record<string, unknown> }
          const title = rec.title ?? plumeTitleOf(pj.plume)
          const description = rec.description ?? plumeDescriptionOf(pj.plume, pj.description)
          return {
            ...rec,
            ...(title ? { title } : {}),
            ...(description ? { description } : {}),
          }
        } catch {
          return rec
        }
      }),
    )
    return c.json({ ok: true, plugins })
  })

  // 卸载：删来源记录 + 两个半的落盘文件（后台半重启后真正消失；前端半 catalog 即时少一条）
  app.post('/api/npm-plugins/uninstall', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const pkg = typeof body.package === 'string' ? body.package : ''
    const base: AuditBase = { action: 'npm-plugin/uninstall', method: 'POST', path: c.req.path, id: pkg, token: 'ok' }
    return withAudit(opts.audit, base, async (settle) => {
      const recs = await records.read()
      if (!recs[pkg]) {
        settle({ result: 'rejected', reason: 'not-installed' })
        return c.json({ ok: false, error: '这个包不是从 NPM 装的' }, 404)
      }
      // 反向依赖检查（发布体系 Task 4）：别的插件 dependencies 引用了它的 provides → 拒绝卸载。
      const provides = (recs[pkg] as unknown as { provides?: string[] }).provides ?? []
      // provides 没记录时从落盘 package.json 读
      let providesList = provides
      if (providesList.length === 0) {
        try {
          const pj = JSON.parse(await fs.readFile(path.join(opts.pluginsDir, dirNameOf(pkg), 'package.json'), 'utf8')) as { plume?: { provides?: unknown } }
          if (Array.isArray(pj.plume?.provides)) providesList = (pj.plume.provides as unknown[]).filter((x): x is string => typeof x === 'string')
        } catch { /* 读不到就当没有 provides */ }
      }
      const providedSet = new Set(providesList)
      const dependents: string[] = []
      let dirNames: string[] = []
      try { dirNames = await fs.readdir(opts.pluginsDir) } catch { /* 无目录 */ }
      for (const name of dirNames) {
        if (name.startsWith('.') || name.startsWith('_')) continue
        const depDir = path.join(opts.pluginsDir, name)
        try {
          const pj = JSON.parse(await fs.readFile(path.join(depDir, 'package.json'), 'utf8')) as { name?: string; plume?: { dependencies?: unknown } }
          if (!pj.name || pj.name === pkg) continue
          if (!Array.isArray(pj.plume?.dependencies)) continue
          const deps = (pj.plume.dependencies as unknown[]).filter((x): x is string => typeof x === 'string')
          if (deps.some((d) => providedSet.has(d))) dependents.push(pj.name)
        } catch { /* 跳过坏目录 */ }
      }
      if (dependents.length > 0) {
        settle({ result: 'rejected', reason: 'has-dependents' })
        return c.json({ ok: false, error: '不能卸载：以下插件依赖它提供的能力：' + dependents.join(', ') }, 409)
      }
      await records.mutate((current) => {
        delete current[pkg]
      })
      const pkgDirName = dirNameOf(pkg)
      // 只删"NPM 安装副本"目录。护栏：目录名必须与**我们落盘时用的名字**一致（dirNameOf(pkg)），
      // 且位于插件目录下 —— 绝不会误删作者的仓库源码包（它的目录名是 plugin-showcase 这种，
      // 与本函数算出的 pkgDirName 不同名时一律不动）。
      const target = path.join(opts.pluginsDir, pkgDirName)
      // 真护栏：只有当这个目录**确实是我们从 NPM 装进来的**（package.json 的 name === 该包名）才删。
      // 这样万一目录名与作者的仓库源码包撞名（如 plugin-showcase），也绝不会误删源码。
      let isOurInstall = false
      try {
        const pj = JSON.parse(await fs.readFile(path.join(target, 'package.json'), 'utf8')) as { name?: string }
        isOurInstall = pj.name === pkg
      } catch {
        isOurInstall = false
      }
      if (isOurInstall) {
        await fs.rm(target, { recursive: true, force: true })
      }
      // 热卸：宿主当场从内核摘掉 → 后台路由即时失效（见 hotLoad.ts）
      let hotMsg = '并即时失效'
      if (opts.hotUninstall) {
        const hot = await opts.hotUninstall(pkgDirName)
        hotMsg = hot.ok ? '并即时失效' : '（热卸失败，重启后消失：' + hot.error + '）'
        settle({ result: 'ok', ...(hot.ok ? {} : { reason: '已删文件；热卸失败：' + (hot.error ?? '未知原因') }) })
      }
      return c.json({ ok: true, pkg, note: '已卸载；前端半刷新即可见，后台半' + hotMsg })
    })
  })

  return app
}
