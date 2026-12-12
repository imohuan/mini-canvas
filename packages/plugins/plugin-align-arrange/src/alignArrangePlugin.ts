/**
 * plugin-align-arrange —— 选中节点对齐/等距排列（独立插件，v2 API）。
 *
 * 复刻老版 canvas-core/src/plugins/align-arrange，但遵循 v2 铁律：
 * - 不直碰 VueFlow/宿主内部：数据经 ctx.get('doc')，选中经 ctx.selection，尺寸经 ctx.view
 *   （宿主恒在注入），写回 doc.updateNodes 一次原子（历史 + 提交落盘由唯一写入口负责）。
 * - 快捷键用命令 keys（渲染层 CanvasHost 统一分发），不自绑 window。
 * - 纯算法在 arrangeEngine.ts，可独立单测。
 *
 * 命令：
 * - align-arrange:align-left / align-right / align-top / align-bottom —— 边缘对齐
 * - align-arrange:distribute-h / align-arrange:distribute-v —— 等距分布
 * - align-arrange:compact-arrowleft/right/up/down —— 老版核心：沿方向紧凑推挤排列（Ctrl+方向键）
 */
import type { ConfigSchema, Context, InferConfig, PluginModule } from '@plume-canvas/plugin-sdk'
import type { DocService, SelectionService, CanvasNode } from '@plume-canvas/canvas-data'
import {
  alignNodes,
  distributeNodes,
  type AlignDirection,
  type ArrangeRect,
  type DistributeAxis,
} from './arrangeEngine'
import { computeCompactArrange, type CompactDirection, type CompactRect, type CompactSpacing } from './compactArrange'

export const name = 'align-arrange'
export const inject = ['doc', 'selection'] as string[]

/** 默认尺寸回退：nodeLayout 缺失时的兜底（与老版 200x100 默认一致，实际以 nodeLayout 为准） */
const FALLBACK_W = 200
const FALLBACK_H = 100
/** 紧凑排列间距兜底（老版 DEFAULT_CONFIG.gap = 20；面板改过则以面板值为准） */
const DEFAULT_COMPACT_GAP = 20
/**
 * 标题条占位高度兜底。
 *
 * 13px 字号 + 约 15px 行高 ≈ 16px，再加 theme-canvas 的 titleOffset 12 ≈ 28。
 * 取 24 会少算一截、标题仍可能贴住（独立复查指出），故与自动布局的默认值统一为 28。
 * 面板可调；标题字号/偏移改过时在这里对齐即可。
 */
const DEFAULT_TITLE_HEIGHT = 28

/**
 * Config schema（标量字段登记 ⚙ 设置面板；group 用 `一级/二级` 分层）。
 *
 * 分组（用户反馈）：本插件的间距项与 plugin-auto-layout 同住「布局/自动布局方向」这一格，
 * 不再单独立一个「方向键排列」二级页签；靠 label/description 点明各自是 Ctrl+方向键还是 Ctrl/Cmd+L。
 *
 * 间距分 X / Y 两轴：紧凑排列是沿一个方向推挤，左右排列沿 X 轴推开、上下排列沿 Y 轴推开，
 * 两个方向需要的间隙各调各的（此前共用一个值，用户反馈要拆开）。
 *
 * 注意：settings 的 key 是**全局平面命名**（跨插件同名会被先声明者占位丢弃），故本插件 key 一律加
 * `alignArrange` 前缀，避免与 auto-layout 的 direction/debug 等撞名（内核会跳过重复声明的 key）。
 */
export const Config = {
  alignArrangeGapX: {
    type: 'number',
    default: DEFAULT_COMPACT_GAP,
    min: 0,
    max: 100,
    step: 1,
    label: '水平间距（左右排列）',
    group: '布局/自动布局方向',
    description:
      '【Ctrl+← / Ctrl+→】左右推挤排列时，节点之间沿 X 轴保留的间隙（px）。调大左右排开得更松。' +
      '（与「自动布局间距」无关：那个管 Ctrl/Cmd+L 的整体布局，这个只管方向键推挤。）',
  },
  alignArrangeGapY: {
    type: 'number',
    default: DEFAULT_COMPACT_GAP,
    min: 0,
    max: 100,
    step: 1,
    label: '垂直间距（上下排列）',
    group: '布局/自动布局方向',
    description: '【Ctrl+↑ / Ctrl+↓】上下推挤排列时，节点之间沿 Y 轴保留的间隙（px）。调大上下排开得更松。',
  },
  alignArrangeTitleHeight: {
    type: 'number',
    default: DEFAULT_TITLE_HEIGHT,
    min: 0,
    max: 80,
    step: 1,
    label: '节点标题占位高度（上下排列）',
    group: '布局/自动布局方向',
    description:
      '【Ctrl+↑ / Ctrl+↓】上下推挤时，把节点标题条的高度也算进占位，避免排完两张卡片的标题互相压住。' +
      '0 = 只按卡片排（与旧行为一致）。',
  },
  alignArrangeIncludeTitle: {
    type: 'boolean',
    default: true,
    label: '间距计入节点标题高度',
    group: '布局/自动布局方向',
    description:
      '【Ctrl+↑ / Ctrl+↓】打开时上下排列会把节点标题的高度也算进去（两张卡片之间留出标题的位置，' +
      '标题不会互相压住）；关闭时只按卡片排，与旧行为一致。',
  },
  alignArrangeDebug: {
    type: 'boolean',
    default: false,
    label: '方向键排列诊断日志',
    group: '布局/诊断',
    description:
      '打开后，每次对齐/等距/Ctrl+方向键紧凑排列会在控制台打印参与节点与结果，便于排查是否符合预期（区别于自动布局的诊断日志）。',
  },
} satisfies ConfigSchema

export type AlignArrangeConfigFromSchema = InferConfig<typeof Config>

export function apply(ctx: Context, rawConfig?: Partial<AlignArrangeConfigFromSchema>) {
  const doc = ctx.get('doc')
  const selection = ctx.get('selection')
  // 几何与视口统一由 view 服务给出。
  const layout = ctx.tryGet('view')
  /** 节点几何唯一读写口（尺寸只存 node.size）；没装该服务的极简宿主才退回 view */
  const geometry = ctx.tryGet<{
    get(id: string): { w: number; h: number } | null
    getRect(id: string): { x: number; y: number; w: number; h: number } | null
  }>('nodeGeometry')

  // ⚙ 设置面板单一数据源（内置恒在）。每次执行命令**实时**读它 —— 面板改过立刻生效，
  // 不能把 apply 时的 config 冻结成闭包常量（那样改了间距/日志开关都不生效）。
  const settings = ctx.tryGet('settings')
  const readSetting = <T extends string | number | boolean>(key: string, fallback: T): T => {
    const v = settings?.get(key)
    return (v === undefined || v === null ? fallback : v) as T
  }
  /** 当前紧凑排列间距（按轴；面板现值优先，未改回落 schema 默认） */
  function compactSpacing(): CompactSpacing {
    return {
      x: readSetting('alignArrangeGapX', DEFAULT_COMPACT_GAP),
      y: readSetting('alignArrangeGapY', DEFAULT_COMPACT_GAP),
    }
  }
  /** 当前诊断开关 */
  function debugOn(): boolean {
    return readSetting('alignArrangeDebug', rawConfig?.alignArrangeDebug ?? false)
  }

  /**
   * 节点标题条占用的竖直高度（上下推挤时补进占位）。
   *
   * 开关关闭 → 0（只按卡片排，与旧行为一致）；打开 → 面板里的高度（默认 24：13px 标题 + 12px 偏移）。
   * 与 theme-canvas 的 titleOffset 口径一致，标题字号/偏移改过时在这里对齐即可。
   */
  function titleOccupancy(): number {
    const on = readSetting('alignArrangeIncludeTitle', rawConfig?.alignArrangeIncludeTitle ?? true)
    if (on !== true) return 0
    const v = readSetting('alignArrangeTitleHeight', DEFAULT_TITLE_HEIGHT)
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
  }

  /** 取节点矩形：位置用 node.position（相对坐标，与 updateNodes 写入一致）；尺寸走 nodeLayout 实测/声明/默认。 */
  function toRect(n: CanvasNode): ArrangeRect {
    const rect = geometry?.getRect(n.id)
    if (rect && rect.w > 0 && rect.h > 0) {
      return { id: n.id, x: rect.x, y: rect.y, w: rect.w, h: rect.h }
    }
    const dim = layout?.nodeSize(n.id)
    const w = dim?.w ?? n.size?.w ?? FALLBACK_W
    const h = dim?.h ?? n.size?.h ?? FALLBACK_H
    return { id: n.id, x: n.position.x, y: n.position.y, w, h }
  }

  /** 选中节点矩形数组（不足 2 个返回空） */
  function selectedRects(): ArrangeRect[] {
    const ids = [...selection.ids]
    if (ids.length < 2) return []
    const rects: ArrangeRect[] = []
    for (const id of ids) {
      const n = doc.getNode(id)
      if (n) rects.push(toRect(n))
    }
    return rects
  }

  /** 原子执行：算目标位置 → withRecord 包一次 → updateNodes 批量写回。 */
  function applyResult(result: Map<string, { x: number; y: number }>): void {
    if (result.size === 0) return
   const entries = [...result.entries()].map(([id, pos]) => ({ id, patch: { position: pos } }))
    doc.updateNodes(entries)
  }

  function runAlign(dir: AlignDirection): void {
    const rects = selectedRects()
    if (rects.length < 2) return
    const result = alignNodes(rects, dir)
    if (debugOn()) {
      // eslint-disable-next-line no-console
      console.log(`[align-arrange] 对齐 ${dir}`, {
        selected: rects.map((r) => ({ id: r.id, x: r.x, y: r.y, w: r.w, h: r.h })),
        moved: [...result.entries()].map(([id, pos]) => ({ id, ...pos })),
      })
    }
    applyResult(result)
  }

  function runDistribute(axis: DistributeAxis): void {
    const rects = selectedRects()
    if (rects.length < 3) return
    const result = distributeNodes(rects, axis)
    if (debugOn()) {
      // eslint-disable-next-line no-console
      console.log(`[align-arrange] 等距分布 ${axis}`, {
        selected: rects.map((r) => ({ id: r.id, x: r.x, y: r.y, w: r.w, h: r.h })),
        moved: [...result.entries()].map(([id, pos]) => ({ id, ...pos })),
      })
    }
    applyResult(result)
  }

  function runCompact(direction: CompactDirection): void {
    const horizontal = direction === 'ArrowLeft' || direction === 'ArrowRight'
    /**
     * 竖直推挤时把**标题条高度**算进占位（用户 2026-11-13 报：Ctrl+方向键排列后节点还是挨在一起）。
     *
     * 标题条浮在卡片上缘之外，nodeLayout 只量卡片；只按卡片排，相邻两张卡片的标题会互相压住，
     * 肉眼看就是「间距没生效」。算进占位后，卡片之间的空隙才是设置里那个值。
     * 横向推挤不受影响（标题只在竖直方向占位），所以只在上下排列时加。
     */
    const titleH = horizontal ? 0 : titleOccupancy()
    /**
     * 标题条画在卡片**上缘之外**，所以占位矩形是「上边多出 titleH、下边与卡片齐平」：
     * y 上移 titleH、h 加 titleH。两个方向都要成对做 —— 只加 h 不减 y 会让占位向下多出一截，
     * 首节点又被算法原样保留，写回再减 titleH 就成了**每次上移 titleH 的持续漂移**
     * （独立复查抓到的严重问题）。
     */
    const rects: CompactRect[] = selectedRects().map((r) => ({
      ...r,
      y: r.y - titleH,
      h: r.h + titleH,
    }))
    if (rects.length < 2) return
    const spacing = compactSpacing()
    const result = computeCompactArrange(rects, direction, spacing)
    if (debugOn()) {
      // 本次实际生效的那一轴（左右排列取 x、上下排列取 y），日志里标清楚便于排查
      const horizontal = direction === 'ArrowLeft' || direction === 'ArrowRight'
      const gap = horizontal ? spacing.x : spacing.y
      // eslint-disable-next-line no-console
      console.log(`[align-arrange] 紧凑排列 ${direction} gap=${gap}(${horizontal ? 'x' : 'y'})`, {
        selected: rects.map((r) => ({ id: r.id, x: r.x, y: r.y, w: r.w, h: r.h })),
        moved: [...result.entries()].map(([id, pos]) => ({ id, ...pos })),
      })
    }
    /** 写回的是**卡片左上角**：占位顶边比卡片顶边高 titleH，所以 y 加回去（与上面的上移配对抵消）。 */
    const positions = new Map<string, { x: number; y: number }>()
    for (const [id, pos] of result) positions.set(id, { x: pos.x, y: pos.y + titleH })
    applyResult(positions)
  }

  ctx.commands.register({
    id: 'align-arrange:align-left',
    title: '左对齐',
    keys: ['mod+shift+arrowleft'],
    group: 'align-arrange',
    order: 10,
    run: () => runAlign('left'),
  })
  ctx.commands.register({
    id: 'align-arrange:align-right',
    title: '右对齐',
    keys: ['mod+shift+arrowright'],
    group: 'align-arrange',
    order: 11,
    run: () => runAlign('right'),
  })
  ctx.commands.register({
    id: 'align-arrange:align-top',
    title: '顶对齐',
    keys: ['mod+shift+arrowup'],
    group: 'align-arrange',
    order: 12,
    run: () => runAlign('top'),
  })
  ctx.commands.register({
    id: 'align-arrange:align-bottom',
    title: '底对齐',
    keys: ['mod+shift+arrowdown'],
    group: 'align-arrange',
    order: 13,
    run: () => runAlign('bottom'),
  })
  ctx.commands.register({
    id: 'align-arrange:distribute-h',
    title: '水平等距分布',
    group: 'align-arrange',
    order: 20,
    run: () => runDistribute('h'),
  })
  ctx.commands.register({
    id: 'align-arrange:distribute-v',
    title: '垂直等距分布',
    group: 'align-arrange',
    order: 21,
    run: () => runDistribute('v'),
  })
  ctx.commands.register({
    id: 'align-arrange:compact-arrowleft',
    title: '向左紧凑排列',
    keys: ['ctrl+arrowleft'],
    group: 'align-arrange',
    order: 30,
    /**
     * 选中不足 2 个时**让位**（不是吃掉这个键）：findCommandByKeys 见到 when 不满足会跳过本命令，
     * 交给同键的其它命令 / 平台原生行为。少选时按 Ctrl+方向键应当什么都不发生，
     * 而不是命令被命中、execute 里再悄悄 return（那种写法会把别人的快捷键挤没）。
     */
    when: () => selection.ids.size >= 2,
    run: () => runCompact('ArrowLeft'),
  })
  ctx.commands.register({
    id: 'align-arrange:compact-arrowright',
    title: '向右紧凑排列',
    keys: ['ctrl+arrowright'],
    group: 'align-arrange',
    order: 31,
    when: () => selection.ids.size >= 2,
    run: () => runCompact('ArrowRight'),
  })
  ctx.commands.register({
    id: 'align-arrange:compact-arrowup',
    title: '向上紧凑排列',
    keys: ['ctrl+arrowup'],
    group: 'align-arrange',
    order: 32,
    when: () => selection.ids.size >= 2,
    run: () => runCompact('ArrowUp'),
  })
  ctx.commands.register({
    id: 'align-arrange:compact-arrowdown',
    title: '向下紧凑排列',
    keys: ['ctrl+arrowdown'],
    group: 'align-arrange',
    order: 33,
    when: () => selection.ids.size >= 2,
    run: () => runCompact('ArrowDown'),
  })
}

/** 插件模块出口（Config 随模块声明：内核装配时校验 + 补默认 + 登记设置面板） */
export const alignArrangePlugin: PluginModule = { name, inject, Config, apply }
