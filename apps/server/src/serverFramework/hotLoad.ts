/**
 * hotLoad —— 运行期热装/热卸外挂后台插件（从 NPM 现装、或手工丢文件后不必重启）。
 *
 * ## 为什么可行
 *
 * 1. 内核支持运行期装载；2. 路由代理每次请求现查注册场；3. Hono 路由表冻死靠 catch-all 兜底。
 *
 * ## 为什么要经 ctx.runtime（而不是直接 ctx.installPlugin）
 *
 * 插件从 ctx 拿到的是**作用域 ctx**（deriveScope 产物），上面没有 installPlugin/uninstallPlugin
 * ——那是根 Context 的方法。host 把它们经能力段的 ctx.runtime 暴露出来（见 capabilityLayer.ts）。
 *
 * ## 状态按宿主隔离
 *
 * 记录表（id → 插件名、sink 绑定）放在按 runtime 对象索引的 WeakMap 里：
 * 每个 serverFramework/server 实例有自己的 runtime，不跨实例串状态；
 * 宿主 stop/shutdown 时由框架调用 resetHotLoadState 清空。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { PluginScope } from '@plume-canvas/kernel'
import { importPluginModule, isValidServerPlugin } from './pluginLoader.js'

interface HotRuntime {
  install: (m: unknown) => void
  uninstall: (n: string) => boolean
  pluginModule?: (n: string) => unknown
}

interface HotState {
  /** id（文件名）→ 内核真实插件名。装的时候记下，卸的时候按它摘（两者可能不同名）。 */
  installedNames: Map<string, string>
  /**
   * 运行期热装进来的 id → 插件名（loaded 现算用）。
   * 为什么留 id：卸载时按 id 精确摘掉自己的那条，避免"卸了还在列表里"的幽灵项（用户实测）。
   */
  hotLoaded: Map<string, string>
  /** sink → 它绑定时的启动名单（这些永不摘除） */
  sinks: Map<string[], Set<string>>
}

/** 每个宿主（以 runtime 对象为身份）一份热装状态；WeakMap 让宿主销毁后可回收 */
const hotStates = new WeakMap<object, HotState>()

function stateOfRuntime(runtime: object): HotState {
  let state = hotStates.get(runtime)
  if (!state) {
    state = {
      installedNames: new Map<string, string>(),
      hotLoaded: new Map<string, string>(),
      sinks: new Map<string[], Set<string>>(),
    }
    hotStates.set(runtime, state)
  }
  return state
}

/** 把 sink 对齐到当前 hotLoaded 集合：热装的补进去；已卸的摘掉（但不动启动登记的那批） */
function syncSink(state: HotState, sink: string[]): void {
  const bootNames = state.sinks.get(sink) ?? new Set<string>()
  const live = new Set(state.hotLoaded.values())
  for (let i = sink.length - 1; i >= 0; i--) {
    const n = sink[i]!
    if (!live.has(n) && !bootNames.has(n)) sink.splice(i, 1)
  }
  for (const n of live) if (!sink.includes(n)) sink.push(n)
}

function syncAllSinks(state: HotState): void {
  for (const s of state.sinks.keys()) syncSink(state, s)
}

/** 取"运行期热装且仍活着"的插件名（限定在某个宿主 ctx 上） */
export function hotLoadedNames(ctx: PluginScope): string[] {
  const runtime = runtimeOf(ctx)
  if (!runtime) return []
  const state = hotStates.get(runtime)
  if (!state) return []
  return [...state.hotLoaded.values()]
}

/**
 * 把一个共享数组接到热装/热卸上：装载时把插件名推进去，卸载时摘掉。
 *
 * 为什么需要：`serverPluginsLoaded` 是启动时算好的快照，热装的插件不在里面 ——
 * 插件自省（插件用 ctx.tryGet('serverPluginsLoaded') 读的那份）与诊断都看不到它（实测）。这里让那份快照
 * **活着**：热装推入、热卸移除，读它的人拿到的始终是最新集合。
 */
export function bindHotLoadedTracking(ctx: PluginScope, sink: string[]): void {
  const runtime = runtimeOf(ctx)
  if (!runtime) return
  const state = stateOfRuntime(runtime)
  state.sinks.set(sink, new Set(sink))
  syncSink(state, sink)
}

/**
 * 清空某个宿主的热装记录（stop/shutdown 时调用）。
 *
 * 不清会让同一个进程里先后启动的多个服务实例共享旧记录，也会让 sink 一直留着已卸插件名。
 */
export function resetHotLoadState(ctx: PluginScope): void {
  const runtime = runtimeOf(ctx)
  if (!runtime) return
  const state = hotStates.get(runtime)
  if (!state) return
  state.hotLoaded.clear()
  state.installedNames.clear()
  for (const sink of state.sinks.keys()) syncSink(state, sink)
  state.sinks.clear()
  hotStates.delete(runtime)
}

export interface HotLoadResult {
  ok: boolean
  error?: string
  /** 装载成功时：插件在内核里的真实名字（卸载要用它，可能与文件名不同） */
  name?: string
}

/** 从作用域 ctx 取 runtime 能力（可能不存在：老 host / 未开该能力段） */
function runtimeOf(ctx: PluginScope): HotRuntime | undefined {
  const runtime = (ctx as unknown as { runtime?: Partial<HotRuntime> }).runtime
  if (!runtime || typeof runtime.install !== 'function' || typeof runtime.uninstall !== 'function') {
    return undefined
  }
  return runtime as HotRuntime
}

/**
 * 运行时装载一个已落盘的后台插件（按 id = 插件目录名）。
 *
 * 位置固定为 `<插件目录>/<id>/dist/server.js`（前后端同目录，2026-11-11 口径）。
 * 直接读这个文件并 import，不扫全目录：插件名（如 showcase）与目录名（如
 * plugin-showcase）不必同名 —— 扫全目录再按名匹配会错配（实测踩过）。
 */
export async function hotInstallServerPlugin(
  ctx: PluginScope,
  /** 插件根目录（`<数据根>/plugins`） */
  pluginsDir: string,
  id: string,
): Promise<HotLoadResult> {
  const runtime = runtimeOf(ctx)
  if (!runtime) return { ok: false, error: "宿主未提供运行期装卸能力（ctx.runtime）" }
  try {
    // 文件位置**只认安装时写进 package.json 的 plume.server.entry**，不写死 dist/server.js。
    //
    // 为什么（实测 2026-11-25）：安装路由按包内声明的相对路径落盘（作者可以叫 my-server.js、
    // 也可能落在 dist/ 以外），而这里写死 dist/server.js 时，正常安装的插件会「热装失败，
    // 重启后生效」—— 用户看到的就是「装完还得重启一次」。
    const file = await resolveServerEntryFile(pluginsDir, id)
    return await installServerPluginFile(runtime, id, file)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 找后台半的实际文件：读 `<pluginsDir>/<id>/package.json` 的 `plume.server.entry`。
 *
 * 只收包内相对路径（拒绝绝对路径与 `..`，防穿越）。没声明时退回 dist/server.js ——
 * 那是仓库里的约定俗成，不是全部作者的写法。
 */
async function resolveServerEntryFile(pluginsDir: string, id: string): Promise<string> {
  const dir = path.join(pluginsDir, id)
  let declared: unknown
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8')) as {
      plume?: { server?: { entry?: unknown } }
    }
    declared = pkg.plume?.server?.entry
  } catch {
    /* 没有 / 坏了 package.json：交给下面的兜底与读文件时的报错 */
  }
  if (typeof declared === 'string' && declared.trim()) {
    const rel = declared.trim().replace(/\\/g, '/')
    if (path.isAbsolute(rel) || rel.split('/').includes('..')) {
      throw new Error('plume.server.entry 必须是包内相对路径：' + declared)
    }
    return path.join(dir, rel)
  }
  return path.join(dir, 'dist', 'server.js')
}

/**
 * 运行期装载**任意路径**上的后台插件产物（调试用）。
 *
 * 为什么要有它（用户口径 2026-11-25）：调试时插件产物在仓库里（甚至另一个进程的临时目录），
 * watch 上报的就是那个文件的绝对路径；**不该先复制进数据根的插件目录**再装。
 * 与 `hotInstallServerPlugin` 只差「文件在哪」：装载方式完全一样（读文本 → import）。
 *
 * 只认**绝对路径**：相对路径的含义取决于服务进程的 cwd，传给它是「看起来成功、装错文件」的隐患。
 *
 * @param id 卸载时用的稳定键。不传就用产物导出的插件名。
 */
export async function hotInstallServerPluginFromPath(
  ctx: PluginScope,
  filePath: string,
  id?: string,
): Promise<HotLoadResult> {
  const runtime = runtimeOf(ctx)
  if (!runtime) return { ok: false, error: "宿主未提供运行期装卸能力（ctx.runtime）" }
  const file = String(filePath ?? '').trim()
  if (!file) return { ok: false, error: '需要 file（后台产物在服务端机器上的绝对路径）' }
  if (!path.isAbsolute(file)) return { ok: false, error: 'file 必须是绝对路径：' + file }
  try {
    return await installServerPluginFile(runtime, id && id.trim() ? id.trim() : file, file)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 读文件 → import → 校验 → 装进内核；装成功后记下 id → 真名（卸载要用）。
 *
 * 如果内核里已有**同名**运行中插件（更新场景），先卸旧再装新；新插件导入/校验/activate 失败时
 * 把旧插件原样装回去（回滚）。从文件读取到 import 校验完成之前不动旧插件，语法错/非法插件不会打断线上服务。
 */
async function installServerPluginFile(
  runtime: HotRuntime,
  id: string,
  file: string,
): Promise<HotLoadResult> {
  const text = await fs.readFile(file, 'utf8')
  const mod = (await importPluginModule(file, text, { fresh: true })) as Record<string, unknown>
  const candidate = (mod.default ?? mod) as unknown
  if (!isValidServerPlugin(candidate)) return { ok: false, error: "不是合法后台插件（需导出 name 与 apply）" }

  const state = stateOfRuntime(runtime)
  const name = candidate.name
  const oldTargets = new Set<string>()
  if (runtime.pluginModule?.(name)) oldTargets.add(name)
  for (const mapped of [state.hotLoaded.get(id), state.installedNames.get(id)]) {
    if (mapped && mapped !== name && runtime.pluginModule?.(mapped)) oldTargets.add(mapped)
  }

  const backups = new Map<string, unknown>()
  const removed: string[] = []
  try {
    for (const oldName of oldTargets) {
      const backup = runtime.pluginModule?.(oldName)
      if (!backup) continue
      // 核心插件不能动态卸载：明确失败，旧插件保持原状
      const ok = runtime.uninstall(oldName)
      if (!ok) throw new Error('同名运行中插件无法卸载（可能是核心插件）：' + oldName)
      backups.set(oldName, backup)
      removed.push(oldName)
    }
    runtime.install(candidate)
    state.installedNames.set(id, name)
    state.hotLoaded.set(id, name)
    syncAllSinks(state)
    return { ok: true, name }
  } catch (err) {
    const original = err instanceof Error ? err.message : String(err)
    // 新插件 activate 抛错会在内核留下 FAILED fiber；先清掉同名残留再回滚旧模块
    if (removed.includes(name)) {
      try {
        runtime.uninstall(name)
      } catch {
        /* 清理失败不掩盖原始错误 */
      }
    }
    const restoreErrors: string[] = []
    for (const oldName of [...removed].reverse()) {
      try {
        runtime.install(backups.get(oldName))
      } catch (restoreErr) {
        restoreErrors.push(oldName + '：' + (restoreErr instanceof Error ? restoreErr.message : String(restoreErr)))
      }
    }
    if (restoreErrors.length > 0) {
      // 旧插件没恢复回来：清掉该 id 的记录，避免列表里留幽灵项
      state.installedNames.delete(id)
      state.hotLoaded.delete(id)
      syncAllSinks(state)
      return { ok: false, error: '热替换失败：' + original + '；回滚旧插件也失败：' + restoreErrors.join('；') }
    }
    return {
      ok: false,
      error: removed.length > 0 ? '热替换失败（已恢复旧插件）：' + original : original,
    }
  }
}

/**
 * 运行时卸载一个后台插件。
 *
 * 插件名与文件名可能不同（包 @imohuan/plugin-showcase 的 name 是 showcase），
 * 故按"内核里当前登记的插件名"逐个试：先用装时记下的真名，再退化为 id 的几种归一形态。
 */
export function hotUninstallServerPlugin(ctx: PluginScope, id: string, knownName?: string): HotLoadResult {
  const runtime = runtimeOf(ctx)
  if (!runtime) return { ok: false, error: "宿主未提供运行期装卸能力（ctx.runtime）" }
  const state = stateOfRuntime(runtime)
  // 候选名按"最可能→最不像"排列，逐个试（摘到就停）。
  //
  // 为什么需要从包名推导（而不只靠装时记下的真名）：**启动装载**的插件不走热装，
  // hotLoaded/installedNames 里没有它 —— 此时只能从 id 现推。实测（重启后卸载）：
  // id 是 @plume-canvas/plugin-showcase、真名是 showcase，不推就摘不掉，后台变幽灵。
  // 顺序很关键：先真名（准），再逐步剥离包前缀（-plugin- / 前缀-），最后才用 id 本身。
  const candidates = [
    knownName,
    state.hotLoaded.get(id), // 热装时记下的真名（最准）
    state.installedNames.get(id),
    // 从包名推真名：三种落盘形态都要认
    //   @plume-canvas/plugin-showcase → showcase（scope 包，/ 换成 __ 后是 plume-canvas__plugin-showcase）
    //   plume-canvas-plugin-showcase  → showcase（普通包）
    //   @scope/name                  → name（不含 plugin- 段的 scope 包）
    id.replace(/^[a-z0-9-]+__plugin-/, ""),
    id.replace(/^@?[a-z0-9-]*-plugin-/, ""),
    id.replace(/^plume-canvas-/, ""),
    id.replace(/^@/, "").replace(/^[^/]+\//, ""),
    id,
  ].filter((x): x is string => typeof x === "string" && x.length > 0)
  try {
    for (const name of candidates) {
      if (runtime.uninstall(name)) {
        state.installedNames.delete(id)
        state.hotLoaded.delete(id)
        syncAllSinks(state)
        return { ok: true }
      }
    }
    // 内核里确实没有：仍要清掉加载记录，否则列表留幽灵项
    state.installedNames.delete(id)
    state.hotLoaded.delete(id)
    syncAllSinks(state)
    return { ok: false, error: "内核里没有该插件（可能从未装载）：" + id }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
