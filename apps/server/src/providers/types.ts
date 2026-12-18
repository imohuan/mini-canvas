/**
 * provider（平台提供方）契约 —— 「后台也能像前端那样丢文件扩展」的接口。
 *
 * 前端加能力 = 丢一个插件进目录；后台过去只能改源码。这一层把后台也开成目录扫描：
 * 每个 `.js` 就是一个 provider，声明它提供哪些动作、怎么提交任务、怎么查进度、怎么取消。
 *
 * 内置的 web2api 也**用同一套接口**写成第一个 provider —— 内置与外挂走同一条路，
 * 不存在「内置一套、外挂另一套」。照抄内置那个就知道自己该怎么写。
 *
 * 与前端的关系：后端拿所有 provider 的 `actions` 并集喂给前端当菜单。
 * 所以后台加一个平台，前端的模型下拉里自动多一项，前端一行不用改。
 */

import type { SkillRef } from '@plume-canvas/plugin-agent/server/skills/installer.js'
import type { ProviderMediaApi } from '../tasks/mediaApi.js'

export type { SkillRef }

/** 动作参数的一种取值（下拉用） */
export interface ParamOption {
  label: string
  value: string
}

/**
 * 一条下拉标题 / 发送按钮文案的计算入参（provider 的可选渲染函数用它）。
 *
 * 为什么是**数据**而不是函数：动作声明要能过 JSON 送到前端。
 */
export interface ActionTextInput {
  /** 这条动作的 id */
  actionId: string
  /** 用户当前选的全部参数值（键 = ActionParam.key） */
  values: Record<string, unknown>
  /** 每个参数的当前显示文案（有 options 用 label，否则原样），键 = ActionParam.key */
  labels: Record<string, string>
  /** 已按「只显示改过默认值的」规则拼好的摘要（默认表现就是它） */
  summary: string
  /**
   * 用户当前输入的文字（用户 2026-12-02）。
   *
   * 按字数 / 秒数计价的音频模型要它才能报价（`sendLabel` 里算字符数）。
   * 视频 / 图片用不到，但不传也不影响。
   */
  promptText?: string
  /** 上游连进来的素材条数（按 kind 分） */
  resources: { image: number; video: number; audio: number; text: number }
  /**
   * 上游素材的**真实尺寸**（后台读过字节再给，用来算 token）。
   *
   * 只有读得出的项才出现；取不到就是空数组 —— provider 不该按条数瞎猜分辨率。
   * 用户 2026-12-02：拖入参考图 / 视频，价格必须跟着变。
   */
  resourceDetails?: Array<{
    kind: string
    width?: number
    height?: number
    /** 视频 / 音频时长（毫秒） */
    durationMs?: number
    /** 素材字节数 */
    bytes?: number
  }>
}

/**
 * 动作参数声明。
 *
 * `kind` 是**语义类型**（比例 / 时长 / 音色…），前端据此挑对应的控件；
 * `type` 只是兜底的控件类型（服务端 schema 表达不出"哪个是比例"这种知识）。
 */
export interface ActionParam {
  key: string
  /** 语义类型：ratio / duration / resolution / speaker / camera / count / speed / format… */
  kind?: string
  label?: string
  /**
   * 一句话说明：这个参数是干什么的、怎么选。
   *
   * 原样送到前端，前端在参数标题下方渲染成一行灰色小字；
   * 参数被"铺到外面"（只有一个下拉时）则作为下拉展开后的说明行 + 悬停提示。
   * 写长一点没关系，前端会换行。
   */
  description?: string
  /**
   * 基础控件（与内核 ToolParamDef 同一套词表）。
   *
   * `text` 是 `string` 的老写法，仍然认 —— 已经有 provider 这么写了，
   * 前端两种都画成单行输入框。
   */
  type: 'select' | 'grid' | 'string' | 'text' | 'number' | 'boolean'
  default?: string | number | boolean
  options?: ParamOption[]
  min?: number
  max?: number
  step?: number
  unit?: string
  /** 按钮类控件的列数（grid / number+options / kind:ratio） */
  columns?: number
  /** type='string' 时的输入提示 */
  placeholder?: string
}

/** 节点类型（动作服务哪几种节点） */
export type ProviderNodeType = 'image' | 'video' | 'audio' | 'text'

/**
 * provider 接收参考素材的形态。
 *
 * - `dataUrl`（默认）：沿用旧行为，宿主把素材字节内嵌成 data URL。
 * - `url`：给原始 `url` + 压缩后的 `previewUrl`，provider 自己用 `ctx.media` 处理。
 * - `both`：过渡模式，同时给 dataUrl。
 */
export type ProviderMediaInput = 'dataUrl' | 'url' | 'both'

/**
 * provider 声明的一个配置项（管理页据此动态渲染表单）。
 *
 * 值按「账号」存：每个账号一套 values，key = 这里的 key。
 * secret 类型只在界面显示掩码，明文不下发。
 */
export interface ProviderConfigField {
  key: string
  label?: string
  description?: string
  /** secret = 只写不回读（管理页回显掩码；留空 = 不改） */
  type: 'string' | 'text' | 'number' | 'boolean' | 'select' | 'secret'
  default?: string | number | boolean
  options?: ParamOption[]
  placeholder?: string
  min?: number
  max?: number
  step?: number
}

/**
 * 一个动作的声明。
 *
 * 前半段是**给前端渲染**的（菜单长什么样）；后半段是**给后台执行**的
 * （用哪个工具、怎么拼参数），前端拿到也不认识、会忽略。
 */
export interface ActionDef {
  /** 动作 id（全局唯一；同名 = 替换） */
  id: string
  /**
   * 这个模型要用哪些技能（用户口径 2026-12-04）。
   *
   * 写在**模型动作**上而不是平台描述里：一个平台常有多个模型，
   * 每个模型的提示词写法各不相同，只有动作级才说得清。
   * Agent 只有在真正用这个模型时才去安装，属于懒加载。
   */
  skillRefs?: SkillRef[]
  /** 按钮 / 下拉里显示的名字（通常就是模型名） */
  title: string
  description?: string
  group?: string
  /** 排序（小的在前） */
  order?: number
  /** 服务哪些节点类型；省略 = 都适用 */
  nodeTypes?: ProviderNodeType[]
  /** 要不要底栏那个大输入框 */
  needsPrompt?: boolean
  /** 输入框和节点哪个字段绑（'text' = 文本节点） */
  promptBinding?: 'none' | 'text'
  /** 可视化参数（前端据此长控件） */
  fields?: ActionParam[]

  // ==================== 以下字段只有后台认识，前端会忽略 ====================
  /** 该动作交给 provider 的哪个工具（provider 自己解释，内核不管） */
  tool?: string
  /** 平台侧的模型名（如 seedance_v2.0_mini） */
  model?: string
  /** 参数怎么传：chat-auto = 拼进提示词前缀；plain = 当工具参数直传 */
  promptMode?: 'chat-auto' | 'plain'
  /** chat-auto 时的媒体模式 */
  mediaMode?: 'image' | 'video'
  /** 本动作自己的轮询节奏（长视频不能被共享的短超时误杀） */
  pollIntervalMs?: number
  pollTimeoutMs?: number
  /**
   * 本动作的进度显示口径（给加载 UI 用，前端只照画）。
   *
   * · `suffix`：大数字后面的单位，默认 `%`；token 类动作写 `tokens`。
   * · `startValue`：提交那一帧显示的数字（还没有任何轮询结果时先显示它），默认 0。
   *
   * 为什么放在动作上：第一个进度帧在 provider 第一次 poll 之前就写了，
   * 那时候还没有任何轮询结果；把口径写在动作声明里，提交帧就能照口径显示
   * （用户 2026-11-10：点发送立刻要看到 `0tokens`，不是等一两秒再变）。
   */
  progressDisplay?: { suffix?: string; startValue?: number }
  /**
   * 文本产物写进节点的**哪个 data 字段**（缺省 `text` = 节点正文）。
   *
   * 为什么要有这一条：AI 按钮（翻译 / 提示词优化）改写的是**输入框里的东西**，
   * 而输入框在节点上有两个落点 —— `barPrompt`（图片 / 视频节点、以及文本节点的对话提问）
   * 与 `text`（普通文本节点的正文）。写错字段的后果很具体：
   * 文本节点的对话模式会把**模型答案**顶掉（用户 2026-11-10 报过同一处）。
   *
   * 字段名由**下单方**给（只有前端知道这次输入框绑的是哪个字段），所以这里只声明
   * 「允许从哪个参数取、允许写哪几个字段」—— 不在白名单里的一律拒绝下单，
   * 免得一个手滑的字段名把 `runState` 这类系统字段写坏。
   */
  textOutput?: {
    /** 没从下单参数里指定时用这个字段（缺省 `text`） */
    field?: string
    /** 允许下单时用 `values[key]` 指定字段；值必须在 `allowed` 里，否则拒绝下单 */
    fromValues?: { key: string; allowed: string[] }
    /** 写文本时顺手删掉这些 data 字段（浅合并删不掉，只能显式删） */
    unset?: string[]
    /**
     * 提交那一帧**不清空**原字段。
     *
     * 改写类任务要留着原文：模型还没吐字、或者中途失败时，节点上必须还是用户写的东西
     *（对话类任务相反 —— 它要把上一轮的回答清掉，否则模型吐字前节点上挂着旧答案）。
     */
    keepOnStart?: boolean
  }
  /**
   * 运行中把节点标成 `soft`：内容照常可看、可拖、可 resize，只在右上角挂一个小胶囊。
   *
   * 改写类任务用它在**底栏被隐藏时**（拖拽节点、多选、抓手工具）仍然让人看见「后台还在跑」。
   */
  softWhileRunning?: boolean
  /**
   * 内部动作：**不出现在任何清单里**（底栏的模型下拉、平台管理页、给 AI 看的动作列表）。
   *
   * 它只给前端代码按 id 下单用 —— 底栏 AI 按钮就是这种：用户看到的按钮由底栏自己画，
   * 不该因为后台多了条动作就在模型下拉里凭空多出一项。
   */
  internal?: boolean
  /**
   * 本动作**自己的执行方式**（用户 2026-11-10）。
   *
   * 为什么放在动作上而不是 provider 上：一个 provider 文件里常常声明好几条动作，
   * 它们的执行逻辑差别很大（有的能取消、有的不能；有的有服务端任务号、有的是本地
   * 长跑；有的轮询节奏不同）。挂在 provider 上的 `submit/poll/cancel` 只有一份，
   * 分不清哪条动作支持什么 —— 于是「取消」按钮对不支持的节点也照画、点了没反应。
   *
   * 给了这里的函数就用它；没给就回落到 provider 上的同名函数（老 provider 不用改）。
   */
  submit?: ProviderActionSubmit
  poll?: (taskId: string, ctx: ActionRunContext) => Promise<ProviderPollResult>
  /**
   * 取消这条动作产出的任务。**声明了才代表这条动作真的能取消** ——
   * 前端据此决定显不显示「取消」按钮，后台据此决定要不要发取消。
   */
  cancel?: (taskId: string, ctx: ActionRunContext) => Promise<void> | void
  /** 刷新后接着查（有服务端任务号的动作才有意义） */
  resume?: (taskId: string, ctx: ActionRunContext) => Promise<ProviderPollResult>
  /**
   * 这条动作在**参数下拉**上显示什么（用户 2026-11-17）。
   *
   * 不给就回落默认摘要（「只显示改过默认值的参数」）。给了就由 provider 决定标题，
   * 例如把当前档位的花费写进去。返回空串 = 用默认。
   */
  selectLabel?: (input: ActionTextInput) => string
  /**
   * 这条动作在**发送按钮**里显示什么（用户 2026-11-17）。
   *
   * 关键词是「花费」：返回「0.65积分」这类短文案，直接画在按钮内的图标右边。
   * 返回空串 = 按钮只显示图标。
   */
  sendLabel?: (input: ActionTextInput) => string
  /** provider 可以塞自己的东西；内核与前端都不读 */
  [k: string]: unknown
}

/** 动作自带的执行上下文（与 provider 级函数拿到的形参一致） */
export interface ActionRunContext {
  /** 完整动作声明（provider 自己塞的字段从这里读） */
  action: ActionDef
  /** 下单时的入参（取消 / 续查时为 undefined） */
  input?: JobInput
  /** 媒体处理能力（压缩、转 data URL、本机路径、元信息） */
  media?: ProviderMediaApi
}

/** provider 级 submit 的运行上下文 */
export interface ProviderRunContext {
  media: ProviderMediaApi
}

/** 动作自带的投递函数（返回服务端任务号 / 立即完成 / 失败） */
export type ProviderActionSubmit = (
  ctx: ActionRunContext,
  signal?: AbortSignal,
) => Promise<ProviderSubmitResult>

/** 一次任务提交的入参（前端下单时给的） */
export interface JobInput {
  canvasId: string
  /** 结果写回的目标节点 */
  nodeId: string
  actionId: string
  /** 用户在输入框写的内容：标签引用资源 id，普通文字单独成段（顺序即输入顺序） */
  prompts?: Array<{ type: 'tag' | 'prompt'; value: string }>
  /** 用户在可视化控件里选的值（键 = ActionParam.key） */
  values?: Record<string, unknown>
  /**
   * 上游连进来的素材（图片 / 视频 / 文本）。
   *
   * `url` 是**画布内引用**（res:<hash>）或绝对地址；provider 若需要真实字节/真实地址，
   * 由宿主在提交前解析好（见 tasks/ 的说明）。
   */
  resources?: Array<{
    id?: string
    kind: string
    name?: string
    url?: string
    /** 压缩后的显示地址（mediaInput='url' / 'both' 时由宿主填） */
    previewUrl?: string
    /** 旧代码过渡用的 data URL（mediaInput='both' 时由宿主填） */
    dataUrl?: string
    value?: string
  }>
}

/** 提交结果：要么给了 taskId（异步，要轮询），要么直接完成，要么直接失败 */
export type ProviderSubmitResult =
  | { taskId: string; urls?: string[]; text?: string }
  | { done: true; urls?: string[]; text?: string }
  | { error: string }

/** 轮询一拍的返回 */
export interface ProviderPollResult {
  status: 'running' | 'done' | 'error'
  progress?: number
  message?: string
  /**
   * 加载 UI 上那个**大数字**（不设上限）。
   *
   * 用户口径 2026-11-10：进度不一定是百分比 —— 对话要显示已收 token 数（20000 这种），
   * 百分比会被 100 封顶。provider 想显示什么由它自己决定，前端只照着画。
   */
  value?: number
  /** 大数字后面的单位，默认 `%`（token 场景传 `tokens`） */
  suffix?: string
  /**
   * 整段进度文案（优先于 value + suffix）。
   * 例如「≈1.2k tokens」这种不适合拆成数字 + 单位的写法。
   */
  progressText?: string
  /**
   * 加载 UI 下方那行**滚动的小尾巴**：正在返回的一小段文字。
   * 与 partialText 分开：partialText 是作品正文（写进 data.text），
   * 这个只是给人看的进度提示，不进作品、不进历史。
   */
  tail?: string
  /** running 一拍的**部分文本**（文本生成流式预览用；整段覆盖式更新，不是拼接） */
  /** running 一拍的**部分文本**（文本生成流式预览用；整段覆盖式更新，不是拼接） */
  partialText?: string
  /**
   * running 一拍的**已产出量**（文本生成用）：加载层据此显示「已输出 N 字 / ≈M tokens」。
   * 只是过程信息，写进节点 runState.stats；不写作品字段、不进历史。
   */
  stats?: { chars?: number; tokens?: number }
  /** provider 自己的任务号（后台记着，取消时要用） */
  taskId?: string
  /** status=done 时的产物 */
  urls?: string[]
  text?: string
  /** status=error 时的原因 */
  error?: string
  /**
   * 这一拍是不是「等外部条件」的中间态（**不占超时预算**）。
   *
   * 场景：web2api 的 `paused` 在等用户在浏览器里过验证码 —— 人处理多久不由程序决定，
   * 拿它去顶 pollTimeoutMs 会把人还在操作的任务判成超时失败（真出过的 bug）。
   * provider 标记 true 时，后台这一拍不计入超时。
   */
  waiting?: boolean
}

/**
 * 平台提供方。
 *
 * 一个文件、纯 JS、**不需要引任何东西** —— 丢进 providers 目录、重启即生效。
 * 三个方法都可选（只做同步生成的话，`submit` 直接返回 `{done:true}` 即可）。
 */
export interface Provider {
  /** provider id（唯一；用来把任务路由回它） */
  id: string
  /**
   * 整个平台共享的技能引用（可选）。
   *
   * 只在该平台所有模型都用同一套写法时才写；能写到动作上就写动作上。
   * 更轻的写法是在 description 里写 `[skill:key]`（老 Provider 不用改结构）。
   */
  skillRefs?: SkillRef[]
  /**
   * 界面上显示的平台名字（中文名优先）。缺省时前端回落成 `id`。
   *
   * 用户口径 2026-11-10：平台要有自己的名称和介绍，与 `id` / `config` 同级直接写。
   */
  title?: string
  /** 一行介绍（显示在名字下面） */
  description?: string
  /**
   * 平台图标：SVG 字符串 / `data:image/...;base64,...` / 图标名。
   *
   * 两处消费：① 平台管理列表；② 作为该平台模型的**兜底图标**（动作与 Agent 品牌图标都认不出时用它）。
   */
  icon?: string
  /** 参考素材接收形态，缺省 = dataUrl（完全保持旧行为） */
  mediaInput?: ProviderMediaInput
  /** 参考图预览的最大边，缺省 2048（只在 mediaInput 为 url / both 时用） */
  previewMaxSide?: number
  /** 它提供哪些动作 */
  actions: ActionDef[]
  /**
   * 它需要哪些配置项（管理页「平台」页据此长表单；多账号每套一份）。
   *
   * 已存的值由装载器注入成 `__mcProviderConfig` 常量：
   *   { accounts: [{id, name, values}], values: 第一账号的 values, byId: {id → values} }
   * provider 里用 `typeof __mcProviderConfig === 'undefined'` 兜底
   * （测试 / 直接 import 源文件时该常量不存在，不能直接引用）。
   */
  config?: ProviderConfigField[]
  /** 提交一个任务 */
  /**
   * @param signal 取消信号（TaskManager 的 AbortController）：长跑型 submit（如 Agent 对话）
   *   用它响应节点上的「取消」；轮询型 submit 可以忽略 —— 那类取消走 cancel()。
   */
  submit(
    action: ActionDef,
    input: JobInput,
    signal?: AbortSignal,
    ctx?: ProviderRunContext,
  ): Promise<ProviderSubmitResult>
  /** 查一次进度（submit 给了 taskId 才需要） */
  poll?(taskId: string, action: ActionDef): Promise<ProviderPollResult>
  /** 取消一个服务端任务（尽力而为） */
  cancel?(taskId: string, action: ActionDef): Promise<void>
}

/** 校验一个来源不明的模块是不是合法 provider（目录里可能是手写的、写错的 js） */
export function isValidProvider(v: unknown): v is Provider {
  if (!v || typeof v !== 'object') return false
  const p = v as Partial<Provider>
  if (typeof p.id !== 'string' || p.id === '') return false
  if (!Array.isArray(p.actions)) return false
  if (typeof p.submit !== 'function') return false
  return p.actions.every((a) => a && typeof a === 'object' && typeof (a as ActionDef).id === 'string')
}
