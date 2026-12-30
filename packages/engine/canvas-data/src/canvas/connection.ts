/**
 * connection —— v2 连接内核（M5 加固：把 v1 useCanvasConnection + ConnectionValidator 的严格校验
 * **原样吸收**，不许改坏）。纯逻辑、零 Vue、可 Node 单测。
 *
 * 吸收的 v1 规则（见 docs/adr/0001 行动项 3 + api.md §七）：
 * - normalizeConnection：缺 handle 归一成 'source'/'target'
 * - toCanonicalConnection：只允许 source→target 或 target→source(反向自动翻正)，其它朝向非法
 * - wouldCreateCycle：DFS 环检测（忽略中间态边）
 * - 重复边检测（同一条 canonical 连接只允许一条，忽略中间态边）
 * - 声明式 inputs/accepts/capacity（api.md §四）：target 的 inputs[].accepts 限定能接哪些源类型；
 *   capacity 限定某输入端口最多接几条
 *
 * 注意：canonical 语义 = 输出端 handle 'source' 在 source 节点、输入端 handle 'target' 在 target 节点。
 */
import { isTransient } from '../transient'
// 端口约束的单一来源在数据层（节点类型注册时即声明）；本层直接复用，避免两份定义漂移
import type { PortDef } from '../nodeStore'
export type { PortDef } from '../nodeStore'

/** 一条待校验/新建的连接（与 VueFlow Connection 同构） */
export interface ConnectionInput {
  source: string
  sourceHandle?: string | null
  target: string
  targetHandle?: string | null
}

/** 已存在的边（v2 尚无 edge store，以最小形状传入即可比较） */
export interface ExistingEdge {
  source: string
  sourceHandle?: string | null
  target: string
  targetHandle?: string | null
  data?: Record<string, unknown>
}

/** 规范化后的连接（两端 handle 已归一，非空） */
export interface NormalizedConnection {
  source: string
  sourceHandle: string
  target: string
  targetHandle: string
}

/** canonical 端点对（source=输出端、target=输入端；自定义端口名保留在可选字段里做去重/容量身份） */
export interface CanonicalEndpoints {
  source: string
  target: string
  /** 源侧自定义输出口；缺省 = 默认 source 口 */
  sourceHandle?: string
  /** 目标侧自定义输入口；缺省 = 默认 target 口 */
  targetHandle?: string
}



/** 节点类型的连接声明（映射自 nodeStore 类型定义里可选的 inputs/outputs） */
export interface NodeConnectionDef {
  inputs?: PortDef[]
  outputs?: PortDef[]
}

/** 校验上下文：节点表 + 已有边 + 类型定义查询 */
export interface ValidateContext {
  /** 当前存在的节点（id → type） */
  nodes: Map<string, { id: string; type: string }>
  /** 已存在边（含中间态标记） */
  edges: ExistingEdge[]
  /** 由 nodeStore.types 反查某 type 的连接声明 */
  getTypeConn: (type: string) => NodeConnectionDef | undefined
  /**
   * 取某节点的**实际连接声明**（可选）。
   *
   * 为什么需要：有的节点类型把输出口交给节点数据决定（CanvasNodeType.outputsFromData，
   * 典型是可视化节点 —— 这次产出图片、下次产出音频）。这类类型的端口不能只按 type 查，
   * 必须按「这个节点自己的 data」算。提供本函数时，校验优先用它；不提供则退回 getTypeConn。
   */
  getNodeConn?: (nodeId: string) => NodeConnectionDef | undefined
}

export type InvalidReason =
  | 'missing-node'
  | 'self-loop'
  | 'bad-orientation'
  | 'no-source-port'
  | 'no-target-port'
  | 'type-not-accepted'
  | 'limit-reached'
  | 'duplicate'
  | 'cycle'

export interface ValidationResult {
  ok: boolean
  reason: InvalidReason | 'ok'
  /** 通过时给规范化 canonical 端点（供建边） */
  canonical?: CanonicalEndpoints
}

// ============================================================================
// 纯函数（v1 原样吸收，独立可测）
// ============================================================================

/** 规范化：缺 handle 归一成 'source'/'target' */
export function normalizeConnection(c: ConnectionInput): NormalizedConnection {
  return {
    source: c.source,
    sourceHandle: c.sourceHandle || 'source',
    target: c.target,
    targetHandle: c.targetHandle || 'target',
  }
}

/**
 * 构造 canonical 端点：自定义端口名保留（默认 source/target 不写，保持旧形状）；
 * 端口名决定去重 / 容量身份（同一对节点不同端口是不同连接）。
 */
function canonicalEndpoints(
  source: string,
  target: string,
  sourceHandle: string,
  targetHandle: string,
): CanonicalEndpoints {
  const out: CanonicalEndpoints = { source, target }
  if (sourceHandle !== 'source') out.sourceHandle = sourceHandle
  if (targetHandle !== 'target') out.targetHandle = targetHandle
  return out
}

/** 翻成统一方向（source=输出端, target=输入端）；非法朝向返回 null。
 * P0-6 多端口：自定义端口名（非 source/target）可与默认口混用——
 * 只要不是同侧标记（source→source / target→target）都视为合法；
 * sourceHandle='target' 或 targetHandle='source' 视为反向连接并翻正。
 * 端口是否存在由 resolveSourceOutputPort/resolveTargetInputPort 在类型声明里校验。
 */
export function toCanonicalConnection(c: ConnectionInput): CanonicalEndpoints | null {
  const n = normalizeConnection(c)
  const sh = n.sourceHandle
  const th = n.targetHandle
  if (sh === 'source' && th === 'target') return { source: n.source, target: n.target }
  if (sh === 'target' && th === 'source')
    return { source: n.target, target: n.source }
  // 同侧默认标记互连（source→source / target→target）仍非法
  if (sh === th && (sh === 'source' || sh === 'target')) return null
  // 带反向标记（源侧是输入口 / 目标侧是输出口）→ 翻正，端口身份跟着换到 canonical 两端
  if (sh === 'target' || th === 'source') {
    return canonicalEndpoints(n.target, n.source, th, sh)
  }
  // 其余：默认→自定义 / 自定义→默认 / 自定义→自定义，均按调用侧约定正向处理
  return canonicalEndpoints(n.source, n.target, sh, th)
}

/** 已有边 canonical 端点（缺 handle 归一后同 toCanonical 语义；自定义端口同样保留） */
export function getCanonicalEndpoints(e: ExistingEdge): CanonicalEndpoints | null {
  return toCanonicalConnection({
    source: e.source,
    sourceHandle: e.sourceHandle,
    target: e.target,
    targetHandle: e.targetHandle,
  })
}

/**
 * 判断"加一条 source→target"是否会成环（v1 wouldCreateCycle 原样）：
 * 已有边若存在"target →…→ source"的正向路径，则补上 source→target 就成环。
 * 从 target 出发沿"正向(source→target)"边 DFS，能走回 source 即成环。
 */
export function wouldCreateCycle(source: string, target: string, edges: ExistingEdge[]): boolean {
  if (source === target) return true
  const real = edges.filter((e) => !isTransient(e))
  // 正向邻接：from -> [tos]
  const adj = new Map<string, string[]>()
  for (const e of real) {
    const ep = getCanonicalEndpoints(e)
    if (!ep) continue
    if (!adj.has(ep.source)) adj.set(ep.source, [])
    adj.get(ep.source)!.push(ep.target)
  }
  const stack = [target]
  const visited = new Set<string>()
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (cur === source) return true
    if (visited.has(cur)) continue
    visited.add(cur)
    for (const nxt of adj.get(cur) ?? []) {
      if (!visited.has(nxt)) stack.push(nxt)
    }
  }
  return false
}

/** 一条已有边是否与 canonical 端点相同（跨 handle 归一比较；自定义端口按端口身份区分） */
export function isSameConnection(edge: ExistingEdge, canonical: CanonicalEndpoints): boolean {
  if (isTransient(edge)) return false
  const ep = getCanonicalEndpoints(edge)
  if (!ep) return false
  if (ep.source !== canonical.source || ep.target !== canonical.target) return false
  const edgeSourcePort = ep.sourceHandle ?? 'source'
  const edgeTargetPort = ep.targetHandle ?? 'target'
  const canonicalSourcePort = canonical.sourceHandle ?? 'source'
  const canonicalTargetPort = canonical.targetHandle ?? 'target'
  return edgeSourcePort === canonicalSourcePort && edgeTargetPort === canonicalTargetPort
}

/** 找已存在的同一条连接（去重用，忽略中间态边） */
export function findDuplicate(canonical: CanonicalEndpoints, edges: ExistingEdge[]): ExistingEdge | undefined {
  return edges.find((e) => isSameConnection(e, canonical))
}

// ============================================================================
// 连接校验服务
// ============================================================================

/**
 * 校验一条新连接是否可建，返回原因。严格规则 = v1 isValidConnection/getInvalidConnectionReason 原样吸收，
 * 外加声明式 accepts/limit。
 */
export function validateConnection(
  conn: ConnectionInput,
  ctx: ValidateContext,
  opts: { allowMissingNodes?: boolean } = {},
): ValidationResult {
  const { allowMissingNodes = false } = opts
  const fail = (reason: InvalidReason): ValidationResult => ({ ok: false, reason })

  const canonical = toCanonicalConnection(conn)
  if (!canonical) return fail('bad-orientation') // 只接受 source→target 或反接翻正
  if (!canonical.source || !canonical.target) return fail('missing-node')
  if (canonical.source === canonical.target) return fail('self-loop')

  const src = ctx.nodes.get(canonical.source)
  const tgt = ctx.nodes.get(canonical.target)
  // v1 注：刷新载入时两端节点可能还没进索引——此时放行避免历史边被误判丢。手动拖线两端必在。
  if (!src || !tgt) return allowMissingNodes ? { ok: true, canonical, reason: 'ok' as const } : fail('missing-node')

  /*
   * 端口声明优先按**节点自己**取（可视化节点这类把输出口交给节点 data 决定的类型）；
   * 没有提供节点级查询时退回按类型取 —— 两种取法都走同一个 resolve，老类型行为不变。
   */
  const srcConn = ctx.getNodeConn?.(src.id) ?? ctx.getTypeConn(src.type)
  const tgtConn = ctx.getNodeConn?.(tgt.id) ?? ctx.getTypeConn(tgt.type)

  // 输出/输入端口能力：type 声明 outputs 存在且非空才算有 source 口；未声明默认都有（BaseNode 人人带 source+target）
  // P0-6 多端口：端口能力与目标口解析统一走 resolve* —— 按 canonical 后的端口名解析
  // （反向连接的端口随 canonical 一起换边）；自定义 handle 必须精确命中声明端口（否则 no-source-port/no-target-port）。
  const srcOutputDef = resolveSourceOutputPort(srcConn, canonical.sourceHandle)
  const inputDef = resolveTargetInputPort(tgtConn, canonical.targetHandle)
  // 未声明 outputs/inputs 或声明非空 → 有口（旧语义）；声明非空时自定义 handle 需命中（srcOutputDef/inputDef 已解析）
  const hasSourcePort = !srcConn?.outputs || srcConn.outputs.length > 0
  if (!hasSourcePort) return fail('no-source-port')
  const hasTargetPort = !tgtConn?.inputs || tgtConn.inputs.length > 0
  if (!hasTargetPort) return fail('no-target-port')
  // 自定义 handle 精确匹配失败（类型声明了端口但 handle 不在其中）→ 该端口不存在
  if (canonical.sourceHandle !== undefined && srcConn?.outputs && srcConn.outputs.length > 0 && !srcOutputDef) return fail('no-source-port')
  if (canonical.targetHandle !== undefined && tgtConn?.inputs && tgtConn.inputs.length > 0 && !inputDef) return fail('no-target-port')
  if (inputDef?.accepts && inputDef.accepts.length > 0 && !inputDef.accepts.includes(src.type)) {
    return fail('type-not-accepted')
  }
  // 声明式内容类型：源输出口产 contentType，目标输入口声明 acceptsTypes → 源产出必须 ∈ 它。
  // 只在双方都有内容类型声明时启用（source 无产出类型声明 → 视为不受内容类型约束）。
  const srcContent = srcOutputDef?.contentType
  if (
    srcContent &&
    inputDef?.acceptsTypes &&
    inputDef.acceptsTypes.length > 0 &&
    !inputDef.acceptsTypes.includes(srcContent)
  ) {
    return fail('type-not-accepted')
  }

  // 环检测
  if (wouldCreateCycle(canonical.source, canonical.target, ctx.edges)) return fail('cycle')

  // 去重：同一条 canonical 连接只允许一条
  if (findDuplicate(canonical, ctx.edges)) return fail('duplicate')

  // 目标输入端口容量。
  //
  // 语义（用户拍板，别再改回去）：
  // - **不声明 capacity = 不限条数**（旧实现把"不声明"当 1 用，于是 image/text 这些本该接多个
  //   上游的节点接不了第二条 —— 用户实测报的"图片输入端口分明可以添加多条连接线"就是它）；
  // - 声明了 capacity 且满额 → **默认挤老边**：这里放行，由渲染层在 commit 时挤掉最老一条
  //   （见 CanvasHost 的 evictOldestIncoming）。内核只做纯校验，不碰"删哪条"的决策；
  // - 只有显式 evictOnFull:false 才满额直接拒（limit-reached）。
  //
  // 为什么不在这里 return 一个 willEvict 标记：调用方(CanvasHost.commitEdge)本来就要先校验再落边，
  // 它落边时顺手挤出即可；内核多吐一个标记反而要多一条状态路径。
  if (inputDef) {
    const cap = inputDef.capacity
    const capacity = cap && cap > 0 ? cap : undefined
    if (capacity !== undefined) {
      // 本次连接实际占用的输入口名：具名 handle 用它；默认 handle（含缺省）用 resolveTargetInputPort
      // 落到的口的 port（缺省口可能为 undefined = 传统默认 target 口）。
      // 容量只统计"连到同一口"的现有边（C-1：纯具名多口类型各口容量独立，互不挤占）。
      // 传统默认口(无具名)归一为 "target"；具名声明的 "target" 与"默认 target 口"是**同一个口**。
      const effectivePort = inputDef.port ?? 'target'
      const intoInput = ctx.edges.filter((e) => {
        if (isTransient(e)) return false
        const ep = getCanonicalEndpoints(e)
        if (!ep || ep.target !== canonical.target) return false
        // 现有边落到目标的口：按 canonical 后的端口名（反接边也能正确归位），
        // 默认 handle 解析回类型声明的默认输入口（多口类型里缺省落第一个口）。
        const edgePort = resolveTargetInputPort(tgtConn, ep.targetHandle)?.port ?? 'target'
        return edgePort === effectivePort
      }).length
      const full = intoInput >= capacity
      // 满额且明确要求"不挤" → 才拒。缺省 evictOnFull = true（挤老边，放行）。
      if (full && inputDef.evictOnFull === false) return fail('limit-reached')
    }
  }

  return { ok: true, canonical, reason: 'ok' }
}

/**
 * 解析目标节点的"目标输入口"定义（P0-6 多端口：不再只认第一个/默认口）。
 * - targetHandle 缺省/null/'target' → 返回默认输入口（port 缺省或 'target' 的条目；多个时取第一个，兼容旧语义）；
 * - targetHandle 为自定义名 → 在 inputs 里按 port===targetHandle 精确匹配；
 * - 未命中 → undefined（调用方按 bad-orientation/no-target-port 拒绝）。
 * 未声明 inputs → undefined。
 */
export function resolveTargetInputPort(
  typeConn: NodeConnectionDef | undefined,
  targetHandle: string | null | undefined,
): PortDef | undefined {
  const inputs = typeConn?.inputs
  if (!inputs || inputs.length === 0) return undefined
  if (targetHandle && targetHandle !== 'target') {
    return inputs.find((i) => i.port === targetHandle)
  }
  // 默认口：优先未命名/名为 target 的口；纯具名多端口类型则退回第一个口（默认接第一个输入口）
  return inputs.find((i) => !i.port || i.port === 'target') ?? inputs[0]
}

/**
 * 解析源节点的"源输出口"定义（P0-6 多端口，与 resolveTargetInputPort 对称）。
 * - sourceHandle 缺省/null/'source' → 默认输出口（port 缺省或 'source'）；
 * - 自定义名 → 按 port===sourceHandle 精确匹配；未命中 → undefined。
 * 未声明 outputs → undefined。
 */
export function resolveSourceOutputPort(
  typeConn: NodeConnectionDef | undefined,
  sourceHandle: string | null | undefined,
): PortDef | undefined {
  const outputs = typeConn?.outputs
  if (!outputs || outputs.length === 0) return undefined
  if (sourceHandle && sourceHandle !== 'source') {
    return outputs.find((o) => o.port === sourceHandle)
  }
  // 默认口：优先未命名/名为 source 的口；纯具名多端口类型则退回第一个口
  return outputs.find((o) => !o.port || o.port === 'source') ?? outputs[0]
}

/** 便捷：从 nodeStore 的类型定义反查连接声明（无 inputs/outputs 返回 undefined） */
export function typeConnectionDef(def: { inputs?: PortDef[]; outputs?: PortDef[] } | undefined): NodeConnectionDef | undefined {
  if (!def) return undefined
  return def.inputs || def.outputs ? { inputs: def.inputs, outputs: def.outputs } : undefined
}

/**
 * 从**节点自己的 data** 反查连接声明（支持 CanvasNodeType.outputsFromData）。
 *
 * 为什么单独一支：「输出口由节点数据决定」这件事有三个消费方 —— 数据层建边/校验、
 * 渲染层画端口、右键菜单筛可连类型。三处各写一遍必然漂移（同一个节点一边显示有口、
 * 一边拒连），所以判定只在这里写一次。
 *
 * 语义：
 * - 类型声明了 outputsFromData → 用它算；返回空 = 这个节点**没有输出口**（右侧不画口、不许连出）。
 *   算出来的口**不受静态 outputs 影响**（静态那份被完全接管）。
 * - 没声明 → 老语义（静态 inputs/outputs；都未声明 = 人人可连，返回 undefined）。
 */
export function nodeConnectionDef(
  def:
    | {
        inputs?: PortDef[]
        outputs?: PortDef[]
        outputsFromData?: (data: Record<string, unknown>) => PortDef[] | undefined
      }
    | undefined,
  data: Record<string, unknown> | undefined,
): NodeConnectionDef | undefined {
  if (!def) return undefined
  if (!def.outputsFromData) return typeConnectionDef(def)
  let outputs: PortDef[] | undefined
  try {
    outputs = def.outputsFromData(data ?? {}) ?? []
  } catch {
    // 作者写的取值函数抛了：当作「没有输出口」，而不是让整张画布的连线崩掉
    outputs = []
  }
  return { inputs: def.inputs, outputs: Array.isArray(outputs) ? outputs : [] }
}

/** 带 id 的边（"挤出哪条"的决策必须有 id 才能落地） */
export interface EvictableEdge extends ExistingEdge {
  id: string
}

/** 解析目标输入口定义：具名 handle 精确匹配；默认 handle → 默认口（缺省取第一个） */
function resolveInputDefForEvict(
  typeConn: NodeConnectionDef | undefined,
  targetHandle: string | null | undefined,
): PortDef | undefined {
  const inputs = typeConn?.inputs
  if (!inputs || inputs.length === 0) return undefined
  if (targetHandle && targetHandle !== 'target') return inputs.find((i) => i.port === targetHandle)
  return inputs.find((i) => !i.port || i.port === 'target') ?? inputs[0]
}

/**
 * 满额挤出决策（纯函数）：为新边腾位该挤掉哪一条入边。
 *
 * 语义（与 validateConnection 的容量段严格对齐，**唯一的实现**，别在别处再抄一份）：
 * - 目标输入口**没声明 capacity** = 不限条数 → 永远不用挤，返回 null；
 * - 声明了 capacity 且**没满** → 不用挤；
 * - 满了：evictOnFull !== false（缺省就是挤）→ 返回最老一条入边的 id（FIFO，按 edges 数组序）；
 *   evictOnFull === false → 返回 null（由校验直接拒，轮不到这里）；
 * - 只统计"同一个输入口"的入边（纯具名多口类型各口容量独立，互不挤占）。
 *
 * 为什么抽成共享函数：这条决策以前在 canvas-render 的 CanvasHost 里有一份、
 * 插件里还各写了一份（image-compare 甚至专门声明"上限+1 缓冲位"来绕开内核）。
 * 判定分散 = 行为漂移，这正是"同一条边拖过去能连、框选批量连却被拒"的根因。
 */
export function pickOverflowEvict(input: {
  typeConn: NodeConnectionDef | undefined
  edges: ReadonlyArray<EvictableEdge>
  target: string
  targetHandle?: string | null
}): string | null {
  const inputDef = resolveInputDefForEvict(input.typeConn, input.targetHandle)
  if (!inputDef) return null
  // 明确要求"不挤"的口不在这里处理（validateConnection 会直接拒）
  if (inputDef.evictOnFull === false) return null
  const capacity = inputDef.capacity
  if (!capacity || capacity <= 0) return null
  // 传统默认口(无具名)归一为 "target"；具名声明的 "target" 与"默认 target 口"是**同一个口**。
  // 真实拖拽建出的边 targetHandle 是 null（edgeStore 不存默认 handle）→ 归一为 "target"。
  const effectivePort = inputDef.port ?? 'target'
  const incoming = input.edges.filter(
    (e) =>
      !isTransient(e) &&
      e.target === input.target &&
      (resolveInputDefForEvict(input.typeConn, e.targetHandle)?.port ?? 'target') === effectivePort,
  )
  if (incoming.length < capacity) return null
  return incoming[0]?.id ?? null
}





