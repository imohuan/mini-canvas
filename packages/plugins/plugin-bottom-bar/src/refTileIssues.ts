/**
 * 参考卡片的「为什么不能用」判定（纯函数，零 DOM，可单测）。
 *
 * 用户口径（2026-12-03）：光把卡片标红不够，鼠标停上去要有一句人话
 * 说清是哪一条规则没过 —— 是模型不吃这种素材，还是这类连多了。
 *
 * 两种问题文案不一样：
 * 1. 类型不收：当前模型不支持视频输入；
 * 2. 数量超了：视频最多 3 段，现在连了 5 段（只标多出来的那几段）。
 */
import { mediaLabel } from './slotKinds'

export interface IssueTileLike {
  key: string
  kind?: string | null
  pending?: boolean
  invalid?: boolean
}

export interface IssueContext {
  /** 当前模型收哪些素材；省略 = 不限制 */
  accepts?: readonly string[]
  /** 各类素材的上限；没写 = 不限制 */
  maxRefs?: Readonly<Record<string, number>>
  /** 这一行全部卡片（用来数同类有几张） */
  tiles: ReadonlyArray<IssueTileLike>
}

export interface TileIssue {
  /** error = 直接发不出去；warn = 多出来的，会被告知用不上 */
  level: 'error' | 'warn'
  text: string
}

/** 素材 kind 转中文名；未知类型兜底成「素材」 */
function labelOf(kind: string | null | undefined): string {
  if (kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'text') return mediaLabel(kind)
  return '素材'
}

/** 中文名后面的量词：图片论张，其余论段（说「3 张图」「2 段视频」才像人话） */
function unitOf(kind: string | null | undefined): string {
  return kind === 'image' ? '张' : '段'
}

/**
 * 某张卡片当前有什么问题；没有就返回 null。
 *
 * 判定顺序有意义：类型不收优先说 —— 数量再对，模型不吃也没用。
 */
export function refTileIssue(tile: IssueTileLike, ctx: IssueContext): TileIssue | null {
  if (!tile || tile.pending || tile.invalid) return null
  const kind = typeof tile.kind === 'string' ? tile.kind : ''
  if (!kind) return null

  const accepts = ctx.accepts
  if (accepts && accepts.length > 0 && !accepts.includes(kind)) {
    return { level: 'error', text: '当前模型不支持' + labelOf(kind) + '输入，移除后才能发送' }
  }

  const max = Number(ctx.maxRefs?.[kind])
  if (!Number.isFinite(max) || max <= 0) return null

  /*
   * 只标「多出来的」那几段：同类按出现顺序编号，第 max+1 段起算超。
   * 否则用户看到 5 段全红，不知道该删哪几段。
   */
  let seen = 0
  for (const one of ctx.tiles) {
    if (!one || one.pending || one.invalid) continue
    if (one.kind !== kind) continue
    seen += 1
    if (one.key === tile.key) {
      if (seen <= max) return null
      const total = ctx.tiles.filter((t) => t && !t.pending && !t.invalid && t.kind === kind).length
      const unit = unitOf(kind)
      return {
        level: 'warn',
        text: labelOf(kind) + '最多 ' + max + ' ' + unit + '，现在连了 ' + total + ' ' + unit + '，多出来的用不上',
      }
    }
  }
  return null
}

/** 整行所有有问题的卡片（给底栏警告图标、发送禁用用） */
export function refTileIssues(
  tiles: ReadonlyArray<IssueTileLike>,
  ctx: Omit<IssueContext, 'tiles'> & { tiles?: ReadonlyArray<IssueTileLike> },
): Array<TileIssue & { key: string }> {
  const list = ctx.tiles ?? tiles
  const full: IssueContext = { ...ctx, tiles: list }
  const out: Array<TileIssue & { key: string }> = []
  for (const tile of list) {
    const issue = refTileIssue(tile, full)
    if (issue) out.push({ key: tile.key, ...issue })
  }
  return out
}

/** 把整行的问题汇总成一句（底栏警告图标 hover 用） */
export function summarizeIssues(issues: ReadonlyArray<TileIssue>): string {
  if (issues.length === 0) return ''
  const errors = issues.filter((i) => i.level === 'error')
  const warns = issues.filter((i) => i.level === 'warn')
  const head = errors.length > 0 ? errors : warns
  if (head.length === 0) return ''
  /* 只说同类还有几处：混进来的 warn 和 error 不是一回事，数在一起会让人以为都发不出去 */
  return head[0].text + (head.length > 1 ? '（还有 ' + (head.length - 1) + ' 处）' : '')
}
