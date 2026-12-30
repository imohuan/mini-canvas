/**
 * skillsInstall —— 共享技能库的「安装器」（后台宿主侧）。
 *
 * 为什么放在 Agent 插件里：
 *   - 技能是**磁盘上的整包**（`.plume/skills/<key>/`），装一次给所有 Agent 共用；
 *   - 安装要用 npx / GitHub 下载 / tar 解包 —— 这是 Agent 自己的技能协议；
 *   - 宿主只提供数据目录和 KV，技能功能改版时只更新 plugin-agent。
 *
 * 安全边界（计划里的硬约束）：
 *   1. 只认声明式配方（key / repo / ref / subdir），**不执行任意 shell**；
 *   2. 所有落地路径先 resolve 再 relative 校验，符号链接与 `..` 绕不出去；
 *   3. 限制文件数、单文件大小、总大小与超时；
 *   4. 先写临时目录，校验通过再原子替换；失败保留旧版本。
 */
import { promises as fs } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

/** 技能 key 的白名单（与计划一致：a-z0-9 点下划线连字符，最长 64） */
const KEY_RE = /^[a-z0-9._-]{1,64}$/

export function isSafeSkillKey(key: string): boolean {
  // 以点开头的是内部目录（.meta / .backup / .incoming），不能当技能 key。
  return KEY_RE.test(key) && !key.startsWith('.') && !key.includes('..')
}

/** 三种布局：整仓库 / 子目录当根 / 把子目录下的每个子文件夹当根 */
export type SkillLayoutMode = 'whole-repo' | 'children' | 'subdir'

export interface SkillLayout {
  mode: SkillLayoutMode
  /** children / subdir 的仓库内相对目录（正斜杠） */
  root?: string
}

export interface SkillIndexSpec {
  enabled?: boolean
  title?: string
  description?: string
}

/** 作者清单里的一条技能声明（声明式，不含完整 URL 以外的可执行内容） */
export interface SkillRegistryEntry {
  title?: string
  description?: string
  license?: string
  homepage?: string
  source:
    | { kind: 'git'; repo: string; ref?: string; layout?: SkillLayout }
    | { kind: 'npm'; package: string; version?: string; layout?: SkillLayout }
  index?: SkillIndexSpec
}

export interface SkillRegistryFile {
  schemaVersion: number
  updatedAt?: string
  skills: Record<string, SkillRegistryEntry>
}

/** Provider 里可以写的技能引用 */
export type SkillRef =
  | { key: string; optional?: boolean }
  | { npx: string; key?: string; optional?: boolean }
  | {
      github: { repo: string; ref?: string; subdir?: string; layout?: SkillLayout; index?: SkillIndexSpec }
      key?: string
      optional?: boolean
    }

/** 安装/检查的状态 */
export type SkillInstallState = 'missing' | 'queued' | 'installing' | 'ready' | 'failed' | 'update-available'

export interface SkillStatusView {
  key: string
  title?: string
  description?: string
  state: SkillInstallState
  /** 真实目录（ready 时才有意义） */
  dir?: string
  /** 来源描述（git:owner/name@ref / npm:pkg） */
  source?: string
  /** 失败原因 */
  error?: string
  /** 安装时间（毫秒） */
  installedAt?: number
  /** 文件数 / 总字节（诊断用） */
  fileCount?: number
  bytes?: number
  /** 这次安装后是否已挂到当前 Agent（MCP 按需安装用） */
  linkedToAgent?: boolean
}

/** 元数据落点：`<skills>/.meta/<key>.json` */
export interface SkillMeta extends SkillStatusView {
  /** 配方指纹：用于判断「同一条声明」是否已装过 */
  recipe: string
}

export interface SkillsInstallerOptions {
  /** 共享技能库根（`<数据根>/skills`） */
  skillsDir: string
  /** 下载/执行用的工作目录（缺省系统临时目录） */
  tempRoot?: string
  /** 单次下载超时（毫秒） */
  timeoutMs?: number
  /** 文件数上限 */
  maxFiles?: number
  /** 单文件上限 */
  maxFileBytes?: number
  /** 总大小上限 */
  maxTotalBytes?: number
  /** 日志 */
  log?: (message: string, extra?: unknown) => void
  /** 测试注入：把 npx 换成假实现 */
  runNpx?: (args: string[], cwd: string) => Promise<void>
  /** 测试注入：把 fetch 换成假实现 */
  fetchImpl?: typeof fetch
}

const DEFAULTS = {
  timeoutMs: 60_000,
  maxFiles: 4000,
  maxFileBytes: 16 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
}

/** 组装时用：从清单/Provider 引用生成一条「安装计划」 */
export interface SkillInstallPlan {
  key: string
  entry: SkillRegistryEntry
}

export interface ParsedNpxSkillCommand {
  kind: 'git' | 'npm'
  /** git: owner/name；npm: 包名（可带版本） */
  source: string
}

/** 已装技能的元数据文件名 */
const metaFileOf = (skillsDir: string, key: string): string => path.join(skillsDir, '.meta', key + '.json')

/** 技能目录 */
export const skillDirOf = (skillsDir: string, key: string): string => path.join(skillsDir, key)

/**
 * 把 `owner/name` 与 ref 拼成 tarball 地址（GitHub 的 codeload）。
 * 只允许 owner/name 两段，杜绝把 URL 拼出别的域名。
 */
export function githubTarballUrl(repo: string, ref = 'main'): string {
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(repo.trim())
  if (!m) throw new Error('repo 必须是 owner/name 形式：' + repo)
  const owner = encodeURIComponent(m[1]!)
  const name = encodeURIComponent(m[2]!)
  const safeRef = ref.trim() || 'main'
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(safeRef) || safeRef.includes('..')) {
    throw new Error('ref 不合法：' + ref)
  }
  return 'https://codeload.github.com/' + owner + '/' + name + '/tar.gz/' + safeRef
}

/** 清理临时目录（失败不抛） */
async function rmQuiet(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
}

let gnuTarProbed = false
let gnuTarDetected = false

/**
 * 当前 PATH 上的 `tar` 是不是 GNU tar。
 *
 * Windows 上 GNU tar（Git Bash 自带）会把 `C:\...` 当成远程主机名，必须加 `--force-local`；
 * macOS / Windows 的 bsdtar 不认这个参数，所以只在 `tar --version` 明确含 "GNU tar" 时加。
 */
export function isGnuTar(): boolean {
  if (gnuTarProbed) return gnuTarDetected
  gnuTarProbed = true
  try {
    const res = spawnSync('tar', ['--version'], { encoding: 'utf8', windowsHide: true })
    gnuTarDetected = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.includes('GNU tar')
  } catch {
    gnuTarDetected = false
  }
  return gnuTarDetected
}

function tarArgs(flags: string[], rest: string[]): string[] {
  return [...(isGnuTar() ? ['--force-local'] : []), ...flags, ...rest]
}

/** GNU tar 在 Windows 上会把参数里的反斜杠当转义符：路径统一给正斜杠 */
function tarPath(p: string): string {
  return process.platform === 'win32' ? p.replace(/\\/g, '/') : p
}

/** 递归统计文件数与大小；同时做路径穿越与体积校验 */
async function inspectTree(
  root: string,
  limits: { maxFiles: number; maxFileBytes: number; maxTotalBytes: number },
): Promise<{ files: number; bytes: number }> {
  let files = 0
  let bytes = 0
  const base = path.resolve(root)
  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const e of entries) {
      const abs = path.join(dir, e.name)
      const rel = path.relative(base, abs)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('技能包含越界路径：' + abs)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) {
        await walk(abs)
        continue
      }
      if (!e.isFile()) continue
      const st = await fs.stat(abs)
      if (st.size > limits.maxFileBytes) throw new Error('技能包单文件过大：' + rel)
      files += 1
      bytes += st.size
      if (files > limits.maxFiles) throw new Error('技能包文件数超过上限：' + files)
      if (bytes > limits.maxTotalBytes) throw new Error('技能包总大小超过上限：' + bytes)
    }
  }
  await walk(base)
  return { files, bytes }
}

/**
 * 从 `tar -tvzf --numeric-owner` 一行里取类型和原始大小。
 *
 * GNU tar 是 `mode owner/group size YYYY-MM-DD HH:MM name`；
 * Windows / macOS 的 bsdtar 多是 `mode owner group size Mon DD HH:MM name`。
 * 时间列前一个若是 ISO 日期，大小在前两格；否则大小在前三格。
 */
function parseTarVerboseRow(row: string): { kind: string; size: number } | undefined {
  const tokens = row.trim().split(/\s+/)
  const mode = tokens[0] ?? ''
  if (mode.length < 9) return undefined
  const kind = mode[0]!
  const timeIndex = tokens.findIndex((t) => /^\d{1,2}:\d{2}(?::\d{2})?$/.test(t))
  let sizeIndex = process.platform === 'win32' || process.platform === 'darwin' ? 4 : 2
  if (timeIndex >= 2) {
    sizeIndex = /^\d{4}-\d{2}-\d{2}$/.test(tokens[timeIndex - 1] ?? '')
      ? timeIndex - 2
      : timeIndex - 3
  }
  const size = Number(tokens[sizeIndex])
  if (!Number.isSafeInteger(size) || size < 0) return undefined
  return { kind, size }
}

/** 递归复制（不跟随符号链接） */
async function copyTree(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true })
  const entries = await fs.readdir(src, { withFileTypes: true })
  for (const e of entries) {
    const from = path.join(src, e.name)
    const to = path.join(dest, e.name)
    if (e.isSymbolicLink()) continue
    if (e.isDirectory()) {
      await copyTree(from, to)
      continue
    }
    if (!e.isFile()) continue
    await fs.copyFile(from, to)
  }
}

/** 读 frontmatter 里的 name / description（极简解析，够用即可） */
export function parseSkillFrontmatter(text: string): { name?: string; description?: string } {
  if (!text.startsWith('---')) return {}
  const end = text.indexOf('\n---', 3)
  if (end < 0) return {}
  const head = text.slice(3, end)
  const out: { name?: string; description?: string } = {}
  for (const line of head.split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line.trim())
    if (!m) continue
    const key = m[1]!
    let value = m[2]!.trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (key === 'name') out.name = value
    if (key === 'description') out.description = value
  }
  return out
}

/** 收集目录下所有文件的相对路径与内容（用于导入 Agent 时整包写入） */
export async function readSkillPackage(dir: string): Promise<{ skillMd: string; files: Record<string, string> }> {
  const files: Record<string, string> = {}
  const base = path.resolve(dir)
  const walk = async (cur: string): Promise<void> => {
    const entries = await fs.readdir(cur, { withFileTypes: true })
    for (const e of entries) {
      const abs = path.join(cur, e.name)
      const rel = path.relative(base, abs).split(path.sep).join('/')
      if (!rel || rel.startsWith('..')) continue
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) {
        await walk(abs)
        continue
      }
      if (!e.isFile()) continue
      // 二进制也按 latin1 读回来，写入时原样落盘（installSkill 的 files 是 string）
      const buf = await fs.readFile(abs)
      files[rel] = buf.toString('binary')
    }
  }
  await walk(base)
  const skillMd = files['SKILL.md'] ?? ''
  return { skillMd, files }
}

export class SkillsInstaller {
  private readonly skillsDir: string
  private readonly tempRoot: string
  private readonly limits: { maxFiles: number; maxFileBytes: number; maxTotalBytes: number }
  private readonly timeoutMs: number
  private readonly log: (message: string, extra?: unknown) => void
  private readonly runNpx: (args: string[], cwd: string) => Promise<void>
  private readonly fetchImpl: typeof fetch
  /** 同一 key 的并发安装合并成一次 */
  private readonly inflight = new Map<string, { recipe: string; promise: Promise<SkillStatusView> }>()

  constructor(opts: SkillsInstallerOptions) {
    this.skillsDir = path.resolve(opts.skillsDir)
    this.tempRoot = path.resolve(opts.tempRoot ?? os.tmpdir())
    this.timeoutMs = opts.timeoutMs ?? DEFAULTS.timeoutMs
    this.limits = {
      maxFiles: opts.maxFiles ?? DEFAULTS.maxFiles,
      maxFileBytes: opts.maxFileBytes ?? DEFAULTS.maxFileBytes,
      maxTotalBytes: opts.maxTotalBytes ?? DEFAULTS.maxTotalBytes,
    }
    this.log = opts.log ?? ((m, extra) => console.log('[skills] ' + m, extra ?? ''))
    this.runNpx = opts.runNpx ?? ((args, cwd) => this.spawnNpx(args, cwd))
    this.fetchImpl = opts.fetchImpl ?? fetch
  }

  /** 当前共享库根 */
  get root(): string {
    return this.skillsDir
  }

  /** 读一条已装技能的元数据（不存在返回 undefined） */
  async metaOf(key: string): Promise<SkillMeta | undefined> {
    if (!isSafeSkillKey(key)) return undefined
    const raw = await fs.readFile(metaFileOf(this.skillsDir, key), 'utf8').catch(() => '')
    if (!raw) return undefined
    try {
      return JSON.parse(raw) as SkillMeta
    } catch {
      return undefined
    }
  }

  /**
   * 记一条「还没进入安装流程就失败」的状态。
   *
   * 典型场景：启动任务写了 `{ key: 'xxx' }`，但作者清单里没有这个 key。
   * 这时安装器拿不到 entry，写不了 `.meta`；设置页就只剩一条没有原因的任务。
   * 这里补一份最小失败记录，让状态列表和任务行都能显示原因。
   */
  async recordFailure(key: string, error: string): Promise<void> {
    if (!isSafeSkillKey(key)) return
    const existing = await this.metaOf(key)
    const failed: SkillMeta = {
      ...(existing ?? { key }),
      key,
      state: 'failed',
      recipe: existing?.recipe ?? 'ref:unknown',
      ...(existing?.source ? { source: existing.source } : {}),
      error,
    }
    await this.writeMeta(key, failed).catch(() => undefined)
  }

  /** 列全部技能状态（已装目录 + 失败记录；不会把缺 SKILL.md 的目录算成 ready） */
  async list(): Promise<SkillStatusView[]> {
    const byKey = new Map<string, SkillStatusView>()
    let metaFiles: string[]
    try {
      metaFiles = await fs.readdir(path.join(this.skillsDir, '.meta'))
    } catch {
      metaFiles = []
    }
    for (const file of metaFiles) {
      if (!file.endsWith('.json')) continue
      const key = file.slice(0, -5)
      if (!isSafeSkillKey(key)) continue
      const meta = await this.metaOf(key)
      if (!meta) continue
      const dir = path.join(this.skillsDir, key)
      const hasSkill = await this.hasRootSkill(dir)
      if (hasSkill) {
        byKey.set(key, { ...meta, state: 'ready', dir })
      } else {
        byKey.set(key, {
          ...meta,
          state: 'failed',
          error: meta.error || '技能目录不完整：缺少根 SKILL.md',
        })
      }
    }
    let entries: Array<import('node:fs').Dirent>
    try {
      entries = await fs.readdir(this.skillsDir, { withFileTypes: true })
    } catch {
      return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key))
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      if (!isSafeSkillKey(e.name)) continue
      const dir = path.join(this.skillsDir, e.name)
      const hasSkill = await this.hasRootSkill(dir)
      if (!hasSkill) continue
      const meta = await this.metaOf(e.name)
      if (meta) {
        byKey.set(e.name, { ...meta, state: 'ready', dir })
        continue
      }
      // 手动放进来的：不写 meta，读一次 SKILL.md 的 frontmatter 就够显示
      const text = await fs.readFile(path.join(dir, 'SKILL.md'), 'utf8').catch(() => '')
      const fm = parseSkillFrontmatter(text)
      byKey.set(e.name, {
        key: e.name,
        ...(fm.name ? { title: fm.name } : {}),
        ...(fm.description ? { description: fm.description } : {}),
        state: 'ready',
        dir,
        source: 'manual',
      })
    }
    return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key))
  }

  /** 读一个技能包里的 SKILL.md（给 Agent 导入 / 预览用） */
  async readSkill(key: string): Promise<string | undefined> {
    if (!isSafeSkillKey(key)) return undefined
    return fs.readFile(path.join(this.skillsDir, key, 'SKILL.md'), 'utf8').catch(() => undefined)
  }

  /**
   * 按计划安装（幂等）：已经装过同一份配方就跳过。
   * 返回最终状态；失败会带 error，但不抛（调用方按状态决定要不要提示）。
   */
  async ensure(plan: SkillInstallPlan, opts?: { force?: boolean }): Promise<SkillStatusView> {
    const { key } = plan
    if (!isSafeSkillKey(key)) return { key, state: 'failed', error: '技能 key 不合法：' + key }
    const recipe = recipeOf(plan.entry)
    const existing = await this.metaOf(key)
    if (!opts?.force && existing && existing.recipe === recipe && existing.state === 'ready') {
      const ok = await fs
        .stat(path.join(this.skillsDir, key, 'SKILL.md'))
        .then((s) => s.isFile())
        .catch(() => false)
      if (ok) return { ...existing, state: 'ready', dir: path.join(this.skillsDir, key) }
    }
    const running = this.inflight.get(key)
    if (running) {
      if (running.recipe === recipe) return running.promise
      return { key, state: 'failed', error: '同一技能正在安装另一份来源，请稍后重试' }
    }
    const task = this.install(plan, recipe).finally(() => this.inflight.delete(key))
    this.inflight.set(key, { recipe, promise: task })
    return task
  }

  private async install(plan: SkillInstallPlan, recipe: string): Promise<SkillStatusView> {
    const { key, entry } = plan
    const started = Date.now()
    const temp = await fs.mkdtemp(path.join(this.tempRoot, 'plume-skill-'))
    const staging = path.join(this.skillsDir, '.' + key + '.incoming')
    try {
      await fs.mkdir(path.join(this.skillsDir, '.meta'), { recursive: true })
      await this.writeMeta(key, {
        key,
        ...(entry.title ? { title: entry.title } : {}),
        ...(entry.description ? { description: entry.description } : {}),
        state: 'installing',
        recipe,
        source: sourceOf(entry),
      })
      const fetched = await this.fetch(entry, temp)
      const staged = await this.stage(entry, fetched, staging)
      const stats = await inspectTree(staged, this.limits)
      if (!(await this.hasRootSkill(staged))) {
        throw new Error('技能包缺少根 SKILL.md（子技能索引也没有生成）')
      }
      // 原子替换：先把旧目录挪走，再 rename；失败时把旧的放回来
      const finalDir = path.join(this.skillsDir, key)
      const backup = path.join(this.skillsDir, '.' + key + '.backup')
      await rmQuiet(backup)
      const hadOld = await fs
        .stat(finalDir)
        .then((s) => s.isDirectory())
        .catch(() => false)
      if (hadOld) await fs.rename(finalDir, backup)
      try {
        await fs.rename(staged, finalDir)
      } catch (err) {
        if (hadOld) await fs.rename(backup, finalDir).catch(() => undefined)
        throw err
      }
      await rmQuiet(backup)
      const meta: SkillMeta = {
        key,
        ...(entry.title ? { title: entry.title } : {}),
        ...(entry.description ? { description: entry.description } : {}),
        state: 'ready',
        dir: finalDir,
        source: sourceOf(entry),
        recipe,
        installedAt: Date.now(),
        fileCount: stats.files,
        bytes: stats.bytes,
      }
      await this.writeMeta(key, meta)
      this.log('技能已安装：' + key, { files: stats.files, ms: Date.now() - started })
      return meta
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.log('技能安装失败：' + key + ' — ' + message)
      const failed: SkillMeta = {
        key,
        ...(entry.title ? { title: entry.title } : {}),
        ...(entry.description ? { description: entry.description } : {}),
        state: 'failed',
        recipe,
        source: sourceOf(entry),
        error: message,
      }
      await this.writeMeta(key, failed).catch(() => undefined)
      return failed
    } finally {
      await rmQuiet(temp)
      await rmQuiet(staging)
    }
  }

  private async writeMeta(key: string, meta: SkillMeta): Promise<void> {
    const file = metaFileOf(this.skillsDir, key)
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = file + '.tmp'
    await fs.writeFile(tmp, JSON.stringify(meta, null, 2), 'utf8')
    await fs.rename(tmp, file).catch(async () => {
      await fs.rm(file, { force: true }).catch(() => undefined)
      await fs.rename(tmp, file)
    })
  }

  private async hasRootSkill(dir: string): Promise<boolean> {
    return fs
      .stat(path.join(dir, 'SKILL.md'))
      .then((s) => s.isFile())
      .catch(() => false)
  }

  /** 抓取到临时目录，返回「解压后的仓库根」 */
  private async fetch(entry: SkillRegistryEntry, temp: string): Promise<string> {
    if (entry.source.kind === 'git') {
      const { repo, ref } = entry.source
      const url = githubTarballUrl(repo, ref)
      const tgz = path.join(temp, 'repo.tgz')
      await this.download(url, tgz)
      const out = path.join(temp, 'repo')
      await fs.mkdir(out, { recursive: true })
      await this.extract(tgz, out)
      return out
    }
    // npm 形式：用 npx skills 装到临时目录，再把 .agents/skills 里的包搬出来
    return this.fetchViaNpx(entry.source.package, entry.source.version, temp)
  }

  /**
   * 用 `npx skills add <pkg> --copy` 装到临时目录，再把 `.agents/skills/<name>` 搬出来。
   *
   * 为什么固定 `skills@1.10.0`：计划里定的是这个版本；新版行为可能变，
   * 锁住版本，失败时能确定是网络/仓库问题而不是 CLI 升级。
   * 只接受单个包名（可带 @version），不把原字符串交给 shell。
   */
  private async fetchViaNpx(pkg: string, version: string | undefined, temp: string): Promise<string> {
    const spec = version ? pkg + '@' + version : pkg
    if (!/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+(@[a-z0-9._-]+)?$/i.test(spec)) {
      throw new Error('npm 技能包名不合法：' + spec)
    }
    const out = path.join(temp, 'npx')
    await fs.mkdir(out, { recursive: true })
    await this.runNpx(['-y', 'skills@1.10.0', 'add', spec, '--copy', '--yes'], out)
    const candidates = [path.join(out, '.agents', 'skills'), path.join(out, 'skills')]
    for (const dir of candidates) {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
      const first = entries.find((e) => e.isDirectory() && !e.name.startsWith('.'))
      if (first) return path.join(dir, first.name)
    }
    throw new Error('npx skills 没有产出技能目录：' + spec)
  }

  /** 下载（带超时与大小上限） */
  private async download(url: string, dest: string): Promise<void> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    let file: Awaited<ReturnType<typeof fs.open>> | undefined
    try {
      const res = await this.fetchImpl(url, { signal: controller.signal, redirect: 'follow' })
      if (!res.ok) throw new Error('下载失败：HTTP ' + res.status + '（' + url + '）')
      const declared = Number(res.headers.get('content-length') ?? '')
      if (Number.isFinite(declared) && declared > this.limits.maxTotalBytes) {
        throw new Error('下载内容超过大小上限')
      }
      const reader = res.body?.getReader()
      if (!reader) throw new Error('下载响应没有内容')
      file = await fs.open(dest, 'w')
      let total = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > this.limits.maxTotalBytes) {
          await reader.cancel().catch(() => undefined)
          throw new Error('下载内容超过大小上限')
        }
        await file.write(value)
      }
    } finally {
      clearTimeout(timer)
      await file?.close().catch(() => undefined)
    }
  }

  /** 解包 tar.gz（系统 tar；先校验路径、文件类型和合计大小，再做有超时的解包） */
  private async extract(tgz: string, dest: string): Promise<void> {
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const run = promisify(execFile)
    const opts = { maxBuffer: 32 * 1024 * 1024, timeout: this.timeoutMs }
    const [listing, verbose] = await Promise.all([
      run('tar', tarArgs(['-tzf'], [tarPath(tgz)]), opts),
      run('tar', tarArgs(['-tvzf'], [tarPath(tgz), '--numeric-owner']), opts),
    ])
    const entries = listing.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    if (entries.length > this.limits.maxFiles) throw new Error('压缩包文件数超过上限')
    for (const name of entries) {
      const normalized = name.replace(/\\/g, '/')
      if (
        path.isAbsolute(name) ||
        /^[A-Za-z]:/.test(name) ||
        normalized.startsWith('/') ||
        normalized.split('/').includes('..')
      ) {
        throw new Error('压缩包含越界路径：' + name)
      }
    }
    const rows = verbose.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    let total = 0
    for (const row of rows) {
      const parsed = parseTarVerboseRow(row)
      if (!parsed) throw new Error('看不懂压缩包条目，已拒绝解包：' + row)
      if (parsed.kind === 'l' || parsed.kind === 'h') throw new Error('压缩包包含链接，已拒绝解包')
      if (parsed.kind !== '-' && parsed.kind !== 'd' && parsed.kind !== 'x' && parsed.kind !== 'g') {
        throw new Error('压缩包包含特殊文件，已拒绝解包：' + row)
      }
      if (parsed.size > this.limits.maxFileBytes) throw new Error('压缩包里有文件超过单文件大小上限')
      total += parsed.size
      if (total > this.limits.maxTotalBytes) throw new Error('解包内容超过总大小上限')
    }
    await run('tar', tarArgs(['-xzf'], [tarPath(tgz), '-C', tarPath(dest), '--strip-components=1']), opts)
  }

  /** 按布局把仓库内容整理成技能包根目录（staging） */
  private async stage(entry: SkillRegistryEntry, repoRoot: string, staging: string): Promise<string> {
    await rmQuiet(staging)
    const layout = entry.source.layout ?? { mode: 'whole-repo' as SkillLayoutMode }
    const mode = layout.mode
    if (mode === 'whole-repo') {
      await copyTree(repoRoot, staging)
      await this.ensureIndex(entry, staging)
      return staging
    }
    const rootRel = (layout.root ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const src = rootRel ? path.resolve(repoRoot, rootRel) : repoRoot
    const rel = path.relative(path.resolve(repoRoot), src)
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('layout.root 越界：' + rootRel)
    const st = await fs.stat(src).catch(() => null)
    if (!st?.isDirectory()) throw new Error('仓库里没有目录：' + rootRel)
    if (mode === 'subdir') {
      await copyTree(src, staging)
      await this.ensureIndex(entry, staging)
      return staging
    }
    // children：把 root 下每个子文件夹搬到 staging 根
    await fs.mkdir(staging, { recursive: true })
    const children = await fs.readdir(src, { withFileTypes: true })
    for (const c of children) {
      if (!c.isDirectory() || c.name.startsWith('.')) continue
      await copyTree(path.join(src, c.name), path.join(staging, c.name))
    }
    await this.ensureIndex(entry, staging)
    return staging
  }

  /**
   * 根目录没有 SKILL.md 时生成一份索引；已有则原样保留（计划要求不覆盖）。
   */
  private async ensureIndex(entry: SkillRegistryEntry, root: string): Promise<void> {
    const skillMd = path.join(root, 'SKILL.md')
    const has = await fs
      .stat(skillMd)
      .then((s) => s.isFile())
      .catch(() => false)
    if (has) return
    if (entry.index?.enabled === false) return
    const title = entry.index?.title?.trim() || entry.title?.trim() || '技能包索引'
    const desc = entry.index?.description?.trim() || entry.description?.trim() || '先读本索引，再按需打开子目录里的 SKILL.md。'
    const rows: string[] = []
    const walk = async (dir: string, prefix: string): Promise<void> => {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!e.isDirectory() || e.name.startsWith('.')) continue
        const rel = prefix ? prefix + '/' + e.name : e.name
        const md = path.join(dir, e.name, 'SKILL.md')
        const text = await fs.readFile(md, 'utf8').catch(() => '')
        if (text) {
          const fm = parseSkillFrontmatter(text)
          const name = (fm.name ?? e.name).trim()
          const d = (fm.description ?? '').trim()
          rows.push('- [' + name + '](' + rel + '/SKILL.md)' + (d ? '：' + d : ''))
        }
        await walk(path.join(dir, e.name), rel)
      }
    }
    await walk(root, '')
    if (!rows.length) return
    const body = ['---', 'name: ' + JSON.stringify(entryTitleSlug(entry, title)), 'description: ' + JSON.stringify(desc), '---', '', '# ' + title, '', desc, '', '## 子技能', '', ...rows, ''].join('\n')
    await fs.writeFile(skillMd, body, 'utf8')
  }

  /** 默认 npx 实现：执行 `npx -y skills@1.10.0 ...`（不经 shell） */
  private async spawnNpx(args: string[], cwd: string): Promise<void> {
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const run = promisify(execFile)
    const isWin = process.platform === 'win32'
    const cmd = isWin ? 'npx.cmd' : 'npx'
    await run(cmd, args, { cwd, timeout: this.timeoutMs, maxBuffer: 16 * 1024 * 1024 })
  }
}

/** 配方指纹（判断同一份声明是否已经装过） */
export function recipeOf(entry: SkillRegistryEntry): string {
  const s = entry.source
  if (s.kind === 'git') {
    const l = s.layout ?? { mode: 'whole-repo' as SkillLayoutMode }
    return 'git:' + s.repo + '@' + (s.ref ?? 'main') + '#' + l.mode + ':' + (l.root ?? '')
  }
  const l = s.layout ?? { mode: 'whole-repo' as SkillLayoutMode }
  return 'npm:' + s.package + '@' + (s.version ?? 'latest') + '#' + l.mode + ':' + (l.root ?? '')
}

/** 来源描述（给人看） */
export function sourceOf(entry: SkillRegistryEntry): string {
  const s = entry.source
  return s.kind === 'git' ? 'git:' + s.repo + '@' + (s.ref ?? 'main') : 'npm:' + s.package
}

/** 从标题生成一个合法的 frontmatter name（只用于索引文件） */
function entryTitleSlug(entry: SkillRegistryEntry, title: string): string {
  const base = entry.title?.trim() || title
  return base.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 64) || 'skill-index'
}

/**
 * 解析 `npx -y skills add <source>`。
 *
 * 只接受一条固定的 `npx skills add` 命令，不把原字符串交给 shell。
 * 允许 `--copy` / `--yes` / `--full-depth` 这几个安装选项，它们由我们的安装器统一处理；
 * 其它选项、重定向、管道、分号、命令替换一律拒绝。
 */
export function parseNpxSkillCommand(input: string): ParsedNpxSkillCommand {
  const raw = input.trim()
  if (!raw || raw.length > 2048) throw new Error('npx 技能命令为空或过长')
  if (/[;&|<>`$()'"\\\r\n]/.test(raw)) throw new Error('npx 技能命令不能包含 shell 字符')
  const tokens = raw.split(/\s+/)
  if (tokens[0] !== 'npx' && tokens[0] !== 'npx.cmd') throw new Error('只支持 npx 技能命令')
  let i = 1
  if (tokens[i] === '-y' || tokens[i] === '--yes') i += 1
  if (tokens[i] !== 'skills' && tokens[i] !== 'skills@1.10.0') {
    throw new Error('只支持 skills@1.10.0 的 add 命令')
  }
  i += 1
  if (tokens[i] !== 'add') throw new Error('只支持 npx skills add')
  i += 1
  const source = tokens[i]
  if (!source || source.startsWith('-')) throw new Error('npx skills add 缺少来源')
  i += 1
  const allowedFlags = new Set(['--copy', '--yes', '-y', '--full-depth'])
  for (; i < tokens.length; i += 1) {
    if (!allowedFlags.has(tokens[i]!)) throw new Error('不支持的 npx skills 选项：' + tokens[i])
  }
  return parseNpxSource(source)
}

/** 把 npx 来源归一成 git owner/name 或 npm 包名。 */
function parseNpxSource(source: string): ParsedNpxSkillCommand {
  let value = source.trim()
  if (value.startsWith('npm:')) value = value.slice(4)
  const npm = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+(@[a-z0-9._-]+)?$/i
  if (npm.test(value) && !value.includes('/') ) {
    return { kind: 'npm', source: value }
  }
  if (npm.test(value) && value.startsWith('@')) {
    return { kind: 'npm', source: value }
  }
  const github = parseGithubSource(value)
  if (github) return { kind: 'git', source: github }
  throw new Error('npx 技能来源必须是 owner/name 或 npm 包名')
}

function parseGithubSource(value: string): string | undefined {
  let path = value
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
      if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') return undefined
      if (url.username || url.password || url.search || url.hash) return undefined
      path = url.pathname.replace(/^\/+|\/+$/g, '')
    } catch {
      return undefined
    }
  }
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(path)
  return m ? m[1] + '/' + m[2] : undefined
}

/** 把 Provider 里的一条 SkillRef 翻成安装计划（key 引用需要清单查表） */
export function planFromRef(
  ref: SkillRef,
  lookup: (key: string) => SkillRegistryEntry | undefined,
  fallbackKey?: string,
): SkillInstallPlan {
  if ('key' in ref && ref.key) {
    const entry = lookup(ref.key)
    if (!entry) throw new Error('技能清单里没有这个 key：' + ref.key)
    return { key: ref.key, entry }
  }
  if ('github' in ref && ref.github) {
    const g = ref.github
    const key = (ref.key ?? fallbackKey ?? g.repo.split('/').pop() ?? '').toLowerCase()
    if (!isSafeSkillKey(key)) throw new Error('无法从引用推导出合法技能 key：' + key)
    const layout = g.layout ?? inferLayout(g.subdir)
    return {
      key,
      entry: {
        title: key,
        source: { kind: 'git', repo: g.repo, ...(g.ref ? { ref: g.ref } : {}), layout },
        ...(g.index ? { index: g.index } : {}),
      },
    }
  }
  if ('npx' in ref && ref.npx) {
    const parsed = parseNpxSkillCommand(ref.npx)
    const sourceKey = parsed.kind === 'git' ? parsed.source.split('/').pop() : parsed.source.replace(/^@[^/]+\//, '').replace(/@.*$/, '')
    const key = (ref.key ?? fallbackKey ?? sourceKey ?? '').toLowerCase()
    if (!isSafeSkillKey(key)) throw new Error('npx 引用必须给一个合法的 key')
    return {
      key,
      entry:
        parsed.kind === 'git'
          ? {
              title: key,
              source: { kind: 'git', repo: parsed.source, layout: { mode: 'whole-repo' } },
            }
          : { title: key, source: { kind: 'npm', package: parsed.source } },
    }
  }
  throw new Error('无法识别的技能引用')
}

/** 没写 layout 时按子目录推断：给了 subdir 就当 subdir，否则整仓库 */
function inferLayout(subdir?: string): SkillLayout {
  const root = (subdir ?? '').trim()
  return root ? { mode: 'subdir', root } : { mode: 'whole-repo' }
}

