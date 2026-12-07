/**
 * Command —— 命令运行时。插件不按 `command` 服务名取；执行走 `canvas.runCommand`，
 * 命令自省/快捷键读 `command` 场（ctx.registryOf('command')）。
 *
 * 契约见 api.md §3.2：快捷键 = 命令上一个可选 keys 字段（宿主负责绑键）；
 * 内核 pre-register 'command:delete'。本服务纯逻辑、无 DOM，可独立单测。
 *
 * run 签名 `(ctx, ...payload)`：ctx 由宿主 `setContext()` 提供（通常是当前 ctx，
 * 命令内部经它 ctx.get 用服务），execute 的后续参数是命令 payload。
 */
import type { Disposable } from './types'

export interface CommandDef {
  id: string
  title?: string
  /** 执行体：ctx 为宿主 setContext 的执行上下文；payload 经 execute(...args) 传入 */
  run(ctx: unknown, ...payload: unknown[]): unknown
  /** 可选快捷键（宿主绑键用），如 ['Delete','Backspace'] */
  keys?: string[]
  /** 可选使能条件（false → execute 直接 no-op） */
  when?: (ctx: unknown) => boolean
  /**
   * 该命令的键**由平台原生事件接管**（如粘贴 Ctrl/Cmd+V）：宿主键盘分发命中它时
   * **既不 preventDefault、也不执行 run**，放行给浏览器派发原生剪贴板事件。
   *
   * 为什么需要它：在 keydown 里 preventDefault 会让浏览器**根本不派发**对应的原生事件
   * （真机实测：对 Ctrl+V 调 preventDefault 后 paste 事件不再出现）。而剪贴板内容只有原生
   * 事件能读到，所以"粘贴"这类键不能被 keydown 吞掉，必须显式声明让位。
   *
   * run 仍可在菜单/程序化调用时使用；keys 仍进快捷键面板（用户看得到 Ctrl+V）。
   * 实际"谁接管这次粘贴"由剪贴板仲裁场按 order 决定（见 canvas-data
   * canvas/clipboardActions）。
   */
  deferToNative?: boolean
  // —— v2 可选 UI 元数据（纯声明，菜单/工具栏插件读；不影响 run 语义）——
  /** 图标（字符串标识或 svg 路径，UI 插件自行解析） */
  icon?: string
  /** 该命令出现在哪些区域（'node' | 'edge' | 'pane' | 'toolbar'…） */
  areas?: string[]
  /** 仅 node 区域的显示过滤；只决定右键菜单是否列出，不影响 run/execute。 */
  nodeVisible?: (node: { id: string; type?: string; data?: Record<string, unknown> }) => boolean
  /** 分组（菜单/工具栏分组名） */
  group?: string
  /** 排序权重（越小越靠前） */
  order?: number
}

export interface CommandService {
  /** 注册命令；返回撤销(注销)句柄。重复 id 抛错。 */
  register(def: CommandDef): Disposable
  /** 执行命令（未注册/不满足 when → no-op 不抛）；返回 run 的返回值 */
  execute(id: string, ...payload: unknown[]): unknown
  /** 是否存在某命令 */
  has(id: string): boolean
  /** 按 id 取命令定义（含 UI 元数据；未注册返回 undefined） */
  get(id: string): CommandDef | undefined
  /** 枚举全部命令定义 */
  list(): CommandDef[]
  /** 按 id 注销（未注册返回 false） */
  unregister(id: string): boolean
  /** 宿主注入执行上下文（供 run/when 拿 ctx.get 等服务） */
  setContext(ctx: unknown): void
  /** 运行期重映射某命令的快捷键（shortcut-manager remap 的内核基础）。只改 keys，run/元数据不动。 */
  remapKeys(id: string, keys: string[]): string[]
  /** 恢复某命令 remap 前的原始快捷键（未 remap 过则 no-op）。返回恢复后的 keys */
  resetKeys(id: string): string[] | undefined
  /** 只读：该命令的原始（注册/未 remap）快捷键。remap 过则返回备份，否则返回当前 keys。无此命令返回 undefined。 */
  originalKeys(id: string): string[] | undefined
  /** 该命令当前 keys 是否被 remap 过 */
  isRemapped(id: string): boolean
}

export class CommandRegistry implements CommandService {
  private cmds = new Map<string, CommandDef>()
  private ctx: unknown = null
  /** 每命令 remap 前的原始 keys 备份（第一次 remap 时记录；register dispose/unregister 时随命令清理） */
  private keysBackup = new Map<string, string[]>()

  register(def: CommandDef): Disposable {
    if (this.cmds.has(def.id)) {
      throw new Error(`[command] command "${def.id}" already registered`)
    }
    this.cmds.set(def.id, def)
    return {
      dispose: () => {
        if (this.cmds.get(def.id) === def) {
          this.cmds.delete(def.id)
          this.keysBackup.delete(def.id)
        }
      },
    }
  }

  has(id: string): boolean {
    return this.cmds.has(id)
  }

  get(id: string): CommandDef | undefined {
    return this.cmds.get(id)
  }

  list(): CommandDef[] {
    return [...this.cmds.values()]
  }

  unregister(id: string): boolean {
    const existed = this.cmds.has(id)
    this.cmds.delete(id)
    this.keysBackup.delete(id)
    return existed
  }

  setContext(ctx: unknown): void {
    this.ctx = ctx
  }

  remapKeys(id: string, keys: string[]): string[] {
    const cmd = this.cmds.get(id)
    if (!cmd) throw new Error(`[command] cannot remap unknown command "${id}"`)
    if (!this.keysBackup.has(id)) this.keysBackup.set(id, cmd.keys ? [...cmd.keys] : [])
    cmd.keys = [...keys]
    return cmd.keys
  }

  resetKeys(id: string): string[] | undefined {
    const cmd = this.cmds.get(id)
    if (!cmd) return undefined
    const backup = this.keysBackup.get(id)
    if (backup) {
      cmd.keys = [...backup]
      this.keysBackup.delete(id)
    }
    return cmd.keys
  }

  originalKeys(id: string): string[] | undefined {
    const cmd = this.cmds.get(id)
    if (!cmd) return undefined
    const backup = this.keysBackup.get(id)
    return backup ? [...backup] : cmd.keys ? [...cmd.keys] : []
  }

  isRemapped(id: string): boolean {
    return this.keysBackup.has(id)
  }

  execute(id: string, ...payload: unknown[]): unknown {
    const cmd = this.cmds.get(id)
    if (!cmd) return undefined
    if (cmd.when && !cmd.when(this.ctx)) return undefined
    return cmd.run(this.ctx, ...payload)
  }
}

// ============================================================================
// CommandDef.keys → 键盘事件匹配（渲染层绑键用；纯逻辑零 DOM，可单测）
// ============================================================================

/** 键盘事件最小形状（DOM KeyboardEvent 兼容子集） */
export interface CommandKeyEvent {
  key: string
  ctrlKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  metaKey?: boolean
}

/** 友好键名 → KeyboardEvent.key（小写比较基准；其余原样小写） */
const KEY_ALIAS: Record<string, string> = {
  escape: 'escape', enter: 'enter', space: ' ', backspace: 'backspace',
  delete: 'delete', tab: 'tab',
  arrowup: 'arrowup', arrowdown: 'arrowdown', arrowleft: 'arrowleft', arrowright: 'arrowright',
  plus: '+', minus: '-', equal: '=', ' ': ' ',
}

/**
 * 命令某组 keys（如 'ctrl+a' / 'Delete' / 'mod+shift+z'）是否匹配键盘事件。
 * 语法：'+' 分隔；修饰键 ctrl/shift/alt/meta/mod(cmd)；mod = ctrl 或 meta 任一（跨平台）。
 * 主键大小写不敏感；单键名用 KeyboardEvent.key 语义（'Delete'/'Escape'/'ArrowUp'…）。
 */
export function keyComboMatches(combo: string, e: CommandKeyEvent): boolean {
  const parts = combo.toLowerCase().split('+')
  const isMod = (p: string) => p === 'ctrl' || p === 'shift' || p === 'alt' || p === 'meta' || p === 'mod' || p === 'cmd'
  const modifiers = parts.filter(isMod)
  const keyPart = parts.filter((p) => !isMod(p)).join('+') || ''

  const wantCtrl = modifiers.includes('ctrl')
  const wantShift = modifiers.includes('shift')
  const wantAlt = modifiers.includes('alt')
  const wantMetaOrCmd = modifiers.includes('meta') || modifiers.includes('cmd')
  const wantMod = modifiers.includes('mod')

  // mod = ctrl 或 meta 任一
  const hasMod = Boolean(e.ctrlKey) || Boolean(e.metaKey)
  if (wantMod && !hasMod) return false
  if (!wantMod) {
    // 精确匹配修饰键（无 mod 时 ctrl/meta 必须与期望一致）
    if (wantCtrl !== Boolean(e.ctrlKey)) return false
    if (wantMetaOrCmd !== Boolean(e.metaKey)) return false
  }
  if (wantShift !== Boolean(e.shiftKey)) return false
  if (wantAlt !== Boolean(e.altKey)) return false

  const eventKey = (e.key ?? '').toLowerCase()
  const wantKey = (KEY_ALIAS[keyPart] ?? keyPart).toLowerCase()
  return eventKey === wantKey
}

/**
 * 命令（CommandDef.keys 数组）是否匹配键盘事件；任一 keys 命中即 true。
 * 无 keys/空数组 → false。
 */
export function commandMatchesKeys(keys: string[] | undefined, e: CommandKeyEvent): boolean {
  if (!keys || keys.length === 0) return false
  return keys.some((combo) => keyComboMatches(combo, e))
}

/**
 * 在命令列表里找出这次按键该执行的命令（渲染层 keydown 分发用）。无命中返回 undefined。
 *
 * 两条规则（用户要求："选中节点之后支持这些快捷键"，而 f/r 这类键画布上也已经注册了 → 必须有优先级）：
 *
 * 1. **when 不满足 = 让位**：该命令此刻不适用，就交给同键的其它命令，而不是"命中即吃掉、
 *    execute 时被 when 拦成空操作"——后者会让节点命令把全局快捷键永久挤没（没有节点时按 f 就什么也不发生）。
 *    没传 executeCtx 时不评估 when（老调用方行为不变）。
 * 2. **order 小的赢**：同键多个命令都可用时按 order 定优先级（越小越优先，与命令在
 *    菜单/工具栏里的排序语义一致）；order 相同才回落到注册先后，保证既有分发顺序不变。
 *
 * @param commands    候选命令（注册表顺序）
 * @param e           键盘事件
 * @param executeCtx  可选：执行上下文（通常是内核 ctx）。传了才评估 when。
 */
export function findCommandByKeys<T extends { id: string; keys?: string[] }>(
  commands: readonly T[],
  e: CommandKeyEvent,
  executeCtx?: unknown,
): T | undefined {
  let winner: T | undefined
  let winnerOrder = Number.POSITIVE_INFINITY
  for (const cmd of commands) {
    if (!cmd.keys || cmd.keys.length === 0) continue
    if (!commandMatchesKeys(cmd.keys, e)) continue
    // when 不满足 → 让位（不是吃掉）。不传 executeCtx 时跳过评估，保持老行为。
    const when = (cmd as { when?: (ctx: unknown) => boolean }).when
    if (when && executeCtx !== undefined && !when(executeCtx)) continue
    // order 小的赢；没写 order 视为最后（与 ShortcutHelpItem 的默认 100 无关：这里只看相对大小）
    const order = (cmd as { order?: number }).order
    const rank = typeof order === 'number' && Number.isFinite(order) ? order : Number.POSITIVE_INFINITY
    if (!winner || rank < winnerOrder) {
      winner = cmd
      winnerOrder = rank
    }
  }
  return winner
}
