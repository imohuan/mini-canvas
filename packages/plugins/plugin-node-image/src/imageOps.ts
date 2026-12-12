/**
 * imageOps —— 图片节点的四个操作（上传 / 裁剪 / 旋转 / 下载）的业务实现。
 *
 * 为什么要单独一层：同一件事有两个入口 —— **界面按钮**（顶部/底部操作条）和**命令**
 * （ctx.commands.register 的 image.upload / image.crop ...，供快捷键、右键菜单、MCP 调用）。
 * 两处各写一遍必然漂移，所以这里把实现收敛成纯异步函数，两边都只是"备好读/写句柄再调它"。
 *
 * 读/写句柄（`ImageOpsContext`）由调用方注入：
 * - 组件侧：ctx.get('doc').getNode(id).data 读；ctx.get('doc').updateNode 写。
 * - 命令侧：同一对服务，只是从命令的 ctx 上取。
 * 两边都用内核**唯一写入口 graph** → 写回自动进历史、自动落盘、可撤销。
 *
 * 本模块只依赖纯工具（imageTransform / imageNodeData / imageExpand）与渲染层的通用几何
 * （@plume-canvas/canvas-render 的 crop/mediaFit），不 import Vue，
 * node 环境下所有图片操作安全地返回 false（环境不支持），不会抛。
 */
import {
  cropToBlob,
  downloadImage,
  pickImageFile,
  readImageSize,
  rotateToBlob,
} from './imageTransform'
import { loadDrawableSource, paintCanvasBlob, releaseDrawable } from './imageBitmap'
import { describeImageMeta, downloadFileName } from './imageNodeData'
import { placeAdjacent, toPixelRect, type Rect } from '@plume-canvas/canvas-render'
import { cardSizePatch, measuredCardSizePatch, readImageFitLimits, MIN_CARD_WIDTH, type ImageFitLimits } from './imageFit'
import { expandImage, isExpandEffective, type ExpandBitmapIO } from './imageExpand'
import { renderMaskBlob, renderResultBlob, type PaintStroke } from './imagePaint'
import { uploadRunState, failedRunState } from '@plume-canvas/canvas-data'
import { isNodeRunning } from '@plume-canvas/canvas-data'

/** “加载中”这一帧（裁剪结果还没落盘时） */
function uploadingToLoading(label: string): Record<string, unknown> {
  return { status: 'running', local: true, label, message: '正在保存结果…', startedAt: Date.now() }
}

/**
 * 图片类“生成”操作的统一起手：先建一个 image 占位节点 + 连线，带加载态。
 * 与视频裁剪/剪辑、音频提取同一套（见 canvas-data 的 taskPlaceholder）。
 */
function createImagePlaceholder(
  ctx: ImageOpsContext,
  sourceId: string,
  label: string,
): { id: string; label: string } | null {
  const source = ctx.listNodes?.()?.find((n) => n.id === sourceId)
  if (!source) return null
  const nodes = ctx.listNodes?.() ?? []
  const size = { w: 320, h: 240 }
  const rectOf = (n: (typeof nodes)[number]) => ({
    id: n.id, x: n.position.x, y: n.position.y, w: n.size?.w ?? size.w, h: n.size?.h ?? size.h,
  })
  const position = placeAdjacent({ size, source: rectOf(source), obstacles: nodes.map(rectOf), gap: CROP_NODE_GAP })
  const cropLabel = nextCropLabel(nodes.map((n) => ({ type: n.type, data: n.data ?? {} })))
  const data: Record<string, unknown> = {
    label: cropLabel,
    imageName: cropLabel,
    runState: { status: 'running', local: true, label, message: '正在处理图片…', startedAt: Date.now() },
  }
  /*
   * 占位节点 + 连线走 createNodeWithEdge：内核同一事务内建节点并连边，一次撤销退干净。
   * 尺寸不在这里写（写尺寸会多一条历史），占位先按类型默认大小，结果出来再定大小。
   */
  const created = ctx.createNodeWithEdge?.('image', position, data, sourceId, 'targetToNew')
  return typeof created === 'string' && created.length > 0 ? { id: created, label: cropLabel } : null
}

/** 操作所需的读/写句柄（组件与命令各备一份，实现只写一遍） */
export interface ImageOpsContext {
  /** 读节点当前 data；节点不存在返回 undefined */
  read(nodeId: string): Record<string, unknown> | undefined
  /**
   * 写回节点 data（务必走内核 graph，带历史与落盘）。
   * @param size 传了就同时写内核**正式尺寸字段** node.size —— 必须与 data 在同一个 patch 里提交，
   *   否则一次换图会记两条撤销记录（用户按一次撤销只退半步）。
   */
  write(nodeId: string, data: Record<string, unknown>, size?: { w: number; h: number }): void
  /** 写运行态（上传/加载进度）：落盘但不进撤销栈 */
  writeRuntime?(nodeId: string, data: Record<string, unknown>): void
  /**
   * 写**派生尺寸**（图片加载后按 naturalWidth/naturalHeight 自动补卡片尺寸）：
   * 落盘但不进撤销栈。
   *
   * 为什么不走 write：那是测量结果、不是用户动作。走可撤销入口会让页面一打开
   * 撤销栈里就多一条“自动测量”，用户按一次 Ctrl+Z 撤销的不是自己刚做的操作
   * （2026-10-27 e2e 实测：建节点后连按两次撤销，只退掉拖动+建节点中的一条）。
   * 与 progress 帧同一语义（doc.updateNodeRuntime）。
   */
  writeMeasured(nodeId: string, data: Record<string, unknown>, size?: { w: number; h: number }): void
  /**
   * 图片尺寸限制（配置 imageCardMinShortSide / imageCardMaxLongSide）。
   * 不注入则回落最短边 120 / 最长边 420。
   * 抽成取值器而不是常量：设置面板改完上限后，下一次换图就该按新上限算。
   */
  fitLimits?(): ImageFitLimits
  /** 当前全部节点（找"把它摆在谁左边"时用）；未注入返回 [] */
  listNodes?(): Array<{ id: string; type: string; position: { x: number; y: number }; data?: Record<string, unknown>; size?: { w: number; h: number } }>
  /** 当前全部边（"加素材"要按输入口容量挤最老一条时需要）；未注入返回 [] */
  /** 取服务（选中态：占位节点建好后立刻选中，加载层才会显示） */
  tryGet?<T>(name: string): T | undefined
 /**
  * 在一个事务里同时建节点 + 连边（"加素材"必须原子：只能一次 undo）。
  * 未注入时返回 null（调用方据此判断"这个宿主不具备加素材能力"）。
  * 容量/挤出/校验由统一入口 tx.connectEdge 处理（本接口不再单独传 evictEdgeId）。
   * @param edgeDirection 默认 newToTarget（新节点→目标，加素材语义）；targetToNew = 目标→新节点（裁剪语义：原图是上游）
  */
 createNodeWithEdge?(
   type: string,
   position: { x: number; y: number },
   data: Record<string, unknown>,
   target: string,
  edgeDirection?: "newToTarget" | "targetToNew",
  /** 新节点尺寸（占位节点先按最终卡片大小出现，加载层不会被拉伸） */
  size?: { w: number; h: number },
 ): string | null
  /**
   * 把一个图片 Blob 存进宿主**资源库**（浏览器里是 IndexedDB）。
   * 返回可写进节点的 `resourceId` 与本次会话可显示的 `url`（objectURL，刷新后由资源库重建）。
   * 资源库不可用（极简宿主 / 单测）时返回 undefined —— 调用方按"这次操作没法持久化"处理，不猜。
   */
  persistImage?(blob: Blob): Promise<{ resourceId: string; url: string } | undefined>
  /**
   * 持久引用 → 当前可显示地址（裁剪/旋转/扩展/下载都要拿真实像素，不能只靠 `data.url`）。
   * 资源库不可用时返回 undefined —— 调用方放弃这次操作，不猜地址。
   */
  resolveRef?(ref: string): Promise<string | undefined>
  /**
   * 取“现在能真正读到像素”的地址：
   * `data.url` 有就直接用；只有引用时交给资源服务 resolve；都拿不到返回 undefined。
   * 裁剪/旋转/扩展/下载只经这一个口径，不再各自判断字段。
   */
  displayUrlOf?(data: Record<string, unknown> | undefined): Promise<string | undefined>
  /**
   * 在一个事务里批量改图（建节点 + 连边）。绘制保存要一次建两个节点两条边，
   * 一次撤销整体回退 —— 与 createNodeWithEdge 同源，只是批量的。
   */
  transaction?<T>(reason: string, fn: (tx: {
    createNode(type: string, position: { x: number; y: number }, data?: Record<string, unknown>): string
    connectEdge(input: { source: string; target: string; sourceHandle?: string; targetHandle?: string }): { edgeId: string; status: string }
    updateNode?(id: string, patch: { size?: { w: number; h: number } }): void
    removeNodes?(ids: string[]): number
  }) => T): T | null
}

/**
 * 图片加工端口（上传读文件 / 测尺寸 / 裁剪 / 旋转 / 下载）。
 *
 * 抽成端口是为了**可测**：这些操作都要 FileReader/canvas，node 环境下跑不了真实实现；
 * 单测注入假实现即可验证"算得对不对、写回得对不对"，而不必启动浏览器。
 */
export interface ImageTransform {
  readImageSize(url: string): Promise<{ width: number; height: number } | null>
  cropToBlob(
    url: string,
    rect: Rect,
    baseWidth: number,
    baseHeight: number,
  ): Promise<{ blob: Blob; width: number; height: number } | null>
  rotateToBlob(url: string, degrees: number): Promise<{ blob: Blob; width: number; height: number } | null>
  downloadImage(url: string, fileName: string): boolean
  pickImageFile(): Promise<File | null>
}

/** 生产实现：全部走浏览器原生能力（见 imageTransform） */
export const defaultTransform: ImageTransform = {
  readImageSize,
  cropToBlob,
  rotateToBlob,
  downloadImage,
  pickImageFile,
}

/** 扩展的生产实现：取图 → 画到更大画布 → 释放（见 imageBitmap） */
export const defaultExpandIO: ExpandBitmapIO = {
  load: (url) => loadDrawableSource(url),
  paint: (bounds, draw, source) => paintCanvasBlob(bounds.width, bounds.height, (c2d) => draw(c2d, source)),
  release: (source) => releaseDrawable(source),
}

/** 只要"按名字取服务"这一件事的宿主形状（内核 Context 与渲染上下文都满足） */
export interface ServiceGetter {
  get<T = unknown>(name: string): T
}

/**
 * 用内核服务拼出 ops 读/写句柄 —— 组件与命令共用同一份接线，避免两处各写一遍取值兜底。
 *
 * - 读：nodeStore.getNode(id).data（节点已删 → undefined，操作自行放弃）
 * - 写：graph.updateNode(id, { data }) —— 内核唯一写入口，自动进历史 + 调度落盘，天然可撤销
 *
 * 服务缺失（纯逻辑测试未注入）时读写都安全降级：读返回 undefined、写 no-op。
 */
export function createImageOps(svc: ServiceGetter): ImageOpsContext {
  /** 内核节点（只要本文件用到的几个字段） */
  interface NodeLike {
    id: string
    type: string
    position: { x: number; y: number }
    data: Record<string, unknown>
  }
  /** 事务里可用的写句柄（建节点 / 连边） */
  interface TxLike {
    createNode(type: string, position: { x: number; y: number }, data?: Record<string, unknown>): string
    /** 建完立刻写尺寸（占位节点先按最终大小出现） */
    updateNode?(id: string, patch: { size?: { w: number; h: number } }): void
    addEdge(input: { source: string; target: string }): string
    /** 统一入口：校验 + 满额挤出 + 落边（与 graph.connectEdge 同一实现） */
    connectEdge(input: { source: string; target: string; sourceHandle?: string; targetHandle?: string }): { edgeId: string; status: string }
    removeEdges(ids: string[]): number
  }
  /**
   * 读/写统一走 doc 门面（设计文档 §4.1：nodeStore+edgeStore+graph 合并后的正式名字；
   * 5c 起那四个老名已下线，doc 是唯一来源）。
   * 缺 doc（纯逻辑测试未注入图服务）时读写都安全降级：读返回 undefined、写 no-op。
   */
  type ImageDocPort = {
    getNode(id: string): NodeLike | undefined
    getNodes(): NodeLike[]
    types: ReadonlyMap<string, { inputs?: Array<{ port?: string; capacity?: number }> }>
    getEdges(): Array<{ id: string; source: string; target: string }>
    updateNode(id: string, patch: { data: Record<string, unknown>; size?: { w: number; h: number } }): void
    /** 写派生尺寸：落盘但不进撤销栈 */
    updateNodeRuntime?(id: string, patch: { data: Record<string, unknown>; size?: { w: number; h: number } }): void
    transaction<T>(reason: string, fn: (tx: TxLike) => T): T
  }
  const doc = (): ImageDocPort | undefined =>
    svc.get<ImageDocPort | undefined>('doc') ?? undefined

  /**
   * 图片 Blob → 资源库。资源库不可用（没装 resources 的极简宿主）→ undefined：
   * 调用方据此放弃这次操作，而不是退回 base64（那正是我们要摆脱的东西）。
   */
  const resources = (): {
    /** 存字节 → 持久引用（本地库 id / 云端内容哈希） */
    put(blob: Blob, opts?: { kind?: string; name?: string }): Promise<string>
    /** 持久引用 → 当前可显示地址（本地现建临时 objectURL、云端拼服务器地址） */
    resolve(ref: string): Promise<string | undefined>
  } | undefined => svc.get<never>('resources')

  const persistImage = async (blob: Blob): Promise<{ resourceId: string; url: string } | undefined> => {
    const store = resources()
    if (!store) return undefined
    // 只存字节、拿回持久引用；显示地址由 resolve 现算（本地是临时 objectURL，刷新后会换新的）
    const resourceId = await store.put(blob, { kind: 'image', ...(blob instanceof File && blob.name ? { name: blob.name } : {}) })
    const url = await store.resolve(resourceId)
    return url ? { resourceId, url } : undefined
  }

  return {
    read: (nodeId) => doc()?.getNode(nodeId)?.data,
    // size 与 data 在**同一次** updateNode 里提交：内核按 patch 记一条历史 → 一次撤销退干净
    write: (nodeId, data, size) =>
      doc()?.updateNode(nodeId, size !== undefined ? { data, size: { w: size.w, h: size.h } } : { data }),
    /*
     * 运行态（上传中 / 加载中 / 处理中）：落盘但不进撤销栈。
     *
     * 这条以前漏了 —— 上传函数里写的是 `ctx.writeRuntime?.(...)`，而这里没提供这个口，
     * 可选链直接短路：图片上传从头到尾一次运行态都没写过，节点壳的全局加载层自然不出现
     * （用户 2026-12-04：视频、音频都有上传效果，唯独图片没有）。
     * 极简宿主没有 updateNodeRuntime 时退回普通写，行为与裁剪 / 旋转那些路径一致。
     */
    writeRuntime: (nodeId, data) => {
      const d = doc()
      if (d?.updateNodeRuntime) d.updateNodeRuntime(nodeId, { data })
      else d?.updateNode(nodeId, { data })
    },
    // 派生尺寸：有 runtime 写口就用它（落盘、不进历史）；极简宿主没有该口时退回普通写。
    writeMeasured: (nodeId, data, size) => {
      // size 键恒在：undefined = 清掉显式尺寸（回退跟默认走）；漏掉这个键就清不掉了。
      const patch = { data, size: size !== undefined ? { w: size.w, h: size.h } : undefined }
      const d = doc()
      if (d?.updateNodeRuntime) d.updateNodeRuntime(nodeId, patch)
      else d?.updateNode(nodeId, patch)
    },
    fitLimits: () => readImageFitLimits(svc),
    listNodes: () => (doc()?.getNodes() ?? []).map((n) => ({ id: n.id, type: n.type, position: n.position, data: n.data, size: (n as { size?: { w: number; h: number } }).size })),
    createNodeWithEdge: (type, position, data, target, edgeDirection = 'newToTarget', size) => {
      const g = doc()
      if (!g) return null
      try {
        return g.transaction('add-image-source', (tx) => {
          const id = tx.createNode(type, position, data)
          // 占位节点先按最终卡片大小出现（加载层不会被默认尺寸拉伸）
          if (size && size.w > 0 && size.h > 0) tx.updateNode?.(id, { size })
          // 挤出/校验统一走 connectEdge（节点先建，再连边——满额会自动挤掉最老一条）
          // 方向由调用方声明：加素材 = 新节点是上游；裁剪出图 = 原图（target）是上游
          tx.connectEdge(
            edgeDirection === 'targetToNew'
              ? { source: target, target: id, sourceHandle: 'source', targetHandle: 'target' }
              : { source: id, target, sourceHandle: 'source', targetHandle: 'target' },
          )
          return id
        })
      } catch {
        return null
      }
    },
    persistImage,
    resolveRef: async (ref) => {
      try {
        return await resources()?.resolve(ref)
      } catch {
        return undefined
      }
    },
    // 裁/转/扩/下载的取图口径：旧地址优先（可能还没迁移），否则按引用现取
    displayUrlOf: async (data) => {
      const direct = typeof data?.url === 'string' ? data.url : ''
      if (direct) return direct
      const ref = typeof data?.resourceId === 'string' ? data.resourceId : ''
      if (!ref) return undefined
      try {
        return (await resources()?.resolve(ref)) || undefined
      } catch {
        return undefined
      }
    },
    transaction: <T,>(reason: string, fn: (tx: {
      createNode(type: string, position: { x: number; y: number }, data?: Record<string, unknown>): string
      connectEdge(input: { source: string; target: string; sourceHandle?: string; targetHandle?: string }): { edgeId: string; status: string }
    }) => T): T | null => {
      const g = doc()
      if (!g) return null
      try {
        return g.transaction(reason, fn)
      } catch {
        return null
      }
    },
  }
}

/** 节点 data 里与图片相关的字段（读时统一收窄，避免到处 as number） */
interface ImageData {
  url?: string
  imageName?: string
  imageWidth?: number
  imageHeight?: number
  imageSize?: number
}

/**
 * 本地图片文件 → 本次会话可用的 objectURL（上传/粘贴的"先显示本地资源"用它）。
 * 非浏览器 / 环境不支持时返回空串，调用方退回"等资源库"的老路径。
 */
function localObjectUrl(file: Blob): string {
  try {
    return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(file)
      : ''
  } catch {
    return ''
  }
}

/**
 * 写进节点 data 的图片来源字段（**唯一出口**）。
 *
 * 只写 `resourceId` 与显示地址 `url`（用户 2026-12-02 统一：不再有 imageUrl）。
 */
export function imageSourceFields(resourceId: string, displayUrl?: string): Record<string, unknown> {
  const fields: Record<string, unknown> = { resourceId }
  if (displayUrl) fields.url = displayUrl
  return fields
}

function asImageData(data: Record<string, unknown> | undefined): ImageData {
  if (!data) return {}
  return {
    url: typeof data.url === 'string' ? data.url : undefined,
    imageName: typeof data.imageName === 'string' ? data.imageName : undefined,
    imageWidth: typeof data.imageWidth === 'number' ? data.imageWidth : undefined,
    imageHeight: typeof data.imageHeight === 'number' ? data.imageHeight : undefined,
    imageSize: typeof data.imageSize === 'number' ? data.imageSize : undefined,
  }
}

/**
 * 换图后的统一写回：data + 卡片尺寸**一次写完**（用户要求"节点宽高跟图片一致"的落点）。
 *
 * 为什么收成一个函数：上传 / 裁剪 / 旋转 /（生成出图在 imageRun 里）四处都要做这件事，
 * 各写一遍必然漂移；而且"尺寸拿不到就保持原尺寸不动"这条规矩只该写一次。
 * 尺寸算不出来（图片尺寸缺失/非法）时补丁为 null → 只写 data，绝不猜一个尺寸。
 */
function writeImageData(
  ctx: ImageOpsContext,
  nodeId: string,
  data: Record<string, unknown>,
  imageWidth: unknown,
  imageHeight: unknown,
): void {
  const sizes = cardSizePatch(imageWidth, imageHeight, ctx.fitLimits?.())
  // 只写正式尺寸 size（唯一正身）：卡片镜像 data.cardWidth/cardHeight 由 nodeStore 自动补齐。
  ctx.write(nodeId, data, sizes?.size)
}

/**
 * 上传：File → 资源库（IndexedDB）→ 节点只留 resourceId + objectURL。
 *
 * - 字节进资源库、节点里不塞 base64：刷新后按 resourceId 从库里重建地址显示（不再撑大 localStorage）；
 * - 同时写 imageName / imageWidth / imageHeight / imageSize，供状态栏展示与裁剪换算；
 * - 一并把卡片尺寸按"等比 + 封顶"调成跟图片一致（用户要求：上传后节点宽高跟图片一致）；
 * - 尺寸由图片元素实测（读不到就只写 url，不猜尺寸）。
 * @returns 是否写成功（节点不存在 / 环境不支持 / 读取失败 / 没有资源库 → false）
 */
export async function uploadImage(
  ctx: ImageOpsContext,
  nodeId: string,
  file: Blob,
  transform: ImageTransform = defaultTransform,
): Promise<boolean> {
  const current = ctx.read(nodeId)
  if (!current) return false
  /**
   * 没有资源库就不可能持久化 —— 但**必须把原因写到节点上**（用户 2026-12-12「点了没反应」同类问题）。
   * 以前直接 return false：节点停在"上传中"的遮罩上，用户只能刷新页面。
   */
  if (!ctx.persistImage) {
    ctx.writeRuntime?.(nodeId, {
      runState: failedRunState('上传失败：画布没有资源服务，存不进这张图', '换一张图或重启画布后再试'),
    })
    return false
  }
  /*
   * 上传分两段（用户 2026-12-03）：① 把字节交给资源库（上传）；② 读这个地址拿尺寸（加载）。
   * 以前只有第二段有反馈，大图上传时界面完全不动。现在两段都写进 runState，
   * 全局加载层（节点壳）照常显示，不需要图片插件自己画进度条。
   */
  const fileName = typeof (file as File).name === 'string' ? (file as File).name : undefined
  /*
   * 用户 2026-12-04：本地上传时，**本地就是一份资源** —— 先把这张图显示出来，
   * 后台再慢慢往资源库传。他看到的应该是"我的图已经进来了，右上角在转小圈"，
   * 而不是整块黑/蒙版盖住、什么也看不见。
   *
   * 做法：立刻把本地 objectURL 写成节点的显示地址（runState 带 previewUrl 让节点壳
   * 切成右上角小胶囊），上传完成再换成资源库的持久地址 + 真实尺寸。
   * blob: 地址只在本次会话有效，所以它只是**过渡显示**；落盘的主字段仍是 resourceId。
   */
  const localUrl = localObjectUrl(file)
  if (localUrl) {
    /*
     * 先量本地文件，让卡片当场就是这张图的比例（用户 2026-12-04：上传期间卡片上下/左右多出黑边，
     * 根因是还拿不到宽高时卡片停在类型默认比例）。读本地 blob 是毫秒级；量不到就不写，退回老行为。
     */
    const localSize = await transform.readImageSize(localUrl).catch(() => null)
    if (localSize && localSize.width > 0 && localSize.height > 0) {
      const now = ctx.read(nodeId) ?? {}
      const measured = measuredCardSizePatch(now, localSize.width, localSize.height, ctx.fitLimits?.(), null)
      if (measured) ctx.writeMeasured?.(nodeId, { ...now, imageWidth: localSize.width, imageHeight: localSize.height }, measured.size)
    }
    ctx.writeRuntime?.(nodeId, {
      url: localUrl,
      ...(fileName ? { imageName: fileName } : {}),
      runState: uploadRunState('uploading', fileName),
    })
  } else {
    ctx.writeRuntime?.(nodeId, { runState: uploadRunState('uploading', fileName) })
  }
  let persisted: { resourceId: string; url: string } | undefined
  try {
    persisted = await ctx.persistImage(file)
  } catch (err) {
    ctx.writeRuntime?.(nodeId, {
      runState: failedRunState('上传失败：' + (err instanceof Error ? err.message : String(err)), '可以重新选择文件再试'),
    })
    return false
  }
  /**
   * 资源库没返回可用引用（没装 / 写入后 resolve 不出地址）——同样要写失败态。
   * 以前直接 return false：节点永远停在"上传中"，用户以为还在传，其实早就失败了。
   */
  if (!persisted) {
    ctx.writeRuntime?.(nodeId, {
      runState: failedRunState('上传失败：资源库没有返回可用地址', '可以重新选择文件再试'),
    })
    return false
  }
  ctx.writeRuntime?.(nodeId, {
    runState: uploadRunState('loading', fileName),
  })
  const size = await transform.readImageSize(persisted.url)
  // 过渡显示用的本地地址可以还回去了（节点马上换成资源库地址）
  if (localUrl) {
    try {
      URL.revokeObjectURL(localUrl)
    } catch {
      /* 已经失效：忽略 */
    }
  }
  // 唯一出口：resourceId 是主字段；迁移期同时写显示地址（见 imageSourceFields 注释）
  const patch: Record<string, unknown> = imageSourceFields(persisted.resourceId, persisted.url)
  const name = (file as File).name
  if (typeof name === 'string' && name) patch.imageName = name
  if (typeof (file as File).size === 'number') patch.imageSize = (file as File).size
  if (size) {
    patch.imageWidth = size.width
    patch.imageHeight = size.height
  }
  /*
   * 作品字段与“结束态”一起写（用户 2026-12-03：上传成功后加载遮罩没消失）。
   * 以前是两次独立提交（先 writeRuntime(done)、再 write(data)）：中间只要有一次落盘失败，
   * 就会出现“图已经有了、runState 还停在加载中”。现在合成一次提交，并带上 done 帧。
   */
  writeImageData(
    ctx,
    nodeId,
    { ...current, ...patch, runState: { status: 'done', progress: 100 } },
    size?.width,
    size?.height,
  )
  /* 兜底：万一节点在写入期间被删/被后台覆盖，再把运行态单独收敛一次（无节点则静默） */
  if (isNodeRunning(ctx.read(nodeId))) ctx.writeRuntime?.(nodeId, { runState: { status: 'done', progress: 100 } })
  return true
}

/**
 * 裁剪：按"图片像素坐标"的矩形裁出新图，**新建一个下游图片节点**装它（不覆盖当前节点）。
 *
 * 当前节点保持原图不动；新节点的 label 按"裁剪 N"累加取名（扫描画布取最大号+1，撤销/删中间节点后也不撞名）。
 * 建节点 + 连边（当前节点 → 新节点）包在同一个事务里：一次 undo 一起退。
 * @returns 是否写成功（节点不存在 / 没有图 / 环境不支持 / 建节点失败 → false）
 */
export async function cropImage(
  ctx: ImageOpsContext,
  nodeId: string,
  rect: Rect,
  transform: ImageTransform = defaultTransform,
): Promise<boolean> {
  const current = ctx.read(nodeId)
  const data = asImageData(current)
  // 取图口径统一：有旧地址用它，只有引用时先 resolve —— 截图/后台建的节点只有 resourceId
  const sourceUrl = ctx.displayUrlOf ? await ctx.displayUrlOf(current) : data.url
  if (!sourceUrl) return false
  const pixels = toPixelRect(rect)
  if (pixels.width <= 0 || pixels.height <= 0) return false
  /*
   * 先出占位节点，再算结果（用户口径 2026-12-03：生成类统一“新节点 + 加载态”）。
   * 以前是等图片处理完才建节点，大图裁剪时界面什么都不显示。
   */
  const placeholder = createImagePlaceholder(ctx, nodeId, '裁剪中')
  if (!placeholder) return false
  const select = ctx.tryGet?.<{ set(ids: Iterable<string>): void }>('selection')
  if (select) select.set([placeholder.id])
  const result = await transform.cropToBlob(sourceUrl, pixels, data.imageWidth ?? 0, data.imageHeight ?? 0)
  if (!result) {
    ctx.writeRuntime?.(placeholder.id, { runState: failedRunState('裁剪失败（图片读取或画布环境不支持）', '可以换个图片再试') })
    return false
  }
  if (!ctx.persistImage) {
    ctx.writeRuntime?.(placeholder.id, { runState: failedRunState('裁剪失败：没有资源库', '请检查后台连接后再试') })
    return false
  }
  ctx.writeRuntime?.(placeholder.id, { runState: uploadingToLoading('加载裁剪结果') })
  const persisted = await ctx.persistImage(result.blob)
  if (!persisted) {
    ctx.writeRuntime?.(placeholder.id, { runState: failedRunState('裁剪结果保存失败', '可以重试一次') })
    return false
  }
  const cropData: Record<string, unknown> = {
    ...imageSourceFields(persisted.resourceId, persisted.url),
    imageWidth: result.width,
    imageHeight: result.height,
    imageName: placeholder.label,
  }
  /* 结果写进**同一个占位节点**：节点早已出现，这里只补资源与尺寸（一次撤销退干净） */
  const merged = { ...(ctx.read(placeholder.id) ?? {}), ...cropData }
  writeImageData(ctx, placeholder.id, merged, result.width, result.height)
  ctx.writeRuntime?.(placeholder.id, { runState: { status: 'done', progress: 100 } })
  return true
}

/**
 * 旋转：顺时针转 90°（图片像素级重绘，不是 CSS 旋转），原地替换（新字节进资源库）。
 * 90°/270° 会交换宽高，一并写回，后续裁剪才不会错位。
 * @returns 是否写成功
 */
export async function rotateImage(
  ctx: ImageOpsContext,
  nodeId: string,
  transform: ImageTransform = defaultTransform,
): Promise<boolean> {
  const current = ctx.read(nodeId)
  const sourceUrl = ctx.displayUrlOf ? await ctx.displayUrlOf(current) : asImageData(current).url
  if (!sourceUrl) return false
  /* 旋转也是“生成类”：先给节点挂加载态，算完再换图（用户口径 2026-12-03） */
  ctx.writeRuntime?.(nodeId, { runState: { status: 'running', local: true, label: '处理中', message: '正在旋转图片…', startedAt: Date.now() } })
  const result = await transform.rotateToBlob(sourceUrl, 90)
  if (!result) {
    ctx.writeRuntime?.(nodeId, { runState: failedRunState('旋转失败（图片读取或画布环境不支持）', '可以换个图片再试') })
    return false
  }
  if (!ctx.persistImage) {
    ctx.writeRuntime?.(nodeId, { runState: failedRunState('旋转失败：没有资源库', '请检查后台连接后再试') })
    return false
  }
  const persisted = await ctx.persistImage(result.blob)
  if (!persisted) {
    ctx.writeRuntime?.(nodeId, { runState: failedRunState('旋转结果保存失败', '可以重试一次') })
    return false
  }
  // 90°/270° 宽高互换 → 卡片跟着新比例重算（旋转也该"节点宽高跟图片一致"）
  writeImageData(ctx, nodeId, {
    ...ctx.read(nodeId),
    ...imageSourceFields(persisted.resourceId, persisted.url),
    imageWidth: result.width,
    imageHeight: result.height,
    imageSize: undefined,
  }, result.width, result.height)
  ctx.writeRuntime?.(nodeId, { runState: { status: 'done', progress: 100 } })
  return true
}

/**
 * 下载：把当前图片按清洗后的文件名另存（浏览器触发下载）。
 * 非浏览器环境返回 false。
 */
export function downloadImageNode(
  ctx: ImageOpsContext,
  nodeId: string,
  transform: ImageTransform = defaultTransform,
): Promise<boolean> {
  const data = asImageData(ctx.read(nodeId))
  return (async () => {
    const sourceUrl = ctx.displayUrlOf ? await ctx.displayUrlOf(ctx.read(nodeId)) : data.url
    if (!sourceUrl) return false
    return transform.downloadImage(sourceUrl, downloadFileName(data.imageName))
  })()
}

/** 状态栏文案（文件名 / 尺寸·大小）——组件直接用，避免文案散在模板里 */

// ==================== 绘制保存 ====================

/**
 * 绘制保存：按会话笔迹生成两张图（蒙版 + 挖洞结果），新建两个 image 节点，
 * 都从原图连过来（一次撤销整体回退）。原图不动。
 *
 * 蒙版坐标系 = 归一化（0~1，相对卡片），保存时按蒙版尺寸（原图像素）换算；
 * 笔刷半径也按「半径/卡片宽」的比值存，所以卡片被拖大拖小不影响结果。
 *
 * 蒙版尺寸取原图真实像素（resolveRef 后读位图尺寸），退化到显示尺寸（data.imageWidth/imageHeight）。
 */
export interface PaintSaveInput {
  /** 归一化笔迹（浮层草稿，见 imagePaint.PaintStroke） */
  strokes: PaintStroke[]
}

export async function paintImageNodes(
  ctx: ImageOpsContext,
  nodeId: string,
  input: PaintSaveInput,
): Promise<boolean> {
  const current = ctx.read(nodeId)
  const data = asImageData(current)
  if (!current) return false
  if (!ctx.persistImage) return false
  if (!ctx.transaction) return false
  // 取原图地址（裁剪/扩展/下载同一条口径）
  const sourceUrl = ctx.displayUrlOf ? await ctx.displayUrlOf(current) : data.url
  if (!sourceUrl) return false
  // 没有笔迹就不生成（避免保存出一个全透明的空结果）
  const strokes = input.strokes
  if (strokes.length === 0) return false

  // 蒙版尺寸：优先按原图真实像素（读位图），拿不到再退到显示尺寸
  let maskW = data.imageWidth ?? 0
  let maskH = data.imageHeight ?? 0
  if (maskW <= 0 || maskH <= 0) {
    const size = await readImageSize(sourceUrl)
    if (size) {
      maskW = size.width
      maskH = size.height
    }
  }
  if (maskW <= 0 || maskH <= 0) return false

  // 生成两张图
  const maskBlob = await renderMaskBlob(strokes, maskW, maskH)
  if (!maskBlob) return false
  const result = await renderResultBlob(sourceUrl, strokes, maskW, maskH)
  if (!result || !result.blob) return false

  // 存资源库
  const maskPersisted = await ctx.persistImage(maskBlob)
  const resultPersisted = await ctx.persistImage(result.blob)
  if (!maskPersisted || !resultPersisted) return false

  // 定位：结果图贴原图右侧，蒙版再往右一格（宽度按结果图实际宽算，不叠在一起）
  const source = ctx.listNodes?.()?.find((n) => n.id === nodeId)
const sourceWidth = source?.size?.w ?? MIN_CARD_WIDTH
  const y = source?.position.y ?? 0
  const baseName = (source?.data?.label as string | undefined) || ''
  const base = baseName.replace(/\s*\d+$/, '') || '图片'
  try {
    return ctx.transaction('paint-save', (tx) => {
      const resultId = tx.createNode('image', { x: (source?.position.x ?? 0) + sourceWidth + PAINT_NODE_GAP, y }, {
        label: base + ' 结果',
        ...imageSourceFields(resultPersisted.resourceId, resultPersisted.url),
        imageWidth: result.width,
        imageHeight: result.height,
        imageName: base + ' 结果',
      })
      const maskId = tx.createNode('image', { x: (source?.position.x ?? 0) + sourceWidth + PAINT_NODE_GAP * 2 + result.width, y }, {
        label: base + ' 蒙版',
        ...imageSourceFields(maskPersisted.resourceId, maskPersisted.url),
        imageWidth: maskW,
        imageHeight: maskH,
        imageName: base + ' 蒙版',
      })
      tx.connectEdge({ source: nodeId, target: resultId, sourceHandle: 'source', targetHandle: 'target' })
      tx.connectEdge({ source: nodeId, target: maskId, sourceHandle: 'source', targetHandle: 'target' })
      return true
    }) ?? false
  } catch {
    return false
  }
}

/** 绘制结果与原图右边缘的间隔（与裁剪的 CROP_NODE_GAP 同一套规矩） */
export const PAINT_NODE_GAP = 100

/** 状态栏文案（文件名 / 尺寸·大小）——组件直接用，避免文案散在模板里 */
export function readImageSummary(data: Record<string, unknown> | undefined): { name: string; meta: string } {
  const img = asImageData(data)
  return {
    name: img.imageName || '未命名图片',
    meta: describeImageMeta({ width: img.imageWidth, height: img.imageHeight, size: img.imageSize }),
  }
}

/** 「加素材」时新节点相对本节点的偏移（与 v1 一致：摆在左边同一水平线上） */
export const SOURCE_NODE_OFFSET = { x: -260, y: 0 }

/** 裁剪出的新节点与原图右边缘的间隔（用户要求：别贴太近，留 100px） */
export const CROP_NODE_GAP = 100

/**
 * 从源图片新建下游节点时的落点（右 → 下 → 左 → 上，避让已有节点）。
 * 与 media.addNode 共用 canvas-render 的同一个纯函数，避免各插件抄一份偏移后又漂移。
 */
function placeAcrossSource(
  ctx: ImageOpsContext,
  sourceId: string,
  source: { id: string; type: string; position: { x: number; y: number }; data?: Record<string, unknown>; size?: { w: number; h: number } } | undefined,
  pixel: { w: number; h: number },
  gap: number,
): { x: number; y: number } {
  const nodes = ctx.listNodes?.() ?? []
  const rectOf = (n: (typeof nodes)[number]) => ({
    id: n.id,
    x: n.position.x,
    y: n.position.y,
    // 尺寸只读 node.size（缺失才用兜底常量）
    w: n.size?.w ?? MIN_CARD_WIDTH,
    h: n.size?.h ?? 240,
  })
  const size = cardSizePatch(pixel.w, pixel.h, ctx.fitLimits?.())?.size ?? { w: MIN_CARD_WIDTH, h: 240 }
  return placeAdjacent({
    size,
    source: source ? rectOf(source) : null,
    // 源节点也进障碍：视口装不下时宁可出屏，也不能把新图压在原图上。
    obstacles: nodes.map(rectOf),
    gap,
  })
}

/** 裁剪节点名的前缀（扫描/生成都用它） */
export const CROP_LABEL_PREFIX = '裁剪'

/**
 * 下一个可用的裁剪节点名：扫描现有 image 节点里"裁剪 N"的 N，取最大值 + 1。
 *
 * 为什么不存计数器：计数器要么进 data（污染节点数据）、要么在插件内存里（撤销/刷新后与画布对不上）。
 * 扫描是幂等的：不管撤销几次、删掉中间哪个，算出来的名字都不会和画布上的撞车。
 * 第一个叫「裁剪」，第二个起叫「裁剪 2」「裁剪 3」……
 */
export function nextCropLabel(
  nodes: Array<{ type: string; data?: Record<string, unknown> }>,
): string {
  let max = 0
  const re = new RegExp('^' + CROP_LABEL_PREFIX + '\\s*(\\d+)$')
  const used = new Set<string>()
  for (const n of nodes) {
    if (n.type !== 'image') continue
    const label = (n.data as Record<string, unknown> | undefined)?.label
    if (typeof label !== 'string') continue
    used.add(label.trim())
    const m = re.exec(label.trim())
    if (!m) continue
    const num = Number.parseInt(m[1], 10)
    if (!Number.isNaN(num) && num > max) max = num
  }
  // 画布上已经有裸的「裁剪」→ 这次必须带号（从 2 起），不跟它撞车
  if (used.has(CROP_LABEL_PREFIX)) {
    const n = max + 1 === 1 ? 2 : max + 1
    return CROP_LABEL_PREFIX + ' ' + String(n)
  }
  // 第一个裁剪节点：光秃秃的「裁剪」，不带号
  return max === 0 ? CROP_LABEL_PREFIX : CROP_LABEL_PREFIX + ' ' + String(max + 1)
}

/**
 * 确认扩展：把画面往外扩出一圈透明画布，**新建下游图片节点并连边**（原图不动）。
 *
 * 与裁剪同一套模式（用户口径 2026-10-30）：确认后新节点 + 原图→新节点连线，
 * 原图永远保留。新节点摆在原图右侧（右缘 + CROP_NODE_GAP，与裁剪/绘制同一套间距）。
 *
 * 两点刻意的不做：
 * - **扩展没实际变大就不建节点**（用户把框又拖回去了）：写一条空历史只是噪音；
 * - 建节点与连边走 createNodeWithEdge（内部 graph.transaction）：一次撤销整体回退。
 *
 * @returns 是否写成功（节点不存在 / 没有图 / 环境不支持 / 没实际扩大 → false）
 */
export async function expandImageNode(
  ctx: ImageOpsContext,
  nodeId: string,
  rect: Rect,
  io: ExpandBitmapIO = defaultExpandIO,
): Promise<boolean> {
  const current = ctx.read(nodeId)
  const data = asImageData(current)
  if (!data.imageWidth || !data.imageHeight) return false
  const sourceUrl = ctx.displayUrlOf ? await ctx.displayUrlOf(current) : data.url
  if (!sourceUrl) return false
  // 没实际扩大（框仍包着原图尺寸）→ 不写库，避免一条什么都没改的历史
  if (!isExpandEffective(rect, data.imageWidth, data.imageHeight)) return false
  const result = await expandImage(sourceUrl, rect, data.imageWidth, data.imageHeight, io)
  if (!result) return false
  if (!ctx.persistImage) return false
  const persisted = await ctx.persistImage(result.blob)
  if (!persisted) return false

  // 定位与命名：完全照抄裁剪的模式（右缘 + 间隔；「扩展」名字与「裁剪」互不干扰，
  // 扫描/累加用同一条规则，撤销/删中间节点后也不撞名）
  const source = ctx.listNodes?.()?.find((n) => n.id === nodeId)
  const position = placeAcrossSource(ctx, nodeId, source, { w: result.width, h: result.height }, CROP_NODE_GAP)
  const label = nextExpandLabel(
    (ctx.listNodes?.() ?? []).map((n) => ({ type: n.type, data: n.data ?? {} })),
  )
  const expandData: Record<string, unknown> = {
    label,
    ...imageSourceFields(persisted.resourceId, persisted.url),
    imageWidth: result.width,
    imageHeight: result.height,
    imageName: label,
  }
  // 原子性/校验/连边统一交给 createNodeWithEdge（内部 graph.transaction：一次撤销退干净）
  // 原图是上游、扩展结果是下游（用户拖线方向：从原图拉到空白处出新图）
  const newId = ctx.createNodeWithEdge?.('image', position, expandData, nodeId, 'targetToNew')
  return typeof newId === 'string' && newId.length > 0
}

/** 扩展节点名的前缀（与「裁剪」同一套规则，名字空间互不干扰） */
export const EXPAND_LABEL_PREFIX = '扩展'

/**
 * 下一个可用的扩展节点名：与 nextCropLabel 同一条规则，只把前缀换成「扩展」。
 * 抽成独立函数而不是共用参数化版本：两处名字空间故意隔离，「扩展」绝不叫成「裁剪 2」。
 */
export function nextExpandLabel(
  nodes: Array<{ type: string; data?: Record<string, unknown> }>,
): string {
  let max = 0
  const re = new RegExp('^' + EXPAND_LABEL_PREFIX + '\\s*(\\d+)$')
  const used = new Set<string>()
  for (const n of nodes) {
    if (n.type !== 'image') continue
    const label = (n.data as Record<string, unknown> | undefined)?.label
    if (typeof label !== 'string') continue
    used.add(label.trim())
    const m = re.exec(label.trim())
    if (!m) continue
    const num = Number.parseInt(m[1], 10)
    if (!Number.isNaN(num) && num > max) max = num
  }
  if (used.has(EXPAND_LABEL_PREFIX)) {
    const n = max + 1 === 1 ? 2 : max + 1
    return EXPAND_LABEL_PREFIX + ' ' + String(n)
  }
  return max === 0 ? EXPAND_LABEL_PREFIX : EXPAND_LABEL_PREFIX + ' ' + String(max + 1)
}

/**
 * 加素材：把一张本地图片变成"连进本节点的上游素材"。
 *
 * 为什么要单独这层：面板点加号要的不是"换掉本节点的图"（那是上传），而是**新建一个上游图片节点并连到本节点**
 * —— 它随后会出现在素材行里、能被 @ 引用、能作为生成输入。
 *
 * 关键点（顺序不能反）：**先把文件存进资源库、再建节点**。先建后存会在存失败时留下一个空图节点，
 * 用户看到"点了加号多出来一个空框"。
 *
 * @param at 新节点位置（调用方按本节点位置算好；不传则落在本节点左侧 SOURCE_NODE_OFFSET）
 * @returns 新节点 id；失败（读文件失败 / 节点不存在 / 建不出来）返回 null
 */
export async function addSourceNode(
  ctx: ImageOpsContext,
  targetId: string,
  file: Blob,
  at?: { x: number; y: number },
  transform: ImageTransform = defaultTransform,
): Promise<string | null> {
  if (!ctx.createNodeWithEdge || !ctx.read(targetId)) return null

  if (!ctx.persistImage) return null
  const persisted = await ctx.persistImage(file)
  if (!persisted) return null

  const size = await transform.readImageSize(persisted.url)
  const data: Record<string, unknown> = imageSourceFields(persisted.resourceId, persisted.url)
  const name = (file as File).name
  if (typeof name === 'string' && name) data.imageName = name
  if (typeof (file as File).size === 'number') data.imageSize = (file as File).size
  if (size) {
    data.imageWidth = size.width
    data.imageHeight = size.height
  }

  const target = ctx
    .listNodes?.()
    ?.find((n) => n.id === targetId)
  const position = at ?? {
    x: (target?.position.x ?? 0) + SOURCE_NODE_OFFSET.x,
    y: (target?.position.y ?? 0) + SOURCE_NODE_OFFSET.y,
  }

  // 容量/挤出/校验**不在这里算**：统一入口 graph.connectEdge 已经做了（校验 → 满额挤老边 → 落边）。
  // 这里以前自己调 oldestIncomingToEvict 算一遍，跟内核的判定漂移过（handle 匹配 bug）。
  return ctx.createNodeWithEdge('image', position, data, targetId)
}
