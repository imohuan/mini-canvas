/**
 * canvasTree —— 把**真实画布节点**折成左侧抽屉要的树（纯函数，Node 可单测）。
 *
 * 为什么单独一个纯函数：左抽屉的树以前是写死的假数组；现在要"跟着画布数据实时画"，
 * 但真正容易出错的只是"parentId → 分组树"这一段，把它抽出来单测，组件只管画。
 *
 * 规则（用户口径）：
 * - 分组 = 有 children 的节点（画布里的 group 节点就是 parentId 指向它）；
 * - 名字**全部来自节点自身**（图片用 imageName、音频用 audioName、文本用首行 text…）；
 * - 父节点不存在（被删的孤儿）时把子节点升为根 —— 宁可平铺，也不丢节点；
 * - 带上画布坐标，点击时用它 `setCenter` 居中。
 */
import type { TreeNode } from './ui'

/**
 * 视频缩略图：**统一来自 video 服务**（用户 2026-10-30 定案）。
 *
 * 为什么不在这里自己截帧：一个视频只该有一张缩略图，视频节点 / 底栏卡片 / 标签 /
 * 标签下拉 / 左侧栏 / 资产树全部复用同一张（服务里按源地址命名、存资源库，重启也在）。
 * 本模块保持纯函数：取图能力由调用方以参数注入（见 prefetchVideoThumbs），
 * 这里只做「地址 → 已就绪图片地址」的内存视图。
 */
const videoThumbView = new Map<string, string>()

/** 查已就绪的视频缩略图（同步，渲染时直接用） */
export function peekTreeVideoThumb(videoUrl: string | undefined): string | undefined {
  if (!videoUrl) return undefined
  return videoThumbView.get(videoUrl)
}

/**
 * 预热视频缩略图：对还没就绪的视频地址调一次统一服务，结果记进内存视图。
 *
 * @param videoUrls 待预热的视频地址（重复地址自动去重；已就绪的跳过）
 * @param thumb     统一取图能力（通常是 `ctx.get('video').thumb`）；缺省直接返回
 * @returns 本次是否取到了新图（调用方据此触发一次重绘）
 */
export async function prefetchVideoThumbs(
  videoUrls: Iterable<string | undefined>,
  thumb: ((videoUrl: string) => Promise<string | null>) | undefined,
): Promise<boolean> {
  if (!thumb) return false
  const todo = new Set<string>()
  for (const u of videoUrls) {
    if (typeof u === 'string' && u && !videoThumbView.has(u)) todo.add(u)
  }
  if (todo.size === 0) return false
  let touched = false
  await Promise.all(
    [...todo].map(async (url) => {
      try {
        const got = await thumb(url)
        if (got) {
          videoThumbView.set(url, got)
          touched = true
        }
      } catch {
        /* 取不到就保持图标兜底，不抛给 UI */
      }
    }),
  )
  return touched
}

/** 测试用：清空内存视图 */
export function __clearTreeVideoThumbs(): void {
  videoThumbView.clear()
}

/**
 * 资产（非画布节点）视频的缩略图视图。
 *
 * 与画布节点分开存：资产用**资产 id** 当键（资产地址可能被替换，id 稳定），
 * 画布节点用视频地址当键（同一地址在多个节点间可复用）。
 */
const assetVideoThumbView = new Map<string, string>()

/** 查已就绪的资产视频缩略图（同步，渲染时直接用） */
export function peekAssetVideoThumb(assetId: string | undefined): string | undefined {
  if (!assetId) return undefined
  return assetVideoThumbView.get(assetId)
}

/**
 * 预热资产视频缩略图。
 *
 * @param items 待预热的资产（id + 视频地址；非视频不传）
 * @param thumb 统一取图能力（`ctx.get('video').thumb`）
 * @returns 本次是否取到了新图
 */
export async function prefetchAssetVideoThumbs(
  items: Iterable<{ id: string; url?: string }>,
  thumb: ((videoUrl: string) => Promise<string | null>) | undefined,
): Promise<boolean> {
  if (!thumb) return false
  const todo = new Map<string, string>()
  for (const it of items) {
    if (it.id && it.url && !assetVideoThumbView.has(it.id)) todo.set(it.id, it.url)
  }
  if (todo.size === 0) return false
  let touched = false
  await Promise.all(
    [...todo].map(async ([id, url]) => {
      try {
        const got = await thumb(url)
        if (got) {
          assetVideoThumbView.set(id, got)
          touched = true
        }
      } catch {
        /* 取不到保持类型图标兜底 */
      }
    }),
  )
  return touched
}

/** 测试用：清空资产视频缩略图视图 */
export function __clearAssetVideoThumbs(): void {
  assetVideoThumbView.clear()
}

/** 抽屉能认的节点最小形状（画布节点 + 我们读得到的字段；不 import 数据层类型） */
export interface CanvasNodeLike {
  id: string
  type: string
  position?: { x: number; y: number }
  parentId?: string | null
  data?: Record<string, unknown>
}

/**
 * 资源引用 → 已解析地址的内存视图。
 *
 * 保存后的节点只留 `resourceId`，`data.url` 只是本次会话的显示投影。左侧树是同步渲染的，
 * 而引用解析要走异步的资源服务，所以先把结果记在这里，解析到新地址后再重建一次树。
 * 键用引用本身（内容寻址）：换图会换引用，不会读到上一张图的地址。
 */
const treeMediaUrlView = new Map<string, string>()

/** 查已解析的资源地址（同步，渲染时直接用） */
export function peekTreeMediaUrl(resourceId: string | undefined): string | undefined {
  if (!resourceId) return undefined
  return treeMediaUrlView.get(resourceId)
}

/**
 * 预热节点媒体地址：只处理带 `resourceId` 且还没缓存的节点。
 *
 * @param nodes 画布节点（带 data.resourceId）
 * @param resolve 资源解析能力（通常是 `resolveMediaSrc(hostCtx(), data)`）
 * @returns 本次是否解析到了新地址（调用方据此重建一次树）
 */
export async function prefetchTreeMediaUrls(
  nodes: Iterable<CanvasNodeLike>,
  resolve: (data: Record<string, unknown>) => Promise<string | undefined>,
): Promise<boolean> {
  const todo = new Map<string, Record<string, unknown>>()
  for (const n of nodes) {
    const data = n.data ?? {}
    const ref = typeof data.resourceId === 'string' ? data.resourceId.trim() : ''
    if (!ref || treeMediaUrlView.has(ref)) continue
    todo.set(ref, data)
  }
  if (todo.size === 0) return false

  let touched = false
  await Promise.all(
    [...todo].map(async ([ref, data]) => {
      try {
        const got = await resolve(data)
        if (got) {
          treeMediaUrlView.set(ref, got)
          touched = true
        }
      } catch {
        /* 解析不到就保持图标兜底，下次刷新再试 */
      }
    }),
  )
  return touched
}

/** 测试用：清空资源地址视图 */
export function __clearTreeMediaUrls(): void {
  treeMediaUrlView.clear()
}

/** 节点当前可用的媒体地址：优先已解析的引用，其次会话里的 `data.url`。 */
function mediaUrlOf(node: CanvasNodeLike): string | undefined {
  const d = (node.data ?? {}) as Record<string, unknown>
  const ref = typeof d.resourceId === 'string' ? d.resourceId.trim() : ''
  const resolved = peekTreeMediaUrl(ref)
  if (resolved) return resolved
  const url = d.url
  return typeof url === 'string' && url.trim() ? url : undefined
}

/** 类型 → 抽屉图标（与旧假数据同一套：group/image/video/text） */
function iconOf(type: string): TreeNode['icon'] {
  if (type === 'video') return 'video'
  if (type === 'text') return 'text'
  if (type === 'group') return 'group'
  if (type === 'audio') return 'audio'
  return 'image'
}

/** 节点真正的语义类型：data.nodeType 优先（组/图片/视频会写在 data 里），否则 node.type */
function effectiveType(node: CanvasNodeLike): string {
  const t = (node.data ?? {}).nodeType
  return (typeof t === 'string' && t) || node.type
}

/**
 * 这个节点在抽屉里**算不算「分组」**（要排在普通节点前面）。
 *
 * 判据与会话里其它地方一致（图标映射 / 分组能力都认这两个字段）：
 * - type === 'group'（分组插件注册的类型名）；
 * - 或 data.nodeType === 'group'（渲染层把节点包成 custom 时类型写在 data 里）。
 * 刻意**不**用「有没有 children」判：那会把「只有一个孩子的普通节点」也算成分组（不成立）。
 */
function isGroupLike(node: CanvasNodeLike): boolean {
  const t = effectiveType(node)
  /*
   * storyboard（宫格插件建的分镜组）与 group 一样是**容器型节点**：
   * 它在抽屉里也是一个可折叠的分组头。漏掉它时「分镜组 2」会被当成普通节点，
   * 排到图片下面（用户 2026-11-05 截图：分组没有统一置顶）。
   *
   * 判据与 auto-layout 的 KNOWN_CONTAINER_NODE_TYPES 对齐，两边认同一批容器类型。
   */
  return t === 'group' || t === 'storyboard'
}

/**
 * 节点显示名：与画布里的名字一致。
 *
 * 优先 data.label（用户改名写在它上面：标题条双击改的就是它）—— 这是用户口径
 * 「侧边栏要跟随画布里的名字」。没有 label 时回落节点自带的名字字段，最后才用**类型名**。
 * 类型名由调用方传入（来自插件自己 `ctx.nodes.register({ label })` 的声明），
 * 不在这里维护「类型 → 中文」的表 —— 每加一个节点插件都得回来改一次。
 * **不加"节点"后缀**（用户口径），也**不拿节点文本当名字**（同样是他明确不要的）。
 */
export function nodeDisplayName(node: CanvasNodeLike, typeLabel?: (type: string) => string | undefined): string {
  const d = (node.data ?? {}) as Record<string, unknown>
  const candidates = [d.label, d.imageName, d.audioName, d.videoName, d.title, d.name]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim().split('\n')[0].slice(0, 60)
  }
  // 类型名（data.nodeType 优先，它才是节点真正的类型；node.type 可能是渲染层包出来的 custom）
  const t = (typeof d.nodeType === 'string' && d.nodeType) || node.type
  return typeLabel?.(t) ?? t
}

/**
 * 节点的**缩略图**地址（能塞进 <img> 的图）。拿不到就 undefined（用类型图标兜底）。
 *
 * 视频节点**不把视频地址当缩略图**（裂图根因，用户 2026-10-08 报「视频没有缩略图」）：
 * mp4 地址塞进 <img> 必然裂图，还给不出任何视频标识。视频的播放地址改走 nodeVideoUrl，
 * 抽屉用 <video preload=metadata> 显示首帧；没有海报图时缩略图就是"没有"，
 * 由渲染方用**视频图标 + 播放角标**兜底（不再是裂图）。
 */
export function nodeThumbUrl(node: CanvasNodeLike): string | undefined {
  const t = effectiveType(node)
  // 视频：先看统一缩略图是否已就绪（同一张图全站复用）
  if (t === 'video') {
    const v = mediaUrlOf(node) ?? ''
    const ready = peekTreeVideoThumb(v)
    if (ready) return ready
    // 统一缩略图没就绪：没有单独的海报字段了，交给「视频图标 + 播放角标」兜底
    return undefined
  }
  // 非视频：资源引用解析后的地址，或会话里的 `data.url`
  return mediaUrlOf(node)
}

/**
 * 视频节点的**播放地址**（抽屉缩略图用 <video preload="metadata"> 显示首帧）。
 *
 * 只对视频节点给值；拿不到就 undefined（给不出就用图标兜底）。
 * 为什么抽屉要单独一个字段：thumb 只认图（见上），而视频需要真正的 <video> 才能出首帧。
 */
export function nodeVideoUrl(node: CanvasNodeLike): string | undefined {
  if (effectiveType(node) !== 'video') return undefined
  return mediaUrlOf(node)
}

/** meta 小字：尺寸 / 时长能给就给，给不了就空串（不硬编"待确认"那类假文案） */
function metaOf(node: CanvasNodeLike): string {
  const d = (node.data ?? {}) as Record<string, unknown>
  const w = typeof d.imageWidth === 'number' ? d.imageWidth : typeof d.videoWidth === 'number' ? d.videoWidth : undefined
  const h = typeof d.imageHeight === 'number' ? d.imageHeight : typeof d.videoHeight === 'number' ? d.videoHeight : undefined
  if (w && h) return w + ' × ' + h
  const dur = typeof d.audioDuration === 'number' ? d.audioDuration : undefined
  if (dur && dur > 0) return Math.round(dur) + ' 秒'
  return ''
}

/**
 * 由画布节点构建抽屉树。
 *
 * 两遍：先建 id → 节点，再把有父的挂上去、没父的（或父不存在的）当根。
 * 这样即使是"子节点先到、父节点后到"的顺序也不受影响。
 */
export function buildCanvasTree(
  nodes: CanvasNodeLike[],
  /** 类型 → 节点中文名（来自插件注册的 label）；缺省时退回类型名本身 */
  typeLabel?: (type: string) => string | undefined,
): TreeNode[] {
  const byId = new Map<string, CanvasNodeLike>()
  for (const n of nodes) byId.set(n.id, n)

  const childrenOf = new Map<string, CanvasNodeLike[]>()
  const roots: CanvasNodeLike[] = []
  for (const n of nodes) {
    const p = typeof n.parentId === 'string' && n.parentId ? n.parentId : ''
    if (p && byId.has(p)) {
      const arr = childrenOf.get(p) ?? []
      arr.push(n)
      childrenOf.set(p, arr)
    } else {
      roots.push(n)
    }
  }

  /**
   * 排序：**分组在前、普通节点在后**（用户口径 2026-10-08：「分组类似于文件夹，统一显示在最上面」）。
   *
   * 为什么在数据层排、而不是在渲染层排：树的每一层都有这个需求（顶层分组要提前，
   * 分组里的子分组同样要提前 —— 否则「分组 2 在图片 3 下面」这种还是刺眼），
   * 在 `toTree` 里对 kids 递归调用同一个函数，一次就能覆盖所有层。
   * 组内相对顺序 / 普通节点之间的相对顺序一律**保持画布节点的原始顺序**（Array.sort 稳定），
   * 不引入第二套排序键（画布顺序才是用户能感知、能拖拽调整的那个顺序）。
   */
  /**
   * 排序判据：**容器型节点**（group / storyboard）或**此刻有子节点**的节点都算分组。
   *
   * 只认 type 时，「有孩子但类型是别的东西」的容器会排在图片下面，
   * 用户的期望是「所有带分组的数据都在顶部」。用 childrenOf 兜底后，
   * 任何能把节点收进来的容器都会被置顶，判断依据与实际树结构一致。
   */
  const isGroupRow = (n: CanvasNodeLike): boolean =>
    isGroupLike(n) || (childrenOf.get(n.id)?.length ?? 0) > 0
  const groupsFirst = (list: CanvasNodeLike[]): CanvasNodeLike[] =>
    list.every(isGroupRow) || list.every((n) => !isGroupRow(n))
      ? list // 全是分组 / 全是普通节点：顺序无关，省一次拷贝
      : [...list].sort((a, b) => Number(isGroupRow(b)) - Number(isGroupRow(a)))

  const toTree = (n: CanvasNodeLike): TreeNode => {
    const kids = childrenOf.get(n.id)
    const t = effectiveType(n)
    const node: TreeNode = {
      id: n.id,
      name: nodeDisplayName(n, typeLabel),
      meta: metaOf(n),
      icon: iconOf(t),
      x: n.position?.x ?? 0,
      y: n.position?.y ?? 0,
    }
    const thumb = nodeThumbUrl(n)
    if (thumb) node.thumb = thumb
    const video = nodeVideoUrl(n)
    if (video) node.video = video
    if (kids && kids.length) node.children = groupsFirst(kids).map(toTree)
    return node
  }

  return groupsFirst(roots).map(toTree)
}

/** 类型过滤的中文名 → 树的 icon 值（'全部' 不在表里 = 不过滤） */
export const TYPE_FILTER: Record<string, string> = {
  图片: 'image', 视频: 'video', 音频: 'audio', 文本: 'text', 分组: 'group',
}

/** 树里的一段同层节点（行块；宫格模式下一段 = 一个三列网格） */
export interface CanvasTreeNodeRow {
  id: string
  name: string
  icon: TreeNode['icon']
  /** 缩略图地址（图片/视频节点） */
  thumb?: string
  /** 视频播放地址（缩略图出首帧用；与 TreeNode.video 同源） */
  video?: string
}

/**
 * 抽屉「画布」树的行块：分组头 + 一段同层节点。
 *
 * 为什么不是嵌套结构：递归渲染在模板里要子组件才能自引用，而「分组头 + 缩进节点」
 * 本质上是一维有序块 —— 拍平（= 前序遍历）后模板一个循环就能画，测试也能纯函数锁。
 * 分组头带 depth（缩进 = depth × 24px），节点段同理；宫格模式下每段自成一组三列。
 */
export type CanvasTreeBlock =
  | { kind: 'group'; key: string; id: string; name: string; depth: number; collapsed: boolean }
  | { kind: 'run'; key: string; depth: number; nodes: CanvasTreeNodeRow[] }

/**
 * 把嵌套树拍平成「行块」序列（前序：分组头 → 其子块递归），支持任意层嵌套。
 *
 * 关键行为（用户报的「第二层没实现」就是缺这段递归）：
 * - 子节点自己也是分组（有 children）时，它出**分组头块**并继续往下走 ——
 *   老模板只画一层孩子，嵌套分组的整棵子树会被丢掉；
 * - 折叠的分组只出分组头，不出子块；
 * - 连续的同层节点并成一个 run（宫格模式一个 run 画成一个三列网格，
 *   这样每层各自成网格、缩进不打架）。
 *
 * @param tree 树（可见性/搜索过滤后的都行）
 * @param isCollapsed 某分组是否折叠（宿主给，函数本身不持状态）
 */
export function canvasTreeBlocks(
  tree: TreeNode[],
  isCollapsed: (id: string) => boolean,
): CanvasTreeBlock[] {
  const out: CanvasTreeBlock[] = []
  let run: CanvasTreeNodeRow[] = []
  let runDepth = 0
  const flush = (): void => {
    if (run.length === 0) return
    out.push({ kind: 'run', key: `run:${runDepth}:${run[0].id}`, depth: runDepth, nodes: run })
    run = []
  }
  const walk = (list: TreeNode[], depth: number): void => {
    for (const n of list) {
      if (n.children && n.children.length > 0) {
        flush() // 分组头是整行，隔断同层节点段（宫格里不会和上一段挤在同一行）
        const collapsed = isCollapsed(n.id)
        out.push({ kind: 'group', key: `group:${n.id}`, id: n.id, name: n.name, depth, collapsed })
        if (!collapsed) walk(n.children, depth + 1)
        continue
      }
      if (run.length > 0 && runDepth !== depth) flush()
      runDepth = depth
      const row: CanvasTreeNodeRow = { id: n.id, name: n.name, icon: n.icon }
      if (n.thumb) row.thumb = n.thumb
      if (n.video) row.video = n.video
      run.push(row)
    }
  }
  walk(tree, 0)
  flush()
  return out
}


/**
 * 搜索 + 类型过滤（纯函数，Node 可单测）。
 *
 * 规则：叶子要**文本命中且类型命中**才留；分组在自己命中或过滤后还有子节点留下时保留
 * （点分组 = 看它里面的东西）。命中时把分组标记为需要展开（否则命中项藏在折叠里看不见）。
 */
export function filterTree(
  tree: TreeNode[],
  opts: { query?: string; type?: string },
): { nodes: TreeNode[]; expandIds: string[] } {
  const q = (opts.query ?? '').trim().toLowerCase()
  const wantType = opts.type ? TYPE_FILTER[opts.type] : undefined // undefined = 全部
  const expandIds: string[] = []
  const walk = (list: TreeNode[]): TreeNode[] =>
    list
      .map((n) => {
        const isGroup = !!n.children
        const matchesText = !q || n.name.toLowerCase().includes(q)
        const matchesType = !wantType || n.icon === wantType
        if (isGroup) {
          const kids = walk(n.children!)
          if ((matchesText && matchesType) || kids.length) {
            expandIds.push(n.id)
            return { ...n, children: kids }
          }
          return null
        }
        return matchesText && matchesType ? n : null
      })
      .filter((n): n is TreeNode => n !== null)
  return { nodes: walk(tree), expandIds }
}
