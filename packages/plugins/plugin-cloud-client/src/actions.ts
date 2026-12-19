/**
 * 清单 → 底栏动作的注册（**这就是"注册 UI"的全部**：注册的是数据，画的是底栏）。
 *
 * 三个关键点：
 * 1. **字段名要换算**：后端用 nodeTypes，底栏用 types。漏了这一步，
 *    底栏会认为"所有节点类型都适用" —— 图片模型会出现在文本节点上。
 * 2. **刷新用全量重建**：重拉清单后先按上次的 id 集合把**已消失**的动作摘掉，再注册新的。
 * 3. 不做第 2 步的话，后台删掉的模型会永远留在下拉里、点下去必然失败。
 *
 * 零 Vue：底栏的皮（NodeBottomBar）本来就订阅了 node/bar 场，一广播它自己就重画。
 */
import type { ServerAction } from './apiTypes.js'

/** 底栏动作的形状（只用得到的那几个字段） */
export interface BarActionLike {
  id: string
  /** 底栏字段名（后端叫 nodeTypes） */
  types?: string[]
  title: string
  /** provider 自带的图标：SVG 字符串或 data:image/…;base64,… */
  icon?: string
  description?: string
  group?: string
  order?: number
  needsPrompt?: boolean
  promptBinding?: 'none' | 'text'
  fields?: unknown[]
  /** provider 自带的提示词模板（进预设面板的「Provider」分类） */
  templates?: unknown[]
  /** provider 自带的 HTML 配置面板（沙箱 iframe 渲染） */
  panelHtml?: string
  /** 所属平台的图标（动作与品牌都认不出时兜底，用户口径 2026-11-10） */
  providerIcon?: string
  /** 所属平台的来源信息（底栏菜单显示「由哪个插件提供」） */
  providerId?: string
  providerTitle?: string
  providerOrigin?: 'user' | 'plugin' | 'builtin'
  providerFile?: string
  providerOwner?: { kind: 'plugin'; id: string; title?: string }
  /** 所属平台的账号清单（多于一个才带；底栏在模型行右侧出「账号」二级菜单） */
  accounts?: Array<{ id: string; name?: string }>
  /** 平台默认账号 id（不选号时用它） */
  defaultAccount?: string
  pollIntervalMs?: number
  pollTimeoutMs?: number
  /** 状态由外部管（后台会写节点进度）—— 底栏据此不写本地 runState */
  externalRunState?: boolean
  /**
   * 这条动作能否取消（后台按「动作声明了 cancel」算出来）。
   * 底栏取消按钮据此显示 —— 不能取消的动作不给点了没反应的按钮。
   */
  cancellable?: boolean
  /** 下拉标题由 provider 算（要问后台 /api/actions/labels）；不标就不发请求 */
  hasSelectLabel?: boolean
  /** 发送按钮文案由 provider 算（同上） */
  hasSendLabel?: boolean
  /**
   * 这条动作收哪些参考素材（用户 2026-12-03）。
   *
   * 视频节点本身图片 / 视频 / 音频都能连，但单个模型往往只吃一部分。
   * 由云端的 caps 换算过来，底栏据此把不收的素材灰掉、拦住落点。
   */
  accepts?: string[]
  /** 各类素材上限（同样来自 caps；只用于提示与拦超量） */
  maxRefs?: Record<string, number>
  run?: (...args: never[]) => unknown
  resume?: (...args: never[]) => unknown
  onCancel?: (...args: never[]) => unknown
}

/**
 * 换算一条动作。
 *
 * run / resume / onCancel 由调用方注入（它们要发 HTTP，是插件的事；
 * 这里只管把"声明"翻译成底栏认识的形状）。
 */
export function toBarAction(
  def: ServerAction,
  handlers: Pick<BarActionLike, 'run' | 'resume' | 'onCancel'>,
): BarActionLike {
  const out: BarActionLike = {
    id: def.id,
    title: def.title,
    ...(def.description !== undefined ? { description: def.description } : {}),
    ...(typeof def.icon === 'string' && def.icon.trim() !== '' ? { icon: def.icon } : {}),
    ...(def.group !== undefined ? { group: def.group } : {}),
    ...(def.order !== undefined ? { order: def.order } : {}),
    ...(def.needsPrompt !== undefined ? { needsPrompt: def.needsPrompt } : {}),
    ...(def.promptBinding !== undefined ? { promptBinding: def.promptBinding } : {}),
    ...(Array.isArray(def.fields) ? { fields: def.fields } : {}),
    ...(Array.isArray(def.templates) ? { templates: def.templates } : {}),
    ...(typeof def.panelHtml === 'string' && def.panelHtml.trim() !== ''
      ? { panelHtml: def.panelHtml }
      : {}),
  ...(typeof def.providerIcon === 'string' && def.providerIcon.trim() !== ''
    ? { providerIcon: def.providerIcon }
    : {}),
  ...(typeof def.providerId === 'string' && def.providerId ? { providerId: def.providerId } : {}),
  ...(typeof def.providerTitle === 'string' && def.providerTitle ? { providerTitle: def.providerTitle } : {}),
  ...(def.providerOrigin === 'user' || def.providerOrigin === 'plugin' || def.providerOrigin === 'builtin'
    ? { providerOrigin: def.providerOrigin }
    : {}),
  ...(typeof def.providerFile === 'string' && def.providerFile ? { providerFile: def.providerFile } : {}),
  ...(def.providerOwner && typeof def.providerOwner === 'object'
    ? { providerOwner: def.providerOwner }
    : {}),
  ...(def.cancellable === true ? { cancellable: true } : {}),
  /*
   * 文案函数的**存在标记**（用户 2026-11-17）。
   *
   * provider 的函数过不了 JSON，后台只下发 hasSelectLabel / hasSendLabel；
   * 底栏看到标记才去问 /api/actions/labels。不标就一个请求都不发。
   */
  ...(def.hasSelectLabel === true ? { hasSelectLabel: true } : {}),
  ...(def.hasSendLabel === true ? { hasSendLabel: true } : {}),
  }

  /**
   * caps → accepts / maxRefs（用户 2026-12-03）。
   *
   * 视频节点本身图片 / 视频 / 音频都能连，但具体模型未必都吃。
   * 后端 provider 已经声明了每类上限（0 或没写 = 不收），这里换算成底栏认识的形状：
   * 只保留上限大于 0 的类型，于是「这个模型不收音频」在拖拽时当场就能拦住。
   * 一条都没声明时不写这两个字段，底栏回落到按节点类型判断（老行为不变）。
   */
  const caps = def.caps && typeof def.caps === 'object' ? def.caps : undefined
  if (caps) {
    const limits: Record<string, number> = {}
    /**
     * provider 有没有真的写上限字段（写 0 也算写了）。
     * 用来区分「三个都写 0 = 这些都不要」和「一个都没写 = 不限制」。
     */
    let declared = false
    const put = (kind: string, n: unknown): void => {
      if (typeof n !== 'number' || !Number.isFinite(n)) return
      declared = true
      if (n > 0) limits[kind] = Math.floor(n)
    }
    put('image', caps.maxReferenceImages)
    put('video', caps.maxReferenceVideos)
    put('audio', caps.maxReferenceAudios)
    put('text', caps.maxReferenceTexts)
    const explicit = Array.isArray(caps.accepts)
      ? caps.accepts.filter((k): k is string => typeof k === 'string' && k !== '')
      : []
    if (explicit.length > 0) out.accepts = [...new Set(explicit)]
    else if (declared) {
      /*
       * 由「媒体上限」推出来的收件类型，必须把 text 算进去。
       *
       * 文本不是一种可上传资源，它是直接拼进提示词的正文；视频节点本来也接受文本连线。
       * 早先这里只把写了上限的媒体放进 accepts，于是 provider 声明「图片 9 张」时
       * accepts 变成 ['image']，用户连一个文本节点就被判成「模型不支持文本输入」，
       * 卡片标红、连线变红、发送被拦 —— 全是误伤（2026-12-03 审查实测）。
       *
       * 显式写 caps.accepts 的仍按 provider 自己的说法来，不在这里替它加。
        * 三个都写 0 时这里会只剩 text：那正是「素材一种都不收，只剩文字」的意思。
       */
      out.accepts = [...new Set([...Object.keys(limits), 'text'])]
    }
    if (Object.keys(limits).length > 0) out.maxRefs = limits
  }
  /*
   * 多账号：清单必须原样带下去（用户 2026-11-10 反馈「二级菜单还没做」）。
   *
   * 之前这里只挑了固定几个字段，`accounts` 被悄悄丢掉 —— 后台明明给了两个号，
   * 底栏的模型行拿不到清单，自然画不出账号二级菜单。
   * 只认形状完整的数组：后台没带 / 脏数据时当作「没有账号信息」，面板退化成单号。
   */
  if (Array.isArray(def.accounts) && def.accounts.length > 0) {
    out.accounts = def.accounts
      .filter((a): a is { id: string; name?: string } => Boolean(a) && typeof (a as { id?: unknown }).id === 'string')
      .map((a) => ({ id: a.id, ...(typeof a.name === 'string' && a.name ? { name: a.name } : {}) }))
  }
  if (typeof def.defaultAccount === 'string' && def.defaultAccount) {
    out.defaultAccount = def.defaultAccount
  }
  // 字段名换算：nodeTypes → types
  if (Array.isArray(def.nodeTypes) && def.nodeTypes.length > 0) out.types = [...def.nodeTypes]
  // 后端动作自己声明的轮询节奏（长视频不能被共享的短超时误杀）
  if (typeof def.pollIntervalMs === 'number') out.pollIntervalMs = def.pollIntervalMs
  if (typeof def.pollTimeoutMs === 'number') out.pollTimeoutMs = def.pollTimeoutMs
  if (def.externalRunState === true) out.externalRunState = true
  return { ...out, ...handlers }
}

/**
 * 算"这次要摘掉哪些、要注册哪些"。
 *
 * toRemove 是**上次有、这次没有**的 id（必须摘掉，否则是幽灵菜单项）；
 * toRegister 是这次全部的动作（同 id 注册 = 替换，所以不必区分"新增"与"改了"）。
 */
export function diffActions(
  previousIds: readonly string[],
  next: readonly ServerAction[],
): { toRemove: string[]; toRegister: ServerAction[] } {
  const nextIds = new Set(next.map((a) => a.id))
  const toRemove = previousIds.filter((id) => !nextIds.has(id))
  return { toRemove, toRegister: [...next] }
}

/** 把动作按节点类型分组（诊断 / 测试用）；没声明 types 的归到 *（全类型） */
export function groupByNodeType(actions: readonly ServerAction[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const a of actions) {
    const types = a.nodeTypes && a.nodeTypes.length > 0 ? a.nodeTypes : ['*']
    for (const t of types) {
      if (!out[t]) out[t] = []
      out[t].push(a.id)
    }
  }
  return out
}

/**
 * 算出"要清掉的同名族动作"。
 *
 * 为什么需要它：本地插件（plugin-web2api-tools）注册的动作 id 与后台来的**同名**
 * （这正是让"同一道菜只出现一次"的约定）。同 id 注册 = 替换，所以正常顺序下云插件
 * 后注册就把本地的顶掉了。但本地插件有个"等底栏装好再试一次"的重试路径 ——
 * 万一它在云插件之后又注册了一遍，后台的就被顶回去了。
 *
 * 所以云插件每次核对清单时顺手把**该家族里不在清单中的**摘掉：
 * 既清掉"重试路径留下的"，也清掉"后台已经删掉、但本地插件还在"的。
 */
export function staleActionIds(
  existingIds: readonly string[],
  serverIds: readonly string[],
  families: readonly string[] = ['web2api:'],
): string[] {
  const keep = new Set(serverIds)
  return existingIds.filter((id) => !keep.has(id) && families.some((f) => id.startsWith(f)))
}
