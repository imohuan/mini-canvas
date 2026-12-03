/**
 * 从目录装载 provider —— 「后台的投递箱」。
 *
 * 与前端「丢插件进目录」是**对称**的：cloud-server 本来就在扫 packages/plugins 给前端用，
 * 现在再扫一个目录给后端用。区别只是那边加载到浏览器、这边加载到进程里。
 *
 * 加载方式：**读出文件文本 → 用 `data:` URL 导入**（与前端加载插件的 `loadPluginFromText`
 * 同一手法）。为什么不用 `import(路径)`：路径式动态导入在打包/测试运行器里会被改写，
 * 而 `data:` URL 形态在 Node 与浏览器两边都稳。
 *
 * 代价与前端一致：**provider 必须是自包含的单文件**（相对 import 在 data: URL 里没有基准目录）。
 * 这本来就是"丢一个 js 进目录"的承诺，不算限制。
 *
 * ## 安全（必须说清，这是明确的攻击面）
 * 扫目录 `import()` 等于**把任意 JS 当服务端代码执行**。所以：
 * - 只扫显式给的那个目录（默认 `<数据根>/providers`），**不跟随软链**（用 `withFileTypes` 判 isFile）；
 * - 不递归子目录（一层，看得清）；
 * - 单个文件加载失败**不影响其它**（坏文件只记一条日志，服务照常起）。
 * “谁能往这个目录写文件”就是信任边界 —— 与「谁能改服务器代码」等价。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isValidProvider, type Provider } from './types.js'
import { injectTextFor, accountsForPlatform, platformOfKey, type ProviderConfigFile } from './configStore.js'
import { listPluginIds, resolvePluginDir, type PluginRoots } from '../plugins/pluginRoots.js'

/** 默认的 provider 目录名（挂在数据根下，与 kv / canvases 并列） */
export const DEFAULT_PROVIDERS_DIR = 'providers'

export interface LoadResult {
  providers: Provider[]
  /** 逐个文件的加载情况（诊断用：哪个文件坏了、为什么） */
  failures: Array<{ file: string; error: string }>
  /** 成功装载的文件名（按装载顺序）—— 管理接口据此把 id 映射回文件 */
  files: string[]
}

/** provider 的来源（用户 2026-12-03：从好几个目录一起扫，得说清「它是谁带来的」） */
export type ProviderOrigin = 'user' | 'plugin' | 'builtin'

/** 一个被扫到的 provider 文件（不管最后有没有装载成功） */
export interface ProviderSourceInfo {
  /** 平台 id（装载前按源码静态读，读不出就用文件名） */
  id: string
  /** 文件名（basename） */
  file: string
  /** 绝对路径 */
  absPath: string
  origin: ProviderOrigin
  /** 插件自带的：属于哪个插件 */
  owner?: { kind: 'plugin'; id: string; title?: string }
  /** 用户数据目录里的才能删；插件与随包自带只允许停用 */
  deletable: boolean
  /** 被停用（配置里记着）—— 不装载，但管理页要列出来 */
  disabled?: boolean
}

export interface ProviderSourcesResult extends LoadResult {
  /** 每个成功装载的平台来自哪里（按 id） */
  sources: ProviderSourceInfo[]
  /** 扫到但被停用的（管理页要显示） */
  disabledSources: ProviderSourceInfo[]
  /** 同 id 冲突被跳过的 */
  conflicts: Array<{ id: string; file: string; origin: ProviderOrigin; kept: ProviderOrigin }>
}

/**
 * 扫一个目录，把里面每个 `.js` 当成 provider 加载。
 *
 * @param dir provider 目录；不存在 → 返回空（不是错误：可以一个外挂都没有）
 */
export async function loadProvidersFromDir(
  dir: string,
  opts?: { config?: ProviderConfigFile },
): Promise<LoadResult> {
  const providers: Provider[] = []
  const failures: LoadResult['failures'] = []
  const files: string[] = []
  // 没传 config（旧调用 / 单测）= 全部装载、不注入 —— 行为与从前一致。
  const cfg: ProviderConfigFile = opts?.config ?? EMPTY_CONFIG
  const disabled = new Set(cfg.disabledFiles)

  let entries: Array<import('node:fs').Dirent>
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (isNotFound(err)) return { providers, failures, files }
    throw err
  }

  for (const entry of entries) {
    // 只认普通文件（isFile 为 false 的软链/目录一律跳过 —— 别让软链把扫描带出这个目录）
    if (!entry.isFile()) continue
    if (!entry.name.endsWith('.js')) continue
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue
    if (disabled.has(entry.name)) continue
    const file = path.join(dir, entry.name)
    try {
      const text = await fs.readFile(file, 'utf8')
      // 已存配置注入源码最前面（import 都在后面也没关系：provider 读值发生在函数调用时，
      // 模块求值期先把 const 赋好即可）。没配过也注入空结构，provider 里 ?. / ?? 兜底统一。
      const injected = injectTextFor({ accounts: accountsForFile(cfg, entry.name.replace(/\.js$/, ''), entry.name) }) + text
      const mod = (await import(
        /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(injected)
      )) as Record<string, unknown>
      // 支持两种写法：具名导出，或 default 整体导出
      const candidate = mod.default ?? mod
      if (!isValidProvider(candidate)) {
        failures.push({ file: entry.name, error: '不是合法 provider（需导出 id / actions / submit）' })
        continue
      }
      providers.push(candidate)
      files.push(entry.name)
    } catch (err) {
      // 坏文件不该把整个服务带崩 —— 记下来、继续扫下一个
      failures.push({ file: entry.name, error: err instanceof Error ? err.message : String(err) })
    }
  }

  return { providers, failures, files }
}

const EMPTY_CONFIG: ProviderConfigFile = {
  version: 2, disabledFiles: [], deletedFiles: [], files: {}, config: {}, platforms: {}, defaults: {},
}

/**
 * 从源码里静态读平台 id（装载前就要知道它，才能应用「按 id 停用」与「同 id 冲突取谁」）。
 *
 * 读不出来返回 undefined，调用方回落成文件名 —— 那本来就是历史约定（token01.js → token01）。
 *
 * ## 为什么要多一层过滤（2026-12-03 的真事故）
 *
 * provider 里 id: 不止一处：动作有 id: 'seed-audio-volc:generate'、
 * 提示词模板有 id: 'seed-audio-volc:tpl-ref'。早先只取「第一个 id:」——
 * 正好落在 actions 里，于是静态读到 seed-audio-volc:generate，
 * 装载器拿这个假 id 去注入账号配置：用户填的 Key 注进了不存在的平台，
 * provider 运行期读到的账号是空的，界面一直报「还没填 Key」，设置页却明明有值。
 *
 * 过滤规则（按可信度从高到低）：
 *   1. export default { id: 'x' } —— 平台对象本体；
 *   2. export const id = 'x' —— 具名导出；
 *   3. 顶层对象里的 id: 'x'，跳过 * 与「带冒号的动作 id」。
 */
export function readProviderIdFromText(text: string): string | undefined {
  const clean = stripComments(text)
  const def = /export\s+default\s*\{[\s\S]{0,4000}?\bid\s*:\s*['"`]([^'"`]+)['"`]/.exec(clean)
  if (def) return def[1]!.trim() || undefined
  const named = /export\s+(?:const|let|var)\s+id\s*=\s*['"`]([^'"`]+)['"`]/.exec(clean)
  if (named) return named[1]!.trim() || undefined
  const re = /(?:^|[\s,{;])(?:const\s+)?id\s*:\s*['"`]([^'"`]+)['"`]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(clean))) {
    const v = m[1]!.trim()
    if (!v || v === '*') continue
    // 动作 / 模板的 id 几乎都是「平台:子项」；平台 id 带冒号不常见
    if (v.includes(':')) continue
    return v
  }
  return undefined
}

/** 抹掉注释；字符串内容原样保留（id 本身常在字符串里，不能一起删） */
function stripComments(src: string): string {
  let out = ''
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]
    const next = src[i + 1]
    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out += ch
      i++
      while (i < n) {
        if (src[i] === '\\') {
          out += src[i] + (src[i + 1] ?? '')
          i += 2
          continue
        }
        out += src[i]
        if (src[i] === quote) {
          i++
          break
        }
        i++
      }
      continue
    }
    out += ch
    i++
  }
  return out
}

/** 插件 package.json 里声明的 provider 文件（相对插件根）；没声明返回 undefined = 按目录扫 */
export async function declaredPluginProviders(pluginDir: string): Promise<string[] | undefined> {
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(pluginDir, 'package.json'), 'utf8')) as {
      plume?: { providers?: unknown }
    }
    const raw = pkg.plume?.providers
    if (!Array.isArray(raw)) return undefined
    return raw
      .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
      .map((x) => x.trim().replace(/\\/g, '/'))
      .filter((rel) => !path.isAbsolute(rel) && !rel.split('/').includes('..'))
  } catch {
    return undefined
  }
}

/** 一个来源目录里的候选 provider 文件（只第一层、只 .js、跳过 _ 与 . 开头、不跟随软链） */
async function listProviderFiles(dir: string): Promise<Array<{ file: string; absPath: string }>> {
  let entries: Array<import('node:fs').Dirent>
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (isNotFound(err)) return []
    throw err
  }
  const out: Array<{ file: string; absPath: string }> = []
  for (const e of entries) {
    if (!e.isFile()) continue
    if (!e.name.endsWith('.js')) continue
    if (e.name.startsWith('_') || e.name.startsWith('.')) continue
    out.push({ file: e.name, absPath: path.join(dir, e.name) })
  }
  return out
}

/**
 * 多来源装载（用户 2026-12-03）：数据目录 + 每个插件的自带平台 + 随包内置平台。
 *
 * 优先级：**用户数据目录 > 插件自带 > 随包内置**。同一个平台 id 只装第一个，
 * 其余记进 conflicts（管理页与日志都据此说明「谁被忽略了」），而不是悄悄覆盖。
 *
 * 停用按平台 id 记（`disabledPlatforms`）；老配置里只有文件名（`disabledFiles`），
 * 这里按文件名映射回 id，保证老用户升级后开关状态不丢。
 */
export async function loadProvidersFromSources(opts: {
  userDir: string
  pluginRoots?: PluginRoots
  builtinDir?: string
  config?: ProviderConfigFile
}): Promise<ProviderSourcesResult> {
  const cfg: ProviderConfigFile = opts.config ?? EMPTY_CONFIG
  const providerDisabled = new Set(cfg.disabledPlatforms ?? [])
  const legacyDisabledFiles = new Set(cfg.disabledFiles ?? [])
  const deletedFiles = new Set(cfg.deletedFiles ?? [])

  /** 按优先级排好的候选（用户 > 插件 > 内置） */
  type Candidate = { file: string; absPath: string; origin: ProviderOrigin; owner?: ProviderSourceInfo['owner'] }
  const candidates: Candidate[] = []

  for (const f of await listProviderFiles(opts.userDir)) {
    if (deletedFiles.has(f.file)) continue
    candidates.push({ ...f, origin: 'user' })
  }

  if (opts.pluginRoots) {
    for (const pluginId of await listPluginIds(opts.pluginRoots)) {
      const dir = await resolvePluginDir(opts.pluginRoots, pluginId)
      if (!dir) continue
      const declared = await declaredPluginProviders(dir)
      const files = declared
        ? await Promise.all(
            declared.map(async (rel) => {
              const absPath = path.join(dir, rel)
              try {
                return (await fs.stat(absPath)).isFile() ? { file: path.basename(absPath), absPath } : undefined
              } catch {
                return undefined
              }
            }),
          )
        : await listProviderFiles(path.join(dir, 'providers'))
      let title: string | undefined
      try {
        const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8')) as {
          plume?: { title?: unknown }
        }
        if (typeof pkg.plume?.title === 'string') title = pkg.plume.title
      } catch {
        /* 没 package.json 就用 id */
      }
      for (const f of files) {
        if (!f) continue
        candidates.push({
          ...f,
          origin: 'plugin',
          owner: { kind: 'plugin', id: pluginId, ...(title ? { title } : {}) },
        })
      }
    }
  }

  if (opts.builtinDir) {
    for (const f of await listProviderFiles(opts.builtinDir)) {
      candidates.push({ ...f, origin: 'builtin' })
    }
  }

  const providers: Provider[] = []
  const failures: ProviderSourcesResult['failures'] = []
  const files: string[] = []
  const sources: ProviderSourceInfo[] = []
  const disabledSources: ProviderSourceInfo[] = []
  const conflicts: ProviderSourcesResult['conflicts'] = []
  /** id → 已选中的来源（用来判冲突） */
  const chosen = new Map<string, ProviderOrigin>()
  /** 已登记过的停用 id（同一 id 在多个来源里只列一行，别让管理页出现重复） */
  const disabledIds = new Set<string>()

  for (const c of candidates) {
    let text: string
    try {
      text = await fs.readFile(c.absPath, 'utf8')
    } catch (err) {
      failures.push({ file: c.file, error: err instanceof Error ? err.message : String(err) })
      continue
    }
    const guessedId = readProviderIdFromText(text) ?? c.file.replace(/\.js$/, '')
    const info: ProviderSourceInfo = {
      id: guessedId,
      file: c.file,
      absPath: c.absPath,
      origin: c.origin,
      deletable: c.origin === 'user',
      ...(c.owner ? { owner: c.owner } : {}),
    }

    const disabled = providerDisabled.has(guessedId) || legacyDisabledFiles.has(c.file)
    if (disabled) {
      if (!disabledIds.has(guessedId)) {
        disabledIds.add(guessedId)
        disabledSources.push({ ...info, disabled: true })
      }
      continue
    }
    const kept = chosen.get(guessedId)
    if (kept) {
      conflicts.push({ id: guessedId, file: c.file, origin: c.origin, kept })
      continue
    }

    try {
      // 已存配置注入源码最前面（读值发生在函数调用时，模块求值期先赋好常量即可）
      const injected = injectTextFor({ accounts: accountsForFile(cfg, guessedId, c.file) }) + text
      const mod = (await import(
        /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(injected)
      )) as Record<string, unknown>
      const candidate = mod.default ?? mod
      if (!isValidProvider(candidate)) {
        failures.push({ file: c.file, error: '不是合法 provider（需导出 id / actions / submit）' })
        continue
      }
      if (candidate.id !== guessedId) {
        // 静态读错了 id：以模块导出的为准重判一次冲突 / 停用
        if (providerDisabled.has(candidate.id) || legacyDisabledFiles.has(c.file)) {
          if (!disabledIds.has(candidate.id)) {
            disabledIds.add(candidate.id)
            disabledSources.push({ ...info, id: candidate.id, disabled: true })
          }
          continue
        }
        const keptByRealId = chosen.get(candidate.id)
        if (keptByRealId) {
          conflicts.push({ id: candidate.id, file: c.file, origin: c.origin, kept: keptByRealId })
          continue
        }
        info.id = candidate.id
      }
      chosen.set(info.id, c.origin)
      providers.push(candidate)
      files.push(c.file)
      sources.push(info)
    } catch (err) {
      failures.push({ file: c.file, error: err instanceof Error ? err.message : String(err) })
    }
  }

  return { providers, failures, files, sources, disabledSources, conflicts }
}

/**
 * 取某个 provider 文件的账号配置。
 *
 * 两步合并，保证旧数据还能用：
 *   1. 旧结构 `files[文件名].accounts`（值直接写在账号里）；
 *   2. 新结构 `config` 里点分隔 key（`pid.field` / `pid.field.[n]`）。
 * 新结构优先：同一个字段两边都有时，以点分隔 key 为准（它才是界面正在编辑的那份）。
 */
function accountsForFile(
  cfg: ProviderConfigFile,
  /** 平台 id（配置里点分隔 key 的前缀） */
  platformId: string,
  file: string,
): Array<{ id: string; name?: string; default?: boolean; values: Record<string, string | number | boolean> }> {
  const legacy = cfg.files[file]?.accounts ?? []
  // 新结构按 provider id 分组：优先用调用方给的 id（多来源场景下文件名不再唯一），
  // 旧的「文件名 = id」约定仍然兜底。
  const guessId = platformId || file.replace(/\.js$/, '')
  const cfgPlatforms = cfg.platforms ?? {}
  const cfgConfig = cfg.config ?? {}
  const hasNew =
    Object.keys(cfgPlatforms).includes(guessId) ||
    Object.keys(cfgConfig).some((k) => platformOfKey(k) === guessId)
  if (!hasNew) return legacy

  const merged = accountsForPlatform(cfgConfig, cfgPlatforms[guessId], guessId)
  if (merged.length === 0) return legacy
  // 旧结构里可能有新结构还没搬过来的字段：只补缺，不覆盖
  for (let i = 0; i < merged.length; i++) {
    const old = legacy[i]
    if (!old) continue
    if (!merged[i]!.name && old.name) merged[i]!.name = old.name
    for (const [k, v] of Object.entries(old.values)) {
      if (merged[i]!.values[k] === undefined) merged[i]!.values[k] = v
    }
  }
  return merged
}

function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'ENOENT'
}

/**
 * 把随包自带的 provider（本包 providers/*.js）铺到数据根的 providers 目录。
 *
 * 只会写目标不存在 的文件 —— 用户改过 / 自己写的同名文件绝不被覆盖。
 * 目录不存在就建（缺目录本身等价于没有 provider，建出来才能放东西）。
 *
 * 为什么需要它：provider 是外挂文件，装包的人不会手写。随包带一份默认的，
 * 启动时铺好，装完就能生成 才成立。返回值是复制了哪些文件名（给启动日志用）。
 */
export async function seedDefaultProviders(
  sourceDir: string,
  targetDir: string,
  opts?: { skip?: readonly string[] },
): Promise<string[]> {
  let names: string[]
  try {
    names = await fs.readdir(sourceDir)
  } catch (err) {
    if (isNotFound(err)) return []
    throw err
  }
  const copied: string[] = []
  try {
    await fs.mkdir(targetDir, { recursive: true })
  } catch {
    return []
  }
  for (const name of names) {
    if (!name.endsWith('.js')) continue
    if (name.startsWith('_') || name.startsWith('.')) continue
    // 用户删过的（deletedFiles）不再铺回 —— 不然「删了重启又回来」
    if (opts?.skip?.includes(name)) continue
    const target = path.join(targetDir, name)
    try {
      // 已存在（用户可能改过）→ 不动它
      await fs.access(target)
      continue
    } catch {
      // 不存在：可以复制
    }
    try {
      await fs.copyFile(path.join(sourceDir, name), target)
      copied.push(name)
    } catch {
      // 单个文件失败不影响启动
    }
  }
  return copied
}

