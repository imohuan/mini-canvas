/**
 * resourceRefs —— 「资源引用 ↔ 地址」与「节点类型 → 地址字段」的唯一实现（纯函数，零 Vue / 零 DOM）。
 *
 * ## 为什么要有这个文件
 *
 * 同一件事以前散在很多地方各写一份：后台拼地址、前端反解引用、每张映射表各记一套，
 * 结果必然漂移 —— 2026-11-20 的「图片 17 重新生成还是旧图」就是地址换了、引用没换造成的。
 * 规则只此一处，别的包要么 import，要么（产物必须自包含的插件）就地复制并由测试逐字比对。
 *
 * ## 数据契约
 *
 * - 节点长期只保存**引用**（`<画布id>/<hashName>`，例如 `default/181b08e5281278b6.jpeg`）；
 * - **地址**是引用的投影：`/api/canvases/<画布id>/resources/<hashName>`，现用现推，不另存一份。
 */

/** 资源地址前缀（同源相对路径；不带 origin，换机器/换端口都不失效） */
export const CANVAS_RESOURCE_PATH = '/api/canvases/'

/** 资源名白名单：内容寻址（16 位十六进制）或覆盖槽位（slot-…），都可带白名单扩展名 */
const RESOURCE_NAME_RE = /^([0-9a-f]{16}|slot-[A-Za-z0-9_-]{1,64})(\.[a-z0-9]+)?$/i
/** 画布 id 白名单（与路由/存储同口径） */
const CANVAS_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/** 这个字符串像不像一个合法资源名（哈希或槽位） */
export function isResourceName(name: string): boolean {
  return RESOURCE_NAME_RE.test(name)
}

/** 这个字符串是不是一个合法**逻辑引用** `<画布id>/<资源名>`（不含 URL 形态） */
export function isResourceRef(ref: string): boolean {
  const s = (ref ?? '').trim()
  const i = s.indexOf('/')
  if (i <= 0 || i !== s.lastIndexOf('/')) return false
  return CANVAS_ID_RE.test(s.slice(0, i)) && isResourceName(s.slice(i + 1))
}

/**
 * 引用 `<画布id>/<hashName>` → 可访问地址。
 * 形状不对（空、多段斜杠、段名非法）返回 undefined —— 不猜。
 */
export function resourceUrlOfRef(ref: string): string | undefined {
  const s = (ref ?? '').trim()
  if (!s) return undefined
  const i = s.indexOf('/')
  if (i <= 0 || i !== s.lastIndexOf('/')) return undefined
  const canvasId = s.slice(0, i)
  const name = s.slice(i + 1)
  if (!CANVAS_ID_RE.test(canvasId) || !isResourceName(name)) return undefined
  return CANVAS_RESOURCE_PATH + canvasId + '/resources/' + name
}

/**
 * 同源资源地址 → 引用 `<画布id>/<hashName>`。
 *
 * 宽容度说明：允许带 origin（绝对地址）与 `?v=` 版本号 —— 这两者在真实数据里都出现过
 *（旧存档的绝对地址、产物字段的防缓存版本号）。外站地址与资产库地址（`/api/assets/…`）不认识，返回 undefined。
 */
export function resourceRefOfUrl(url: string): string | undefined {
  const s = String(url ?? '').trim().split('?')[0].split('#')[0]
  if (!s) return undefined
  const i = s.indexOf(CANVAS_RESOURCE_PATH)
  if (i < 0) return undefined
  const rest = s.slice(i + CANVAS_RESOURCE_PATH.length)
  const sep = '/resources/'
  const j = rest.indexOf(sep)
  if (j <= 0) return undefined
  const canvasId = rest.slice(0, j)
  const name = rest.slice(j + sep.length)
  if (name.includes('/') || !CANVAS_ID_RE.test(canvasId) || !isResourceName(name)) return undefined
  return canvasId + '/' + name
}

/**
 * **唯一的媒体地址字段**（用户 2026-12-02 拍板：不再分 imageUrl / videoUrl / audioUrl …）。
 *
 * 任何节点、任何类型（图片 / 视频 / 音频 / 3D / 可视化 / 新类型）的产物地址都写在这里，
 * 长期正身仍是 `resourceId`，`url` 只是它在本次会话里的显示投影。
 * 没有按类型分表的映射 —— 新增节点类型不需要改这里。
 */
export const MEDIA_URL_FIELD = 'url'

/** 已知媒体地址字段（只有 `url` 一个；保留数组形态给遍历调用方） */
export const RESOURCE_URL_FIELDS = [MEDIA_URL_FIELD] as const

/** 媒体地址字段的字面量联合（落盘清理、归属修复按它遍历） */
export type ResourceUrlField = (typeof RESOURCE_URL_FIELDS)[number]

/**
 * 某节点恢复 / 写入产物时的地址字段。
 *
 * 统一后只有 `url` 一个：不再按节点类型查表（新增类型不用改这里）。
 */
export function mediaUrlFieldsOf(_node?: { type?: string; data?: Record<string, unknown> }): string[] {
  return [MEDIA_URL_FIELD]
}

/** 节点类型的产物地址字段（后台写产物用）。统一后恒为 `url`。 */
export function mediaUrlFieldOf(_nodeType?: string): string {
  return MEDIA_URL_FIELD
}

/**
 * 地址 / 字段 → 资源种类（决定落盘分类与解析后端）。
 *
 * 字段名不再区分类型（恒为 url），所以先按**地址本身**的后缀认；认不出才退回
 * 节点类型的惯例（视频节点 → video、音频节点 → audio，其余 → image）。
 */
export function mediaKindOf(
  nodeType: string | undefined,
  value?: string,
): 'image' | 'video' | 'audio' {
  const byExt = value ? mediaKindOfName(value) : null
  if (byExt) return byExt
  if (nodeType === 'video') return 'video'
  if (nodeType === 'audio') return 'audio'
  return 'image'
}

/** 按文件名 / 地址后缀认种类；认不出返回 null（不猜） */
export function mediaKindOfName(name: string): 'image' | 'video' | 'audio' | null {
  const ext = (String(name ?? '').match(/\.([a-z0-9]+)(?:\?|#|$)/i)?.[1] ?? '').toLowerCase()
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg'].includes(ext)) return 'image'
  if (['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi'].includes(ext)) return 'video'
  if (['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'].includes(ext)) return 'audio'
  return null
}

/**
 * 产物文件名 → 内容类型。
 *
 * 与各节点插件的 `outputTypeForName` 同一口径（认不出当图片），但**多认**视频/音频的少量常见后缀
 * （m4v / mkv / aac / flac / opus）—— 以前后台把这些算视频、UI 却当图片，端口类型就错了。
 */
export function mediaTypeOfName(name: string): 'image' | 'video' | 'audio' | 'text' {
  const ext = (String(name ?? '').match(/\.([a-z0-9]+)(?:\?|$)/i)?.[1] ?? '').toLowerCase()
  if (['mp4', 'webm', 'mov', 'm4v', 'mkv'].includes(ext)) return 'video'
  if (['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'].includes(ext)) return 'audio'
  if (['txt', 'md', 'json', 'csv'].includes(ext)) return 'text'
  return 'image'
}

/**
 * 能直接交给 <img> / <video> / 纹理加载器的地址（http(s) / blob / data / 同源根路径）。
 *
 * 历史原因：有一代写入方把**已解析好的地址**塞进了 resourceId。读到这种值时不必再问资源服务
 * （问了也只会原样回来，还可能因为 HEAD 失败反而取不到）。
 */
export function isDisplayUrl(value: string): boolean {
  return /^(?:[a-z]+:)?\/\//i.test(value) || /^(?:blob:|data:)/i.test(value) || value.startsWith('/')
}

/** 只认「按名字取服务」这一件事（插件 ctx 与渲染上下文都满足；用 unknown 兼容泛型 tryGet） */
export interface ResourceResolverLike {
  tryGet?(name: string): unknown
  get?(name: string): unknown
}

/** 资源服务里解析要用到的最小形状（各节点插件共用） */
export interface ResourceResolvePort {
  resolve(ref: string): Promise<string | undefined>
}

/** 从 ctx 取资源服务；取不到 / 没有 resolve 返回 undefined（极简宿主、单测桩） */
export function resourceResolvePort(
  ctx: ResourceResolverLike | undefined,
): ResourceResolvePort | undefined {
  if (!ctx) return undefined
  const port = (typeof ctx.tryGet === 'function'
    ? ctx.tryGet('resources')
    : typeof ctx.get === 'function'
      ? ctx.get('resources')
      : undefined) as ResourceResolvePort | undefined
  return port && typeof port.resolve === 'function' ? port : undefined
}

/** 节点 data 里的「引用 + 显示地址」两件套（迁移期并存） */
export interface MediaSourceFields {
  /** 持久资源引用（目标形态，唯一应当长期保存的字段） */
  resourceId: string
  /** 显示地址（`data.url`，资源引用的本轮投影） */
  url: string
}

/** 读节点上的引用与显示地址；都不是字符串时给空串 */
export function readMediaSourceFields(data: Record<string, unknown> | undefined): MediaSourceFields {
  const resourceId = typeof data?.resourceId === 'string' ? data.resourceId : ''
  const url = typeof data?.[MEDIA_URL_FIELD] === 'string' ? (data[MEDIA_URL_FIELD] as string) : ''
  return { resourceId, url }
}

/**
 * 节点 data → 「当前能直接放出来的地址」。**图片 / 视频 / 音频 / 对比 / 3D / 网格切分都走这一处。**
 *
 * 顺序固定：引用 → 资源服务 resolve → 回退 `data.url`；两者都没有给空串。
 * 结果只用于渲染，调用方**不得写回 data**（"只存引用"这条规矩靠这一点成立）。
 *
 * 为什么必须收成一处：以前 image / image-compare / 3d-preview 各写一份，连"引用本身已经是地址"
 * 这种兜底都只有 3D 那份有 —— 同一种数据在不同节点上表现不同，最难查。
 */
export async function resolveMediaSrc(
  ctx: ResourceResolverLike | undefined,
  data: Record<string, unknown> | undefined,
): Promise<string> {
  const { resourceId, url } = readMediaSourceFields(data)
  if (!resourceId) return url
  // 旧写入方可能把"已解析好的地址"塞进引用：那它本身就是地址，别再问资源服务。
  if (isDisplayUrl(resourceId)) return resourceId
  const port = resourceResolvePort(ctx)
  if (port) {
    try {
      const url = await port.resolve(resourceId)
      if (url) return url
    } catch {
      // 资源服务异常按"取不到"处理，下面回退 data.url（不能让整张卡片渲染失败）
    }
  }
  return url
}
