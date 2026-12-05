/**
 * skillsHost —— 把「技能清单 + 安装器 + 启动任务」装配进宿主，并挂上 HTTP 接口。
 *
 * 为什么放在宿主：技能是跨 Agent 的磁盘资产，装一次给所有 Agent 共用；
 * Agent 插件只通过端口 `skillLibrary` 调用，保持单文件产物不拖下载器。
 */
import path from 'node:path'
import { Hono } from 'hono'
import type { Context } from '@plume-canvas/kernel'
import {
  SkillsInstaller,
  planFromRef,
  skillDirOf,
  type SkillRef,
  type SkillStatusView,
} from './installer.js'
import { SkillsRegistry, BUILTIN_SKILLS, isSafeRegistryUrl } from './registry.js'
import {
  dedupeTasks,
  readBootstrapTasks,
  recordBootstrapResult,
  removeBootstrapTasks,
  upsertBootstrapTask,
  type AgentSkillBootstrapTask,
} from './bootstrap.js'
import type { AgentKvPort } from './types.js'
import { collectProviderSkillRefs } from './refs.js'
import type { Provider } from '../providers/types.js'

/** 宿主注入给 Agent 后台的「技能库端口」 */
export interface SkillLibraryPort {
  /** 共享库根目录 */
  root: string
  /** 列已装技能 */
  list(): Promise<SkillStatusView[]>
  /** 全部技能状态（已装 + 失败 + 清单里还没装的） */
  status(): Promise<SkillStatusView[]>
  /** 按 key 读 SKILL.md */
  read(key: string): Promise<string | undefined>
  /** 按引用安装（幂等；失败返回 failed 状态，不抛） */
  ensure(
    ref: SkillRef,
    opts?: { force?: boolean; link?: boolean; agentId?: string },
  ): Promise<SkillStatusView>
  /** 技能真实目录（给 Agent 指路文件用） */
  dirOf(key: string): string
}

export interface SkillsHostOptions {
  dataDir: string
  kv: AgentKvPort
  /** 远程清单 URL（空 = 只用内置种子） */
  registryUrl?: string
  /** 列当前装载的 provider（聚合技能引用用） */
  providers: () => Provider[]
  log?: (message: string, extra?: unknown) => void
  /** 安装成功后把共享技能挂到指定 Agent；没给 agentId = 当前 Agent */
  linkToAgent?: (key: string, agentId?: string) => Promise<void>
  /**
   * 离线：只读本地缓存，不拉远程清单、不自动装种子（测试 / 无网部署）。
   * 手动安装接口照常可用（用户明确点了才装）。
   */
  offline?: boolean
}

export interface SkillsHost {
  installer: SkillsInstaller
  registry: SkillsRegistry
  /** 端口：交给 Agent 插件 */
  port: SkillLibraryPort
  /** 启动任务端口：交给 Agent 插件登记内置种子 */
  bootstrapPort: {
    seed(tasks: Array<{ id: string; ref: unknown; optional?: boolean; order?: number }>): Promise<void>
  }
  /** 挂到宿主 app 的接口（管理鉴权由调用方统一加） */
  routes: Hono
  /** 启动时跑一次：读缓存 + 拉远程 + 装启动任务（永不抛） */
  bootstrap(): Promise<void>
  /** 刷新远程清单 */
  refresh(): Promise<void>
}

/** 从 `<数据根>/settings.json` 读技能清单 URL（设置页可改） */
export const SKILL_REGISTRY_URL_KEY = 'agent-skill-registry-url'

/** 从一条引用推导出技能 key（失败状态落盘要用；推不出来就返回空串） */
function refKeyOf(ref: SkillRef): string {
  if ('key' in ref && ref.key) return ref.key
  if ('github' in ref && ref.github) {
    return (ref.key ?? ref.github.repo.split('/').pop() ?? '').toLowerCase()
  }
  if ('npx' in ref && ref.key) return ref.key
  return ''
}

/**
 * 建技能宿主。只做装配，不联网；真正的启动安装由 `bootstrap()` 触发。
 */
export function createSkillsHost(opts: SkillsHostOptions): SkillsHost {
  const dataDir = path.resolve(opts.dataDir)
  const skillsDir = path.join(dataDir, 'skills')
  const log = opts.log ?? ((m, extra) => console.log('[skills] ' + m, extra ?? ''))
  const configuredRegistryUrl = (opts.registryUrl ?? '').trim()
  const installer = new SkillsInstaller({ skillsDir, log })
  const registry = new SkillsRegistry({
    cacheFile: path.join(skillsDir, '.registry.json'),
    ...(opts.registryUrl !== undefined ? { url: configuredRegistryUrl } : {}),
    ...(opts.offline ? { offline: true } : {}),
    log,
  })

  const port: SkillLibraryPort = {
    root: skillsDir,
    list: () => installer.list(),
    status: () => statusView(),
    read: (key) => installer.readSkill(key),
    ensure: async (ref, o) => {
      try {
        const plan = planFromRef(ref, (k) => registry.lookup(k))
        const status = await installer.ensure(plan, o)
        if (status.state !== 'ready' || !o?.link) return status
        try {
          if (!opts.linkToAgent) throw new Error('当前宿主没有连接 Agent')
          await opts.linkToAgent(status.key, o?.agentId)
          return { ...status, linkedToAgent: true }
        } catch (err) {
          return {
            ...status,
            state: 'failed',
            error: '技能已下载，但挂到当前 Agent 失败：' + (err instanceof Error ? err.message : String(err)),
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        const key = refKeyOf(ref)
        // 「key 不在清单」发生在安装器之前，补一条失败记录，设置页才看得到原因。
        if (key) await installer.recordFailure(key, message)
        return { key, state: 'failed', error: message }
      }
    },
    dirOf: (key) => skillDirOf(skillsDir, key),
  }

  /** 内置种子：只在 `seeded` 标记没写过时补一次（用户删了不会每次回来） */
  /**
   * 「内置技能文件」是否已播种。
   *
   * 用新名字而不是老数据里的 `agent-skill-seeded`：那个键在旧版本就被写过，
   * 直接复用会让升级后的用户永远跳过首次安装（实测：磁盘上没有技能，标记却是 true）。
   */
  const SEEDED_KEY = 'agent-skill-library-seeded'
  async function seedBuiltins(
    extra: Array<{ id: string; ref: unknown; optional?: boolean; order?: number }> = [],
  ): Promise<void> {
    const seeded = await opts.kv.get<unknown>('config', SEEDED_KEY).catch(() => undefined)
    if (!seeded) {
      let allReady = true
      for (const key of Object.keys(BUILTIN_SKILLS)) {
        // 启动时装的技能也要挂到当前 Agent；只放共享库时 Agent 自己的技能列表看不到。
        const status = await port.ensure(
          { key },
          opts.linkToAgent ? { link: true } : undefined,
        )
        if (status.state === 'failed') {
          allReady = false
          log('内置技能安装失败（下次启动重试）：' + key, status.error)
        }
      }
      // 全部成功才记「已播种」；有一个失败就留着重试，避免一次断网永远跳过。
      if (allReady) await opts.kv.set('config', SEEDED_KEY, true).catch(() => undefined)
    }
    // Agent 自带的种子也走同一批启动任务（装不装由用户删不删决定）
    for (const t of extra) {
      await upsertBootstrapTask(opts.kv, {
        id: t.id,
        owner: 'agent',
        ref: t.ref as SkillRef,
        ...(typeof t.order === 'number' ? { order: t.order } : {}),
        ...(typeof t.optional === 'boolean' ? { optional: t.optional } : {}),
      })
    }
  }

  /**
   * 跑一条启动任务：装完顺手挂到当前 Agent。
   *
   * 为什么必须 `link: true`：Agent 的技能列表只读自己的
   * `agent_state/skills/`；只装进共享库 `.plume/skills/` 时，首次启动 / 新 Agent
   * 在界面上看不到这些内置技能。
   */
  async function runOneTask(t: AgentSkillBootstrapTask): Promise<SkillStatusView> {
    const r = await port.ensure(t.ref, opts.linkToAgent ? { link: true } : undefined)
    await recordBootstrapResult(opts.kv, t.owner, t.id, {
      state: r.state === 'ready' ? 'ready' : 'failed',
      ...(r.state === 'failed' && r.error ? { error: r.error } : {}),
    }).catch(() => undefined)
    if (r.state === 'failed') {
      log(
        '启动任务失败' + (t.optional === false ? '（声明为必装）' : '（不拦启动）') + '：' + t.id,
        r.error,
      )
    }
    return r
  }

  /** 跑全部启动任务（插件注册的 + 内置种子） */
  async function runBootstrapTasks(): Promise<void> {
    const tasks = dedupeTasks(await readBootstrapTasks(opts.kv))
    for (const t of tasks.sort((a, b) => (a.order ?? 100) - (b.order ?? 100))) {
      await runOneTask(t)
    }
  }

  /** 统一状态口径：安装器结果 + 清单里尚未安装的 key。 */
  async function statusView(): Promise<SkillStatusView[]> {
    const installed = await installer.list()
    const known = registry.get().skills
    const byKey = new Map(installed.map((s) => [s.key, s]))
    const out: SkillStatusView[] = [...installed]
    for (const [key, entry] of Object.entries(known)) {
      if (byKey.has(key)) continue
      out.push({
        key,
        ...(entry.title ? { title: entry.title } : {}),
        ...(entry.description ? { description: entry.description } : {}),
        state: 'missing',
      })
    }
    return out.sort((a, b) => a.key.localeCompare(b.key))
  }

  async function bootstrap(): Promise<void> {
    /*
     * URL 存在 settings.json 的 KV 里。必须先读它，再读缓存：
     * 用户清空地址后，缓存里的旧 URL 不能又冒出来。
     */
    if (opts.registryUrl === undefined) {
      const saved = await opts.kv
        .get<unknown>('config', SKILL_REGISTRY_URL_KEY)
        .catch(() => undefined)
      if (typeof saved === 'string') {
        registry.setUrl(saved)
      }
    }
    await registry.loadCache()
    // 启动任务（插件在 host.start 之后才装配，宿主会在这之后调用 bootstrap）
    await runBootstrapTasks().catch(() => undefined)
    /**
     * 测试环境不联网：单测会反复 createCloudServer，真去 GitHub 下载内置技能
     * 既慢又会把测试拖超时（实测 securityWiring 5s 超时）。
     * 生产启动才后台拉清单 / 装种子；测试里要验安装就显式调 install 接口。
     */
    if (opts.offline) return
    // 联网刷新放后台跑：不阻塞服务启动
    void registry.refresh().then(() => runBootstrapTasks()).catch(() => undefined)
    void seedBuiltins().catch(() => undefined)
  }

  async function refresh(): Promise<void> {
    await registry.refresh()
  }

  const routes = new Hono()

  /** 清单状态（来源 / 上次检查 / 是否缓存） */
  routes.get('/api/agent/skills/registry', async (c) => {
    const s = registry.get()
    return c.json({
      ok: true,
      url: s.url,
      checkedAt: s.checkedAt ?? null,
      fromCache: s.fromCache,
      ...(s.error ? { error: s.error } : {}),
      count: Object.keys(s.skills).length,
      skills: Object.entries(s.skills).map(([key, e]) => ({
        key,
        ...(e.title ? { title: e.title } : {}),
        ...(e.description ? { description: e.description } : {}),
        source: e.source,
      })),
    })
  })

  routes.post('/api/agent/skills/registry/refresh', async (c) => {
    await refresh()
    const s = registry.get()
    return c.json({ ok: true, url: s.url, checkedAt: s.checkedAt ?? null, fromCache: s.fromCache, error: s.error ?? null })
  })

  /**
   * 保存作者清单 URL。
   *
   * `refresh: false` 只保存不联网，给设置页“先填地址、稍后再刷新”用；
   * 默认保存后立即刷新，用户填完就能看到条目。
   */
  routes.put('/api/agent/skills/registry', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { url?: unknown; refresh?: unknown } | null
    if (!body || typeof body.url !== 'string') {
      return c.json({ ok: false, error: '需要 url 字符串（空串表示只用内置技能）' }, 400)
    }
    const url = body.url.trim()
    if (url && !isSafeRegistryUrl(url)) {
      return c.json({ ok: false, error: '清单地址必须是合法的 http/https URL' }, 400)
    }
    await opts.kv.set('config', SKILL_REGISTRY_URL_KEY, url)
    registry.setUrl(url)
    if (body.refresh !== false) await refresh()
    const s = registry.get()
    return c.json({
      ok: true,
      url: s.url,
      checkedAt: s.checkedAt ?? null,
      fromCache: s.fromCache,
      error: s.error ?? null,
      count: Object.keys(s.skills).length,
    })
  })

  /** 按引用安装（设置页 / Agent 手动触发） */
  routes.post('/api/agent/skills/install', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { key?: unknown; ref?: unknown; force?: unknown } | null
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    let ref: SkillRef | undefined
    if (typeof body.key === 'string' && body.key.trim()) ref = { key: body.key.trim() }
    else if (body.ref && typeof body.ref === 'object') ref = body.ref as SkillRef
    if (!ref) return c.json({ ok: false, error: '需要 key 或 ref' }, 400)
    const status = await port.ensure(ref, { force: body.force === true })
    return c.json({ ok: status.state !== 'failed', status })
  })

  /** 全部技能状态（已装 + 清单里没装的） */
  routes.get('/api/agent/skills/status', async (c) => {
    return c.json({ ok: true, skills: await statusView() })
  })

  /** 启动任务：列出 / 手动跑 / 删除 */
  routes.get('/api/agent/skills/bootstrap', async (c) => {
    const tasks = await readBootstrapTasks(opts.kv)
    return c.json({ ok: true, tasks })
  })

  routes.post('/api/agent/skills/bootstrap', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Partial<AgentSkillBootstrapTask> | null
    if (!body || typeof body.id !== 'string' || typeof body.owner !== 'string' || !body.ref) {
      return c.json({ ok: false, error: '需要 id / owner / ref' }, 400)
    }
    const tasks = await upsertBootstrapTask(opts.kv, {
      id: body.id,
      owner: body.owner,
      ref: body.ref as SkillRef,
      ...(typeof body.order === 'number' ? { order: body.order } : {}),
      ...(typeof body.optional === 'boolean' ? { optional: body.optional } : {}),
    })
    // 新注册的任务立即排队：插件热加载后不用等下次重启。装失败会记在任务上，
    // 下次启动或用户点「重试」仍会重跑。
    const task = tasks.find((t) => t.owner === body.owner && t.id === body.id)
    if (task && !opts.offline) void runOneTask(task)
    return c.json({ ok: true, tasks })
  })

  /** 手动重跑一条启动任务（设置页「重试」用） */
  routes.post('/api/agent/skills/bootstrap/:id/run', async (c) => {
    const id = decodeURIComponent(c.req.param('id'))
    const owner = c.req.query('owner') ?? ''
    if (!owner) return c.json({ ok: false, error: '重跑启动任务必须带 owner' }, 400)
    const tasks = await readBootstrapTasks(opts.kv)
    const task = tasks.find((t) => t.id === id && t.owner === owner)
    if (!task) return c.json({ ok: false, error: '没有这条启动任务' }, 404)
    const status = await runOneTask(task)
    return c.json({
      ok: status.state !== 'failed',
      status,
      tasks: await readBootstrapTasks(opts.kv),
    })
  })

  routes.delete('/api/agent/skills/bootstrap/:id', async (c) => {
    const id = decodeURIComponent(c.req.param('id'))
    const owner = c.req.query('owner') ?? ''
    if (!owner) return c.json({ ok: false, error: '删除启动任务必须带 owner' }, 400)
    const tasks = await removeBootstrapTasks(opts.kv, owner, id)
    return c.json({ ok: true, tasks })
  })

  /** Provider 引用的技能（按平台 / 模型分组，给设置页显示） */
  routes.get('/api/skills/refs', async (c) => {
    const rows = collectProviderSkillRefs(opts.providers())
    const installed = new Set((await installer.list()).filter((s) => s.state === 'ready').map((s) => s.key))
    return c.json({
      ok: true,
      refs: rows.map((r) => ({
        ...r,
        refs: r.refs.map((ref) => ({
          ref,
          key: 'key' in ref ? ref.key : undefined,
          installed: 'key' in ref && ref.key ? installed.has(ref.key) : false,
        })),
      })),
    })
  })

  const bootstrapPort = {
    /**
     * Agent 插件启动时登记它的两条内置种子。
     *
     * 只在第一次写（用户删掉任务后不会每次回来）；写失败不拦启动。
     */
    seed: async (tasks: Array<{ id: string; ref: unknown; optional?: boolean; order?: number }>): Promise<void> => {
      // 离线 / 测试环境不写种子：单测会反复建服务，写进去的启动任务会污染
      // 「设置里本来什么都没有」这类断言（实测 routes.test 挂在这）。
      if (opts.offline) return
      // 单独的标记：插件种子与「内置技能文件」是两件事，不能互相吞掉
      const SEED_TASKS_KEY = 'agent-skill-tasks-seeded'
      const seeded = await opts.kv.get<unknown>('config', SEED_TASKS_KEY).catch(() => undefined)
      if (seeded) return
      for (const t of tasks) {
        await upsertBootstrapTask(opts.kv, {
          id: t.id,
          owner: 'agent',
          ref: t.ref as SkillRef,
          ...(typeof t.order === 'number' ? { order: t.order } : {}),
          ...(typeof t.optional === 'boolean' ? { optional: t.optional } : {}),
        })
      }
      await opts.kv.set('config', SEED_TASKS_KEY, true).catch(() => undefined)
    },
  }

  return { installer, registry, port, bootstrapPort, routes, bootstrap, refresh }
}

/**
 * 把技能库接到内核 ctx：插件可通过 `ctx.get('skillLibrary')` 取到。
 * 宿主启动时调用一次即可。
 */
export function injectSkillLibrary(ctx: Pick<Context, 'inject'>, host: SkillsHost): void {
  ctx.inject('skillLibrary', host.port)
}

