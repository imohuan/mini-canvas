/**
 * skillsRegistry —— 作者技能清单（key → 声明式安装配方）的读取与缓存。
 *
 * 设计要点（与计划一致）：
 *   - 清单里只写 `repo: "owner/name"`，不写完整 URL；
 *   - 远程清单拉取失败时继续用上次缓存；首次无缓存则跳过，**不阻塞启动**；
 *   - 内置两条种子只在用户没删过时补装（`seeded` 标记一次性）。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isSafeSkillKey, type SkillRegistryEntry } from './installer.js'

/** 官方作者清单仓库：新增技能只需改这里，不必重新发布 Agent 插件。 */
export const DEFAULT_SKILL_REGISTRY_URL =
  'https://raw.githubusercontent.com/imohuan/plume-canvas-skills/main/skills-registry.json'

/** 内置种子：计划里定的两条 */
export const BUILTIN_SKILLS: Record<string, SkillRegistryEntry> = {
  'seedance-2.0': {
    title: 'Seedance 2.0',
    description: 'Seedance 2.0 全量技能包，包含提示词、运镜、连续性等子技能。',
    license: 'MIT',
    homepage: 'https://github.com/Emily2040/seedance-2.0',
    source: { kind: 'git', repo: 'Emily2040/seedance-2.0', ref: 'main', layout: { mode: 'whole-repo' } },
  },
  'awesome-seedance': {
    title: 'Awesome Seedance 案例包',
    description: '按视频类型拆分的 Seedance 案例技能。',
    license: 'MIT',
    source: {
      kind: 'git',
      repo: 'LearnPrompt/awesome-seedance',
      ref: 'main',
      layout: { mode: 'children', root: 'agents/skills' },
    },
    index: {
      enabled: true,
      title: 'Awesome Seedance',
      description: '先读本索引，再按类型打开对应子目录里的 SKILL.md。',
    },
  },
}

export interface RegistryState {
  /** 清单来源 URL（空串 = 只靠内置种子） */
  url: string
  /** 上次检查时间（毫秒） */
  checkedAt?: number
  /** 上次检查是否用了缓存 */
  fromCache: boolean
  /** 上次检查的错误 */
  error?: string
  skills: Record<string, SkillRegistryEntry>
}

export interface SkillsRegistryOptions {
  /** 缓存落点（`<数据根>/skills/.registry.json`） */
  cacheFile: string
  /** 远程清单 URL（空 = 不拉远程） */
  url?: string
  /** 拉取超时 */
  timeoutMs?: number
  fetchImpl?: typeof fetch
  log?: (message: string, extra?: unknown) => void
  /** 离线：只读缓存，不联网（测试 / 无网部署） */
  offline?: boolean
}

/**
 * 远程清单地址只允许 http / https。
 *
 * 这里不做“只许 GitHub”的限制：作者清单可以放在自己的静态站或对象存储。
 * 但必须挡住 `file:`、`javascript:`、带账号密码的 URL 这类会被当成别的东西执行的输入。
 */
export function isSafeRegistryUrl(raw: string): boolean {
  const value = raw.trim()
  if (!value || value.length > 2048) return false
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    if (url.username || url.password) return false
    return true
  } catch {
    return false
  }
}

/** 校验一条清单项（宁可跳过一条坏数据，也不要整份清单作废） */
function parseEntry(raw: unknown): SkillRegistryEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  const src = o.source
  if (!src || typeof src !== 'object') return undefined
  const s = src as Record<string, unknown>
  const layout = s.layout as Record<string, unknown> | undefined
  const parsedLayout = layout
    ? {
        mode: String(layout.mode ?? '') as 'whole-repo' | 'children' | 'subdir',
        ...(typeof layout.root === 'string' ? { root: layout.root } : {}),
      }
    : undefined
  if (parsedLayout && !['whole-repo', 'children', 'subdir'].includes(parsedLayout.mode)) return undefined
  const entry: SkillRegistryEntry = {
    ...(typeof o.title === 'string' ? { title: o.title } : {}),
    ...(typeof o.description === 'string' ? { description: o.description } : {}),
    ...(typeof o.license === 'string' ? { license: o.license } : {}),
    ...(typeof o.homepage === 'string' ? { homepage: o.homepage } : {}),
    source:
      s.kind === 'npm'
        ? {
            kind: 'npm',
            package: String(s.package ?? ''),
            ...(typeof s.version === 'string' ? { version: s.version } : {}),
            ...(parsedLayout ? { layout: parsedLayout } : {}),
          }
        : {
            kind: 'git',
            repo: String(s.repo ?? ''),
            ...(typeof s.ref === 'string' ? { ref: s.ref } : {}),
            ...(parsedLayout ? { layout: parsedLayout } : {}),
          },
    ...(o.index && typeof o.index === 'object'
      ? {
          index: {
            ...(typeof (o.index as Record<string, unknown>).enabled === 'boolean'
              ? { enabled: (o.index as Record<string, unknown>).enabled as boolean }
              : {}),
            ...(typeof (o.index as Record<string, unknown>).title === 'string'
              ? { title: (o.index as Record<string, unknown>).title as string }
              : {}),
            ...(typeof (o.index as Record<string, unknown>).description === 'string'
              ? { description: (o.index as Record<string, unknown>).description as string }
              : {}),
          },
        }
      : {}),
  }
  const validRepo = entry.source.kind === 'git' ? /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(entry.source.repo) : true
  const validPkg = entry.source.kind === 'npm' ? !!entry.source.package.trim() : true
  if (!validRepo || !validPkg) return undefined
  return entry
}

export class SkillsRegistry {
  private state: RegistryState
  private readonly cacheFile: string
  private url: string
  /** true = URL 来自显式配置（包括用户清空为空串），不要再回落到缓存里的旧 URL */
  private urlWasSet: boolean
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly log: (message: string, extra?: unknown) => void
  private readonly offline: boolean

  constructor(opts: SkillsRegistryOptions) {
    this.cacheFile = path.resolve(opts.cacheFile)
    this.url = (opts.url ?? DEFAULT_SKILL_REGISTRY_URL).trim()
    this.urlWasSet = opts.url !== undefined
    this.timeoutMs = opts.timeoutMs ?? 15_000
    this.fetchImpl = opts.fetchImpl ?? fetch
    this.log = opts.log ?? ((m, extra) => console.log('[skills-registry] ' + m, extra ?? ''))
    this.offline = opts.offline === true
    this.state = { url: this.url, fromCache: false, skills: { ...BUILTIN_SKILLS } }
  }

  /** 当前清单（含内置种子 + 远程缓存合并） */
  get(): RegistryState {
    return this.state
  }

  /** 按 key 查一条 */
  lookup(key: string): SkillRegistryEntry | undefined {
    return this.state.skills[key]
  }

  /** 设置远程清单地址；空串表示只用内置种子。 */
  setUrl(url: string): void {
    const next = url.trim()
    this.url = next
    this.urlWasSet = true
    const nextState: RegistryState = {
      ...this.state,
      url: next,
      fromCache: false,
      ...(next ? {} : { skills: { ...BUILTIN_SKILLS } }),
    }
    delete nextState.error
    if (!next) delete nextState.checkedAt
    this.state = nextState
  }

  /** 启动时读缓存（不联网；第一次也很快） */
  async loadCache(): Promise<void> {
    const raw = await fs.readFile(this.cacheFile, 'utf8').catch(() => '')
    if (!raw) return
    try {
      const parsed = JSON.parse(raw) as {
        url?: string
        checkedAt?: number
        skills?: Record<string, unknown>
      }
      const merged: Record<string, SkillRegistryEntry> = { ...BUILTIN_SKILLS }
      for (const [key, value] of Object.entries(parsed.skills ?? {})) {
        if (!isSafeSkillKey(key)) continue
        const entry = parseEntry(value)
        if (entry) merged[key] = entry
      }
      this.state = {
        url: this.urlWasSet ? this.url : parsed.url || '',
        ...(typeof parsed.checkedAt === 'number' ? { checkedAt: parsed.checkedAt } : {}),
        fromCache: true,
        skills: merged,
      }
    } catch {
      // 缓存坏了就当没有：下一次 refresh 会重写
    }
  }

  /**
   * 拉远程清单并写缓存。
   *
   * 失败时保留上一次的 skills（含缓存），只把 error 记上 —— 离线启动照常能用。
   */
  async refresh(): Promise<RegistryState> {
    if (this.offline) return this.state
    if (!this.url) {
      // 没有远程清单：内置种子就是全部
      this.state = { ...this.state, url: '', checkedAt: Date.now(), fromCache: false, skills: { ...BUILTIN_SKILLS } }
      return this.state
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const res = await this.fetchImpl(this.url, { signal: controller.signal, redirect: 'follow' })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const body = (await res.json()) as { skills?: Record<string, unknown> }
      const merged: Record<string, SkillRegistryEntry> = { ...BUILTIN_SKILLS }
      for (const [key, value] of Object.entries(body.skills ?? {})) {
        if (!isSafeSkillKey(key)) continue
        const entry = parseEntry(value)
        if (entry) merged[key] = entry
      }
      this.state = { url: this.url, checkedAt: Date.now(), fromCache: false, skills: merged }
      await this.writeCache()
      this.log('清单已刷新', { count: Object.keys(merged).length })
      return this.state
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.state = { ...this.state, url: this.url, checkedAt: Date.now(), fromCache: true, error: message }
      this.log('清单刷新失败（继续用缓存）', { error: message })
      return this.state
    } finally {
      clearTimeout(timer)
    }
  }

  private async writeCache(): Promise<void> {
    const file = this.cacheFile
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = file + '.tmp'
    const body = JSON.stringify(
      { schemaVersion: 1, url: this.state.url, checkedAt: this.state.checkedAt, skills: this.state.skills },
      null,
      2,
    )
    await fs.writeFile(tmp, body, 'utf8')
    await fs.rename(tmp, file).catch(async () => {
      await fs.rm(file, { force: true }).catch(() => undefined)
      await fs.rename(tmp, file)
    })
  }
}

/**
 * 从 description 文本里提取 `[skill:key]` 标记。
 *
 * 只认这一种写法（GitHub / npx 必须走结构化字段），避免从自然语言里猜。
 */
export function extractSkillMarks(text: string | undefined): string[] {
  if (!text) return []
  const out: string[] = []
  const re = /\[skill:([a-z0-9._-]{1,64})\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const key = m[1]!
    if (!out.includes(key)) out.push(key)
  }
  return out
}

/** 把有效标记从界面显示文本里去掉（保留原文其它内容） */
export function stripSkillMarks(text: string | undefined): string | undefined {
  if (!text) return text
  return text.replace(/\s*\[skill:[a-z0-9._-]{1,64}\]/g, '').trim()
}

