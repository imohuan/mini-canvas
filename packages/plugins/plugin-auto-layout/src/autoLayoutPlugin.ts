/**
 * plugin-auto-layout —— 自动布局插件（v2 复刻老版 canvas-core/src/plugins/auto-layout）。
 *
 * 功能：
 *   - 嵌套分簇布局（组内节点 / 连通分量 / 孤立节点 / 跨簇 Super-Cluster），dagre 排布；
 *   - 布局后自动收拢每个分组（重算 group 位置/尺寸 + 子节点转相对坐标重新挂回 parentId）；
 *   - F 键聚焦选中、Ctrl/Cmd+L 自动布局、R 适应视图。
 *
 * v2 分层（masterplan §1）：
 *   - 数据：nodeStore/edgeStore（宿主恒在）；几何：nodeLayout（实测尺寸 + 绝对坐标）。
 *   - 写回：history.withRecord 一次原子 + nodeStore.updateNodes 批量。
 *   - 快捷键：命令 keys（mod+l / f / r），渲染层 CanvasHost 统一分发；不自绑 window。
 *   - 组收拢用本包纯函数（groupBounds.ts），不硬依赖 group 插件 —— 无 group 服务也能独立工作；
 *     仅"框尺寸样式同步"是通用声明（只写 node.size），与 plugin-group 写同一套字段。
 *   - Config schema：模块级 Config，内核装配时校验 + 补默认 + 登记 settings 面板。
 *
 * 与老版差异（v2 语义）：
 *   - 老版布局后"清 parentNode 脱离组，再 rAF 重挂"；v2 是数据层，一次 withRecord 内：
 *     引擎输出绝对坐标 → 组 frame = 子节点绝对包围盒+padding → 更新组节点 + 子节点相对坐标(挂回 parentId)。
 *   - 老版布局后移动视口到结果中心（keepZoom）；v2 布局命令只改数据 + 居中视口（viewport.setCenter 保留 zoom）。
 */

import type { Context, PluginModule, ConfigSchema, InferConfig } from '@plume-canvas/plugin-sdk'
import { resolveConfig } from '@plume-canvas/plugin-sdk'
import type {
  DocService,
  SelectionService,
  CanvasNode,
  FitToOptions,
} from '@plume-canvas/canvas-data'
import { layoutHierarchy } from './groupHierarchy'
import { resolveGroupPadding } from './groupBounds'
import type { LayoutNode, LayoutDirection, AutoLayoutConfig } from './types'

/** 组节点类型名（与 plugin-group 约定一致） */
export const GROUP_NODE_TYPE = 'group'

export const name = 'auto-layout'
export const inject = ['doc', 'selection', 'view'] as string[]

/** G 聚焦的留白：四周各 50 屏幕像素（与用户确认过的取景一致） */
export const FOCUS_CONTENT_PADDING = 50

/**
 * G 聚焦的取景参数。
 *
 * 刻意**不避界面条**（includeBars: 'none'）、**不算节点标题条**（includeNodeTopBar: false）——
 * 用户要的是「只聚焦节点内容，不包含上下控制栏」；不给 heightRatio 时按可用区域适配算缩放，
 * 内容会被放到最大且四周各留 50px。**不读**「自动布局聚焦」那组设置（那是 F 的口径）。
 */
export function focusContentFitOptions(): {
  padding: number
  includeBars: 'none'
  includeNodeTopBar: false
} {
  return { padding: FOCUS_CONTENT_PADDING, includeBars: 'none', includeNodeTopBar: false }
}

/**
 * 决定 G 该作用在哪个节点上。
 *
 * 只有「**恰好**选中一个」时才返回 id；没选 / 多选返回空串（= 不适用），
 * 让位给其它绑定。**不看类型** —— G 是全局快捷键，选中的是谁就框谁。
 */
export function resolveFocusContentTarget(selectedIds: readonly string[]): string {
  if (selectedIds.length !== 1) return ''
  return selectedIds[0]
}

/**
 * Config schema（标量字段登记 settings 面板；apply 收到的 config 已校验 + 补默认）。
 *
 * 分组命名：`一级/二级`（设置面板左侧一级导航、右侧二级页签条）。
 * 一级统一「布局」；二级带功能名前缀。plugin-align-arrange（Ctrl+方向键）的间距项也登记在
 * 「布局/自动布局方向」同一格里（用户指定），故字段 label/description 必须写明各自归属，
 * 否则用户分不清哪个是 Ctrl/Cmd+L、哪个是 Ctrl+方向键。
 */
export const Config = {
  // —— 布局 / 自动布局方向 ——
  direction: {
    type: 'select',
    default: 'LR',
    label: '布局方向',
    description:
      '【Ctrl/Cmd+L 自动布局】节点自动布局的走向：左→右 / 上→下 / 右→左 / 下→上。决定连线整体朝哪个方向铺开。',
    group: '布局/自动布局方向',
    options: [
      { value: 'LR', label: '左→右 (LR)' },
      { value: 'TB', label: '上→下 (TB)' },
      { value: 'RL', label: '右→左 (RL)' },
      { value: 'BT', label: '下→上 (BT)' },
    ],
  },
  // —— 布局 / 自动布局间距 ——
  intraSpacingX: {
    type: 'number', default: 60, min: 20, max: 300, step: 10, label: '组内水平间距（左右）', group: '布局/自动布局间距',
    description:
      '【Ctrl/Cmd+L 自动布局】同一层级/分组内部，节点之间的左右间隙（px）。对应画布 X 轴方向。调大让组内节点彼此更疏。',
  },
  intraSpacingY: {
    type: 'number', default: 80, min: 20, max: 300, step: 10, label: '组内垂直间距（上下）', group: '布局/自动布局间距',
    description: '【Ctrl/Cmd+L 自动布局】同一层级/分组内部，节点之间的上下间隙（px）。对应画布 Y 轴方向。',
  },
  interSpacingX: {
    type: 'number', default: 120, min: 40, max: 500, step: 10, label: '组间水平间距（左右）', group: '布局/自动布局间距',
    description:
      '【Ctrl/Cmd+L 自动布局】不同分组（/集群）之间的左右间隙（px）。对应画布 X 轴方向。调大让各组左右分得更开。',
  },
  interSpacingY: {
    type: 'number', default: 120, min: 40, max: 500, step: 10, label: '组间垂直间距（上下）', group: '布局/自动布局间距',
    description: '【Ctrl/Cmd+L 自动布局】不同分组（/集群）之间的上下间隙（px）。对应画布 Y 轴方向。',
  },
  includeTitleHeight: {
    type: 'boolean', default: true, label: '间距计入节点标题高度', group: '布局/自动布局间距',
    description:
      '【Ctrl/Cmd+L 自动布局】打开时，排布会把节点上方那条标题（名字/尺寸）的高度也算进占位，' +
      '上下相邻的节点不会贴在一起、标题也不会被下一个节点压住；关闭时只按卡片本身排（更紧凑，可能出现标题互相压住）。',
  },
  titleHeight: {
    type: 'number', default: 28, min: 0, max: 80, step: 1, label: '标题占位高度（px）', group: '布局/自动布局间距',
    description:
      '【Ctrl/Cmd+L 自动布局】标题条在排布里占多高。默认 28（13px 字 + 间距）；打开上面的开关后才生效。' +
      '标题字号改过的话可以在这里对齐，排出来才和肉眼看到的一致。',
  },
  // —— 布局 / 自动布局聚焦（F 键聚焦选中节点时的取景）——
  focusHeightRatio: {
    type: 'number', default: 0.5, min: 0.1, max: 0.9, step: 0.05, label: '聚焦高度占比', group: '布局/自动布局聚焦',
    description:
      '【F 聚焦选中节点】想让所选内容占画布可视高度的比例（0.5 = 占一半），保证周围留出上下文。',
  },
  autoLayoutMinZoom: {
    type: 'number', default: 0.1, min: 0.05, max: 1, step: 0.05, label: '聚焦最小缩放', group: '布局/自动布局聚焦',
    description: '【F 聚焦选中节点】聚焦时允许缩到的最小倍率。内容特别多时也不会缩得比它更小。',
  },
  autoLayoutMaxZoom: {
    type: 'number', default: 2, min: 1, max: 8, step: 0.5, label: '聚焦最大缩放', group: '布局/自动布局聚焦',
    description: '【F 聚焦选中节点】聚焦时允许放大的最大倍率，避免选中单个小节点时画面放大过头。',
  },
  // —— 布局 / 自动布局聚焦 · 界面条（F 聚焦时躲开顶栏/底栏，并留出固定边距）——
  focusIncludeBars: {
    type: 'select', default: 'both', label: '避开界面条', group: '布局/自动布局聚焦',
    description:
      '【F 聚焦选中节点】聚焦时把顶部菜单栏 / 底部状态栏 / 左右抽屉占的位置算进去，内容不会被压在这些栏下面。选「都不避」时按整个屏幕取景。',
    options: [
      { value: 'none', label: '都不避（按整个屏幕）' },
      { value: 'top', label: '只避顶部菜单' },
      { value: 'bottom', label: '只避底部状态栏' },
      { value: 'both', label: '避上下两条' },
    ],
  },
  focusPadding: {
    type: 'number', default: 48, min: 0, max: 400, step: 4, label: '聚焦留白（像素）', group: '布局/自动布局聚焦',
    description:
      '【F 聚焦选中节点】上下左右留多少像素（在避开的界面条之后再算）。留白越大，聚焦后节点越小、周围越空。0～1 之间按比例（占视口短边）理解，大于 1 按像素；0 不留白。',
  },
  focusIncludeNodeTopBar: {
    type: 'boolean', default: true, label: '聚焦含节点顶栏', group: '布局/自动布局聚焦',
    description:
      '【F 聚焦选中节点】节点的标题条浮在卡片上方，打开后算进聚焦范围，避免被裁掉。底部控制栏不参与（它很高，算进来会把卡片压得过小）。',
  },
  // —— 布局 / 诊断（两个布局插件的诊断开关同住一格，字段名各自写明归属）——
  debug: {
    type: 'boolean', default: false, label: '自动布局诊断日志', group: '布局/诊断',
    description: '打开后，每次自动布局会在控制台打印分组/布局决策日志，便于排查布局结果是否符合预期。',
  },
} satisfies ConfigSchema

export type AutoLayoutConfigFromSchema = InferConfig<typeof Config>

/** 组装引擎配置（config 标量 → 引擎 { direction, intraSpacing, interSpacing, … }） */
function toEngineConfig(c: AutoLayoutConfigFromSchema): AutoLayoutConfig {
  return {
    direction: c.direction as LayoutDirection,
    intraSpacing: { x: c.intraSpacingX, y: c.intraSpacingY },
    interSpacing: { x: c.interSpacingX, y: c.interSpacingY },
    includeTitleHeight: c.includeTitleHeight !== false,
    titleHeight: Math.max(0, Number(c.titleHeight) || 0),
    focusHeightRatio: c.focusHeightRatio,
    minZoom: c.autoLayoutMinZoom,
    maxZoom: c.autoLayoutMaxZoom,
    debug: c.debug,
  }
}

export function apply(ctx: Context, rawConfig?: AutoLayoutConfigFromSchema) {
  const doc = ctx.get('doc')
  const selection = ctx.get('selection')
  const view = ctx.get('view')
  /**
   * 节点几何唯一读写口（用户 2026-11-14）：尺寸只存 node.size，布局从服务读，
   * 不再自己拼 200×100 之类的兜底值。没装该服务的极简宿主才退回 view。
   */
  const geometry = ctx.tryGet<{
    get(id: string): { w: number; h: number } | null
    getRect(id: string): { x: number; y: number; w: number; h: number } | null
  }>('nodeGeometry')
  // 装配 config 缺省（冷启动没给配置）时用 schema 默认补齐——与内核 resolveConfig 行为一致
  const effectiveConfig = (rawConfig ?? resolveConfig(Config)) as AutoLayoutConfigFromSchema

  // 设置面板单一数据源（内置恒在）。每次执行命令时**实时**读它 —— 面板改过立刻生效。
  const settings = ctx.tryGet('settings')

  /**
   * 取当前生效配置：settings 现值优先，未声明/服务缺失回落 schema 默认。
   *
   * 关键：不能把 apply 时的 config 冻结成闭包常量——那样设置面板改了值，命令仍用旧值，
   * 表现为"改了配置不生效"。故布局/聚焦每次执行都经本函数现读一次。
   */
  function currentConfig(): AutoLayoutConfig {
    const read = <T extends string | number | boolean>(key: string, fallback: T): T => {
      const v = settings?.get(key)
      return (v === undefined || v === null ? fallback : v) as T
    }
    return toEngineConfig({
      direction: read('direction', effectiveConfig.direction),
      intraSpacingX: read('intraSpacingX', effectiveConfig.intraSpacingX),
      intraSpacingY: read('intraSpacingY', effectiveConfig.intraSpacingY),
      interSpacingX: read('interSpacingX', effectiveConfig.interSpacingX),
      interSpacingY: read('interSpacingY', effectiveConfig.interSpacingY),
      includeTitleHeight: read('includeTitleHeight', effectiveConfig.includeTitleHeight),
      titleHeight: read('titleHeight', effectiveConfig.titleHeight),
      focusHeightRatio: read('focusHeightRatio', effectiveConfig.focusHeightRatio),
      autoLayoutMinZoom: read('autoLayoutMinZoom', effectiveConfig.autoLayoutMinZoom),
      autoLayoutMaxZoom: read('autoLayoutMaxZoom', effectiveConfig.autoLayoutMaxZoom),
      focusIncludeBars: read('focusIncludeBars', effectiveConfig.focusIncludeBars),
      focusPadding: read('focusPadding', effectiveConfig.focusPadding),
      focusIncludeNodeTopBar: read('focusIncludeNodeTopBar', effectiveConfig.focusIncludeNodeTopBar),
      debug: read('debug', effectiveConfig.debug),
    })
  }

  /** 读界面条模式（每次执行现读面板值；非法/缺失回落 Config 默认 'both'） */
  function readChromeMode(): NonNullable<FitToOptions['includeBars']> {
    const v = settings?.get('focusIncludeBars') ?? effectiveConfig.focusIncludeBars
    const ok = ['none', 'top', 'bottom', 'both'] as const
    return (ok as readonly unknown[]).includes(v) ? (v as (typeof ok)[number]) : 'both'
  }

  /**
   * 读聚焦留白。设置里是一个数（像素或 0~1 比例），直接交给 fitTo 的 `padding`：
   * fitTo 的 resolvePadding 对 ≤1 的值按比例（占视口短边）解析，>1 按屏幕像素。
   * 非法值（负数/NaN/非数字）回落 0，等价于不留白。
   */
  function readPadding(): number {
    const v = settings?.get('focusPadding') ?? effectiveConfig.focusPadding
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0
  }

  function readBool(key: string, fallback: boolean): boolean {
    const v = settings?.get(key)
    return typeof v === 'boolean' ? v : fallback
  }

  /** 节点绝对矩形快照（nodeLayout 实测/绝对；无服务退化为声明数据兜底） */
  function absoluteRectOf(n: CanvasNode): { x: number; y: number; w: number; h: number } {
    const rectFromService = geometry?.getRect(n.id)
    if (rectFromService && rectFromService.w > 0 && rectFromService.h > 0) return rectFromService
    const rect = view.getNodeRect(n.id)
    if (rect && rect.w > 0 && rect.h > 0) return rect
    return {
      x: n.position.x,
      y: n.position.y,
      w: n.size?.w ?? 200,
      h: n.size?.h ?? 100,
    }
  }

  /** 组：{ groupNode, 直接子节点(仅第一层、非 group) } */
  function focusBounds(nodes: CanvasNode[], opts: { keepZoom: boolean }): void {
    if (nodes.length === 0) return
    const cfg = currentConfig()
    // 取景统一走 view.fitTo：缩放仍按「内容高度占比」算，min/max 夹取与过渡由服务负责。
    // includeBars / padding / includeNodeTopBar 是「别把内容压在栏下面」那一组：
    // 顶部菜单、底部底栏、四边留白会先从可用区域里扣掉，再据此算倍率。
    const chrome = {
      includeBars: (readChromeMode() as FitToOptions['includeBars']) ?? 'none',
      padding: readPadding(),
      includeNodeTopBar: readBool('focusIncludeNodeTopBar', true),
    }
    const fitOpts = opts.keepZoom
      ? { keepZoom: true, ...chrome }
      : {
          heightRatio: cfg.focusHeightRatio,
          minZoom: cfg.minZoom,
          maxZoom: cfg.maxZoom,
          ...chrome,
        }
    const ids = nodes.map((n) => n.id)
    view.fitTo(ids, fitOpts)
    // 注意：这里不再需要「下一帧再量一次」。
    // 以前那次校准是为了等底部控制栏展开；现在聚焦只看卡片 + 顶部标题条，
    // 标题条在选中时就已存在、高度稳定，一次取景就是最终结果。
  }

  function focusSelected(): boolean {
    const selected = [...selection.ids]
      .map((id) => doc.getNode(id))
      .filter((n): n is CanvasNode => Boolean(n))
    if (selected.length === 0) return false
    focusBounds(selected, { keepZoom: false })
    return true
  }

  function focusNode(nodeId: string): boolean {
    const n = doc.getNode(nodeId)
    if (!n) return false
    focusBounds([n], { keepZoom: false })
    return true
  }

/**
 * G 聚焦：对**所有节点类型**生效（用户 2026-12-04 明确：它是全局快捷键，挑中的是谁就框谁），
 * 取景参数固定（不读面板设置）。
 *
 * 与 F 的唯一区别就是参数固定：F 读「自动布局聚焦」那组设置（高度占比 / 留白 / 避界面条），
 * G 永远是「四周 50px、不避界面条、不含节点上下控制栏」，把节点内容框到最大。
 */
  function focusContent(): boolean {
    const target = resolveFocusContentTarget(selection.ids ? [...selection.ids] : [])
    if (!target) return false
    view.fitTo([target], focusContentFitOptions())
    return true
  }

/** 执行自动布局（一次原子历史）。
 *  组语义（用户拍板）：主节点（组）在其所在层作为一个节点参与布局；组内部是"子画布"独立布局。
 *  平铺 → 树（支持组嵌套组）→ 从最深层组开始布局 → 布局完重算组 rect → 组作为占位参与上层 → 逐层向上。 */
  function run(): boolean {
    // 全部节点（含组）转绝对坐标快照：组内子节点累加父链（nodeLayout 已实现）
    const all = doc.getNodes()
    if (all.length === 0) return false
    const hierarchyNodes: LayoutNode[] = all.map((n) => {
      const abs = absoluteRectOf(n)
      return {
        id: n.id,
        type: n.type,
        position: { x: abs.x, y: abs.y },
        data: n.data,
        size: { w: abs.w, h: abs.h },
        parentId: n.parentId,
      }
    })
    const edges = doc.getEdges().map((e) => ({ id: e.id, source: e.source, target: e.target }))

    // 每次执行现读面板现值：改了方向/间距立刻反映到本次布局结果
    const runConfig = currentConfig()
    if (runConfig.debug) {
      console.log('[auto-layout] input', {
        nodes: hierarchyNodes.map((n) => ({ id: n.id, type: n.type, parent: n.parentId, size: n.size })),
      })
    }

    const result = layoutHierarchy(
      hierarchyNodes,
      edges,
      runConfig,
      resolveGroupPadding((key) => settings?.get(key)),
    )

    // 组装写回 entries：
    //  - 组节点：frame（绝对 position + size；卡片宽高直接读 node.size）
    //  - 组内子节点：相对父组坐标（result.positions 已按"相对父组左上"输出）
    //  - 顶层自由节点：绝对坐标
    const byId = new Map(doc.getNodes().map((n) => [n.id, n]))
    const entries: Array<{ id: string; patch: Record<string, unknown> }> = []
    for (const [gid, frame] of result.groupFrames) {
      entries.push({
        id: gid,
        patch: {
          position: { x: frame.x, y: frame.y },
          size: { w: frame.w, h: frame.h },
        },
      })
    }
    for (const [id, pos] of result.positions) {
      entries.push({ id, patch: { position: { ...pos } } })
    }

    // 统一走 graph：一次批量写回位置/尺寸（历史 + 提交落盘）
    doc.updateNodes(
      entries.map((e) => ({
        id: e.id,
        patch: e.patch as { position?: { x: number; y: number }; size?: { w: number; h: number }; data?: Record<string, unknown>; parentId?: string | undefined },
      })),
    )

    if (runConfig.debug) {
      console.log('[auto-layout] logs\n' + result.logs.join('\n'))
    }

    // 布局后居中视口到结果中心（保留 zoom，对齐老版 keepZoom 行为）。
    // 覆盖范围 = 顶层自由节点绝对坐标 ∪ 各组 frame（组内子节点不必单独算，frame 已包住）。
    const boundsNodes: CanvasNode[] = []
    for (const [id, pos] of result.positions) {
      const n = byId.get(id)
      if (n && !n.parentId) boundsNodes.push({ ...n, position: pos })
    }
    for (const [gid, frame] of result.groupFrames) {
      const n = byId.get(gid)
      if (n) boundsNodes.push({ ...n, position: { x: frame.x, y: frame.y }, size: { w: frame.w, h: frame.h } })
    }
    if (boundsNodes.length > 0) {
      focusBounds(boundsNodes, { keepZoom: true })
    }
    return true
  }

  // —— 命令 ——
  ctx.commands.register({
    id: 'auto-layout:run',
    title: '自动布局',
    keys: ['mod+l'],
    group: 'auto-layout',
    order: 10,
    /**
     * 空画布 → **让位**（2026-12-12 修）。
     *
     * run() 在没有节点时会直接 return false，但那时键已经被宿主 preventDefault 吃掉了
     * （useCanvasKeyboard：命中命令就 preventDefault + runCommand）。
     * 有 when 才能真正让位：内核 findCommandByKeys 见到 when 为假就跳过本命令。
     */
    when: () => doc.getNodes().length > 0,
    run: () => run(),
  })
  ctx.commands.register({
    id: 'auto-layout:focus-selected',
    title: '聚焦选中节点',
    keys: ['f'],
    group: 'auto-layout',
    order: 20,
    /**
     * 没选中任何节点 → **让位**（2026-12-12 修）。
     *
     * 与 G（focus-content）同一条口径：focusSelected() 内部在没选中时 return false，
     * 但没有 when 就会先把 f 吃掉。3D 预览插件的 f（全屏）靠 when 让位给这里，
     * 反过来这里也该在无事可做时让位，而不是占着键空跑。
     */
    when: () =>
      [...selection.ids].some((id) => Boolean(doc.getNode(id))),
    run: () => focusSelected(),
  })
  ctx.commands.register({
    id: 'auto-layout:fit-view',
    title: '适应视图',
    keys: ['r'],
    group: 'auto-layout',
    order: 30,
    run: () => view.fitView(),
  })

  /*
   * G：聚焦选中节点的内容（用户 2026-12-04：和 F 放在一起，**对所有节点**生效）。
   *
   * 为什么不放在 plugin-node-ui：快捷键是"画布级"的动作，放在布局插件里才能和 F / R
   * 排在同一组、进同一个快捷键面板。G 与 F 是同一类动作（"框住选中的东西"），
   * 差别只在参数固定、不看"自动布局聚焦"那组设置。
   */
  ctx.commands.register({
    id: 'auto-layout:focus-content',
    title: '聚焦节点内容',
    keys: ['g'],
    group: 'auto-layout',
    order: 25,
    when: () => resolveFocusContentTarget(selection.ids ? [...selection.ids] : []) !== '',
    run: () => focusContent(),
  })

  /**
   * 按节点 id 聚焦（用户 2026-10-29：底栏双击卡片要「和 F 键同一套」）。
   *
   * 为什么不复用 F 键那条命令：它只认**当前选中**，而底栏卡片指向的是上游节点，
   * 选它会把底栏切到另一个节点上。这里与 F 键共用同一个 focusBounds ——
   * 缩放（focusHeightRatio 留白）、min/max 夹取、animateViewport 过渡全部一致，
   * 只是目标由调用方指定、不动选中状态。
   */
  ctx.commands.register({
    id: 'auto-layout:focus-node',
    title: '聚焦指定节点',
    group: 'auto-layout',
    order: 21,
    run: (_ctx: unknown, nodeId: unknown) => focusNode(String(nodeId ?? '')),
  })
}

/** 插件模块出口 */
export const autoLayoutPlugin: PluginModule = { name, inject, Config, apply }
