/**
 * approval —— 工具的审批策略（纯函数，可单测）。
 *
 * 用户口径（2026-12-09）：
 * - 审批不再是一个“全部审核 / 全部放行”的开关，而是一份**工具清单**；
 * - 清单里的工具执行前停下来问；不在清单里的直接放行；
 * - `ask` 是内置的“永远询问”工具，总开关关掉也仍然弹卡；
 * - `generation_create` 默认在清单里（生成要花钱）；
 * - 自定义规则可以加工具名或通配模式。
 */
export interface ApprovalRule {
  /** 规则 id（界面里作稳定身份） */
  id: string
  /** 通配模式：精确名 / mcp__smart__* / *.generate* / generation_create */
  pattern: string
  /** 命中这条规则时是否要问用户（true=问，false=直接放行） */
  ask: boolean
  /** 给人看的说明（界面列表里显示） */
  label?: string
  /** 永远询问：忽略总开关。`ask` 工具用这个。 */
  alwaysAsk?: boolean
  /** 内置规则：不可删除；除 `ask` 外可开关。 */
  builtin?: boolean
  /** 来源：manual = 用户在规则页加的；a2ui = 从 A2UI 工具标签自动补的。 */
  source?: 'manual' | 'a2ui'
}

export interface ApprovalPolicy {
  /**
   * 旧字段：等价于 `mode === 'rules'`。读老数据时用来推 mode，写入时始终保持同步。
   *
   * 为什么不直接删：数据根里的历史策略、规则页、测试都还在读它；
   * 保留一个派生值比一次性迁移所有落盘数据安全。
   */
  enabled: boolean
  /**
   * 审核模式（用户口径 2026-12-11，三个选项）：
   * - `rules`：按下面这份规则清单拦，**A2UI 也拦**；
   * - `a2ui`：只拦 A2UI（保存过界面的工具）与 `ask`，规则清单不生效、直接放行；
   * - `off`：什么都不拦；`ask` 也不允许执行（运行时直接打回并说明原因）。
   */
  mode?: ApprovalMode
  rules: ApprovalRule[]
}

export type ApprovalMode = 'rules' | 'a2ui' | 'off'

export type ApprovalDecision = 'allow' | 'ask' | 'deny'

/**
 * 默认清单。
 *
 * 顺序就是优先级：`ask` 永远最先问；`generation_create` 在命令类之前。
 * 工具名在 MCP 里通常是 `mcp__canvas__generation_create`，匹配时同时看原名和去掉
 * `mcp__<server>__` 后的名字，所以这里写短名就够了。
 */
export const DEFAULT_POLICY: ApprovalPolicy = {
  enabled: true,
  mode: 'rules',
  rules: [
    { id: 'ask', pattern: 'ask', ask: true, alwaysAsk: true, builtin: true, label: '通用询问' },
    { id: 'generation', pattern: 'generation_create', ask: true, builtin: true, label: '执行生成模型' },
    { id: 'exec', pattern: 'exec_command', ask: false, builtin: true, label: '执行命令' },
    { id: 'input', pattern: 'input_command', ask: false, builtin: true, label: '向命令写入' },
    { id: 'write', pattern: 'write_file', ask: false, builtin: true, label: '写文件' },
    { id: 'edit', pattern: 'edit_file', ask: false, builtin: true, label: '改文件' },
  ],
}

/** 读一个策略实际生效的模式（老数据没有 mode 时按 enabled 推）。 */
export function policyMode(policy: ApprovalPolicy): ApprovalMode {
  if (policy.mode === 'rules' || policy.mode === 'a2ui' || policy.mode === 'off') return policy.mode
  return policy.enabled ? 'rules' : 'off'
}

/** 去掉 MCP 前缀：`mcp__canvas__ask` → `ask` */
export function baseToolName(name: string): string {
  return name.replace(/^mcp__[A-Za-z0-9_-]+__/, '')
}

/** 通配匹配：只支持 *（匹配任意长度），大小写敏感（工具名本来就大小写敏感） */
export function matchesPattern(pattern: string, toolName: string): boolean {
  if (!pattern.includes('*')) return pattern === toolName
  const parts = pattern.split('*').filter((s) => s.length > 0)
  if (parts.length === 0) return true
  let cursor = 0
  for (let i = 0; i < parts.length; i++) {
    const idx = toolName.indexOf(parts[i], cursor)
    if (idx < 0) return false
    if (i === 0 && !pattern.startsWith('*') && idx !== 0) return false
    cursor = idx + parts[i].length
  }
  if (!pattern.endsWith('*') && cursor !== toolName.length) return false
  return true
}

/** 同时匹配完整工具名和去掉 MCP 前缀后的短名 */
export function matchesTool(pattern: string, toolName: string): boolean {
  return matchesPattern(pattern, toolName) || matchesPattern(pattern, baseToolName(toolName))
}

/**
 * 找出这次工具调用命中的规则。
 *
 * `alwaysAsk` 在总开关之前判断；否则总开关关闭 = 普通规则全部放行。
 * 规则顺序即优先级：第一条命中的说了算。
 */
export function matchApprovalRule(
  policy: ApprovalPolicy,
  toolName: string,
): ApprovalRule | undefined {
  const always = policy.rules.find((r) => r.alwaysAsk && matchesTool(r.pattern, toolName))
  if (always) return always
  if (!policy.enabled) return undefined
  return policy.rules.find((r) => matchesTool(r.pattern, toolName))
}

/**
 * 判定一次工具调用该怎么处理。
 *
 * `a2ui` = 这个工具**保存过 A2UI 界面**（由调用方查好再传进来）。
 * 三个模式的分工见 {@link ApprovalMode} 的注释。
 */
export function decideTool(
  policy: ApprovalPolicy,
  toolName: string,
  opts: { a2ui?: boolean } = {},
): ApprovalDecision {
  const mode = policyMode(policy)
  const isAsk = baseToolName(toolName) === 'ask'
  // 完全不拦：连 A2UI 也不拦；ask 由运行时单独打回（见 runtime 的 preToolUse）
  if (mode === 'off') return 'allow'
  // ask 是「必须停下来问」的工具：rules / a2ui 两档都拦
  if (isAsk) return 'ask'
  // 只拦 A2UI：规则清单完全不看
  if (mode === 'a2ui') return opts.a2ui ? 'ask' : 'allow'
  // 按规则清单：A2UI 也算需要确认的界面
  if (opts.a2ui) return 'ask'
  const rule = matchApprovalRule(policy, toolName)
  if (!rule) return 'allow'
  return rule.ask ? 'ask' : 'allow'
}

function cloneRule(rule: ApprovalRule): ApprovalRule {
  return { ...rule }
}

/**
 * 规则列表的健壮性：
 * - 丢掉空 pattern、去掉重复 pattern（后者保留）；
 * - 补齐内置项（ask / generation / 命令类）；
 * - `ask` 永远 alwaysAsk + ask=true，不允许被关掉；
 * - `generation_create` 允许用户关成 ask=false，但不会被补回 true。
 */
export function normalizePolicy(raw: unknown): ApprovalPolicy {
  if (!raw || typeof raw !== 'object') {
    return {
      enabled: DEFAULT_POLICY.enabled,
      mode: DEFAULT_POLICY.mode,
      rules: DEFAULT_POLICY.rules.map(cloneRule),
    }
  }
  const obj = raw as { enabled?: unknown; mode?: unknown; rules?: unknown }
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_POLICY.enabled
  const mode: ApprovalMode =
    obj.mode === 'rules' || obj.mode === 'a2ui' || obj.mode === 'off'
      ? obj.mode
      : enabled
        ? 'rules'
        : 'off'
  const userRules: ApprovalRule[] = []
  const seen = new Set<string>()
  if (Array.isArray(obj.rules)) {
    for (const r of obj.rules) {
      if (!r || typeof r !== 'object') continue
      const rr = r as {
        pattern?: unknown
        ask?: unknown
        label?: unknown
        id?: unknown
        alwaysAsk?: unknown
        builtin?: unknown
        source?: unknown
      }
      const pattern = typeof rr.pattern === 'string' ? rr.pattern.trim() : ''
      if (!pattern || seen.has(pattern)) continue
      seen.add(pattern)
      userRules.push({
        id: typeof rr.id === 'string' && rr.id ? rr.id : pattern,
        pattern,
        ask: rr.ask !== false,
        ...(typeof rr.label === 'string' && rr.label ? { label: rr.label } : {}),
        ...(rr.alwaysAsk === true ? { alwaysAsk: true } : {}),
        ...(rr.builtin === true ? { builtin: true } : {}),
        ...(rr.source === 'a2ui' ? { source: 'a2ui' as const } : rr.source === 'manual' ? { source: 'manual' as const } : {}),
      })
    }
  }

  const byPattern = new Map(userRules.map((r) => [r.pattern, r]))
  const out: ApprovalRule[] = []
  const used = new Set<string>()
  for (const def of DEFAULT_POLICY.rules) {
    const hit = byPattern.get(def.pattern)
    if (def.alwaysAsk) {
      out.push({ ...def, ...(hit?.label ? { label: hit.label } : {}), ask: true, alwaysAsk: true, builtin: true })
    } else if (hit) {
      out.push({
        ...def,
        ...hit,
        id: hit.id || def.id,
        builtin: true,
        ask: hit.ask,
        ...(def.label && !hit.label ? { label: def.label } : {}),
      })
    } else {
      out.push(cloneRule(def))
    }
    used.add(def.pattern)
  }
  for (const r of userRules) {
    if (!used.has(r.pattern)) out.push(r)
  }
  // enabled 始终跟着 mode 走（rules = 看清单），老读者读到的是同一个语义
  return { enabled: mode === 'rules', mode, rules: out }
}
