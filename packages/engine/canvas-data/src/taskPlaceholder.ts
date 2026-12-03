/**
 * taskPlaceholder —— 「生成类操作」的**统一起手式**（用户口径 2026-12-03）。
 *
 * 所有要等后台出结果的按钮（视频裁剪 / 剪辑 / 提取音频 / 图片处理 / 将来的生成）
 * 都按同一顺序走：
 *
 *   点确认 → 立刻在画布上建一个**占位节点** + 一条从源节点过来的连线
 *         → 占位节点写 `runState: running`（全局加载层据此显示进度）
 *         → 后台完成后把结果资源写进**同一个**节点，进度换 done。
 *
 * 为什么收成一处：以前每个插件各写一份“建节点 + 连线 + 写 runState”，
 * 落点、连不上时的回滚、失败态文案都容易漂；统一后新增一类生成只改“写结果”那一步。
 *
 * 本文件不依赖 Vue，也不认识任何具体插件：只需要注入最小的一对能力（读图 / 事务）。
 */

/** 建占位节点最少的文档能力（GraphDocument 的子集） */
export interface PlaceholderDoc {
  /** 节点类型是否已注册（别的插件没装就不建孤儿节点） */
  hasType?(type: string): boolean
  /** 读节点（取落点参考与障碍物） */
  getNode(id: string): GridNode | undefined
  getNodes(): GridNode[]
  /** 类型默认尺寸（落点用；拿不到按 fallback） */
  defaultSizeOf?(type: string): { w: number; h: number } | undefined
  transaction<T>(reason: string, fn: (tx: PlaceholderTx) => T): T
}

export interface GridNode {
  id: string
  type: string
  position: { x: number; y: number }
  size?: { w: number; h: number }
  data?: Record<string, unknown>
}

export interface PlaceholderTx {
  createNode(type: string, position: { x: number; y: number }, data?: Record<string, unknown>): string
  updateNode(id: string, patch: { size?: { w: number; h: number }; data?: Record<string, unknown> }): void
  connectEdge(input: { source: string; target: string; sourceHandle?: string; targetHandle?: string }): { status: string }
  removeNodes(ids: string[]): number
}

/** 在源节点右侧 / 下方找一个不压住其它节点的落点（与媒体插件同一个纯算法） */
export interface PlaceOptions {
  /** 新节点外框 */
  size: { w: number; h: number }
  /** 源节点 */
  source: { id: string; x: number; y: number; w: number; h: number }
  /** 画布上现有节点（避让用） */
  obstacles: Array<{ id: string; x: number; y: number; w: number; h: number }>
  /** 与源节点的间距 */
  gap?: number
  /** 视野边距 */
  margin?: number
}

export function placeAdjacent(opts: PlaceOptions): { x: number; y: number } {
  const gap = opts.gap ?? 64
  const margin = opts.margin ?? 32
  const { source, size } = opts
  const candidates: Array<{ x: number; y: number }> = [
    { x: source.x + source.w + gap, y: source.y },
    { x: source.x, y: source.y + source.h + gap },
    { x: source.x + source.w + gap, y: source.y + source.h + gap },
  ]
  const overlaps = (p: { x: number; y: number }): boolean =>
    opts.obstacles.some(
      (o) =>
        o.id !== source.id &&
        p.x < o.x + o.w + margin &&
        o.x < p.x + size.w + margin &&
        p.y < o.y + o.h + margin &&
        o.y < p.y + size.h + margin,
    )
  for (const c of candidates) if (!overlaps(c)) return c
  // 都挤：在右侧继续往下摞
  let y = source.y
  for (let i = 0; i < 200; i += 1) {
    const p = { x: source.x + source.w + gap, y }
    if (!overlaps(p)) return p
    y += size.h + gap
  }
  return { x: source.x + source.w + gap, y: source.y }
}

export interface PlaceholderRequest {
  /** 新节点类型（video / audio / image / ui …） */
  type: string
  /** 源节点 id（连线从它出来） */
  sourceId: string
  /** 占位节点 data（至少 label 与 runState） */
  data: Record<string, unknown>
  /** 落点用尺寸；不给就用类型默认尺寸 */
  size?: { w: number; h: number }
  /** 事务原因（进历史时显示用） */
  reason: string
  /** 与源节点的间距 */
  gap?: number
}

export interface PlaceholderResult {
  nodeId: string
  /** 本次事务的尺寸（调用方可据此写节点 size） */
  size: { w: number; h: number }
}

/**
 * 建一个带加载态的占位节点，并从源节点连一条线过去。
 *
 * 连不上（类型不接受 / 容量满）时**把新节点一并删掉**：这个起手式承诺的是「节点 + 连线」，
 * 留一个连不上的空节点只会让人以为操作成功了。
 *
 * @returns 成功给节点 id；源节点不存在 / 类型没装 / 建节点失败 → null
 */
export function createTaskPlaceholder(doc: PlaceholderDoc, req: PlaceholderRequest): PlaceholderResult | null {
  if (doc.hasType && !doc.hasType(req.type)) return null
  const source = doc.getNode(req.sourceId)
  if (!source) return null
  const fallback = req.size ?? doc.defaultSizeOf?.(req.type) ?? { w: 320, h: 180 }
  const nodes = doc.getNodes()
  const rectOf = (n: GridNode) => ({
    id: n.id,
    x: n.position.x,
    y: n.position.y,
    w: n.size?.w ?? fallback.w,
    h: n.size?.h ?? fallback.h,
  })
  const position = placeAdjacent({
    size: fallback,
    source: rectOf(source),
    obstacles: nodes.map(rectOf),
    ...(req.gap !== undefined ? { gap: req.gap } : {}),
  })
  try {
    return doc.transaction(req.reason, (tx) => {
      const created = tx.createNode(req.type, position, req.data)
      tx.updateNode(created, { size: fallback })
      const edge = tx.connectEdge({ source: req.sourceId, target: created, sourceHandle: 'source', targetHandle: 'target' })
      if (edge.status === 'rejected') {
        tx.removeNodes([created])
        return null
      }
      return { nodeId: created, size: fallback }
    })
  } catch {
    return null
  }
}

/**
 * 「正在做」这一帧的 runState（全局加载层认出 running 就画进度）。
 * 只写必要字段：文案由调用方给，其余交给各插件的显示口径。
 */
export function runningRunState(message: string, label = '生成中'): Record<string, unknown> {
  /* local: 没有后台任务号，轮询器据此跳过对账（见 jobsWatcher） */
  return { status: 'running', label, message, startedAt: Date.now(), local: true }
}

/** 失败态：节点保留，原因写清楚（加载层据此显示红色卡片） */
export function failedRunState(reason: string, hint?: string): Record<string, unknown> {
  return {
    status: 'error',
    label: '处理失败',
    message: reason,
    reason,
    ...(hint ? { hint } : {}),
  }
}

/** 完成态：写进节点后由加载层切回正常画面 */
export function doneRunState(progress = 100): Record<string, unknown> {
  return { status: 'done', progress, message: '已完成' }
}

/**
 * 上传的两个阶段（用户口径 2026-12-03）。
 *
 * 以前“上传”被当成一件事，进度只在第二步（加载资源地址）出现，第一步发字节时界面毫无反应。
 * 现在明确分开：
 *   ① uploading：文件字节正在发给后台（这一步最慢，必须有反馈）；
 *   ② loading：后台已给地址，浏览器正在读它（宽高/时长/波形）。
 */
export type UploadPhase = 'uploading' | 'loading'

/** 上传阶段的 runState（全局加载层照着画，不需要各插件自己写文案） */
export function uploadRunState(phase: UploadPhase, fileName?: string, progress?: number): Record<string, unknown> {
  const name = fileName ? '「' + fileName + '」' : ''
  if (phase === 'uploading') {
    return {
      status: 'running',
      local: true,
      /*
       * soft：本地上传的"轻量加载"。文件本身已经能显示（调用方把它写进 data.url），
       * 壳看到 soft 就只在右上角画一个小胶囊，不整块盖住画面（用户 2026-12-04）。
       */
      soft: true,
      uploadPhase: phase,
      label: '上传中',
      message: name + '正在上传到画布资源库…',
      ...(typeof progress === 'number' && Number.isFinite(progress)
        ? { value: Math.max(0, Math.min(100, Math.round(progress))), suffix: '%' }
        : {}),
      startedAt: Date.now(),
    }
  }
  return {
    status: 'running',
    local: true,
    soft: true,
    uploadPhase: phase,
    label: '加载中',
    message: name + '正在读取媒体信息…',
    startedAt: Date.now(),
  }
}

/**
 * 把上传的「进度 / 阶段」写进节点的运行态（落盘、不进撤销栈）。
 * 失败时调用方应写 `failedRunState`，这里只处理进行中。
 */
export interface UploadProgressPort {
  writeRuntime?(nodeId: string, data: Record<string, unknown>): void
}

export function reportUploadProgress(
  port: UploadProgressPort | undefined,
  nodeId: string,
  phase: UploadPhase,
  fileName?: string,
  progress?: number,
): void {
  try {
    port?.writeRuntime?.(nodeId, { runState: uploadRunState(phase, fileName, progress) })
  } catch {
    /* 节点可能已被删：进度没有落点，静默 */
  }
}
