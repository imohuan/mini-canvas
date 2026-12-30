/**
 * uiData —— 「AI 可视化节点」的纯逻辑（零 Vue / 零 DOM，Node 可单测）。
 *
 * 这个节点干一件事：**把数据与要求交给 AI，让 AI 写一段 HTML，在节点里画出来**。
 * 于是这里收敛四件事：
 *   1. 节点声明的「输入参数」（有哪些数据、各是什么类型）—— AI 靠它知道该画什么；
 *   2. 交给 AI 的提示词：数据结构、**画布接口怎么调**（让它能真的动手）、硬性约束；
 *   3. AI 回来的 HTML 怎么变成能安全渲染的东西（自包含文档 + 注入数据 + 沙箱边界）；
 *   4. 上游素材的归一（形状与底栏交付的一致，本插件不认识「边」）。
 *
 * 为什么放在 .vue 外面：这些都不需要浏览器，放这里能用普通断言直接测
 * （「算得对不对」与「画得对不对」分开，出问题能立刻定位是哪一层）。
 */

import { mediaTypeOfName } from '@plume-canvas/canvas-data'

/** 输入参数的类型词表（闭合）。AI 与后面的取值都按它理解一个参数是什么东西。 */
export const UI_INPUT_TYPES = ['text', 'number', 'boolean', 'json', 'table', 'image', 'video', 'audio'] as const
export type UiInputType = (typeof UI_INPUT_TYPES)[number]

/** 类型 → 给 AI 看的一句人话（写进提示词，比裸类型名好懂） */
export const UI_INPUT_TYPE_LABELS: Record<UiInputType, string> = {
  text: '文本',
  number: '数字',
  boolean: '开关（true/false）',
  json: '任意 JSON',
  table: '表格（行对象数组）',
  image: '图片地址（可直接放进 img 的 src）',
  video: '视频地址（可直接放进 video 的 src）',
  audio: '音频地址（可直接放进 audio 的 src）',
}

const TYPE_SET: ReadonlySet<string> = new Set(UI_INPUT_TYPES)

export function isUiInputType(v: unknown): v is UiInputType {
  return typeof v === 'string' && TYPE_SET.has(v)
}

/** 一条输入参数声明 */
export interface UiInputDecl {
  /** 键名。AI 生成的 HTML 用 window.__CANVAS_INPUTS__[这个键] 取它 */
  key: string
  type: UiInputType
  /** 可选一句话说明（写给 AI 看：这个参数装的是什么数据） */
  note?: string
}

/**
 * 键名归一：去首尾空白，并挡掉会破坏取值的字符。
 *
 * 为什么挡：生成的 HTML 常用 inputs[键] 或解构取值；键里带引号/括号时，
 * 轻则取不到（静默 undefined → 界面空白），重则别处拼串出坑。
 * 与其在渲染时到处转义，不如在入口就把这类字符换成下划线（中文键照收）。
 */
export function normalizeInputKey(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .trim()
    .replace(/\s+/g, '')
    .replace(/['"]/g, '')
    .replace(/[.[\](){}<>,\\$`=+*\/\\|&^%#@!?;:~]+/g, '_')
    .slice(0, 64)
}

/**
 * 把节点 data 里那份「输入参数」归一成干净清单。
 *
 * 判据只有一条：**有合法 key 与合法 type 才算一条**。其余一律丢掉 ——
 * 宁可少一个参数，也不要带一个 undefined 的值去问 AI「这个是什么类型」。
 * 同 key 后到者覆盖先到者（与 upsertInput / 面板的编辑手感一致）。
 */
export function normalizeInputs(raw: unknown): UiInputDecl[] {
  if (!Array.isArray(raw)) return []
  const map = new Map<string, UiInputDecl>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const key = normalizeInputKey(rec.key)
    if (!key) continue
    if (!isUiInputType(rec.type)) continue
    const note = typeof rec.note === 'string' && rec.note.trim() ? rec.note.trim().slice(0, 200) : undefined
    map.delete(key)
    map.set(key, note ? { key, type: rec.type, note } : { key, type: rec.type })
  }
  return [...map.values()]
}

/** 加一条：同 key 已存在 = 覆盖（移到末尾），与注册场「同 id 替换」同一套手感 */
export function upsertInput(list: readonly UiInputDecl[], decl: UiInputDecl): UiInputDecl[] {
  const key = normalizeInputKey(decl.key)
  if (!key || !isUiInputType(decl.type)) return [...list]
  const next = list.filter((d) => d.key !== key)
  next.push(decl.note ? { key, type: decl.type, note: decl.note } : { key, type: decl.type })
  return next
}

/** 删第 index 条（越界 = 原样返回，不抛） */
export function removeInputAt(list: readonly UiInputDecl[], index: number): UiInputDecl[] {
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return [...list]
  return list.filter((_, i) => i !== index)
}

/**
 * 一条连进本节点的上游素材。
 *
 * 形状与底栏交给我们的一致（见 plugin-bottom-bar 的 BarRunInput.resources）——
 * **本插件不认识「边」、也不认识「节点类型」**：连了什么由底栏算好递过来。
 * 这正是「插件之间不互相考虑」的落点：我们只消费一份中立的数据形状。
 */
export interface UpstreamItem {
  /** 带序号的引用名（图片1 / 文本1 …），AI 在提示词里看到的也是它 */
  refName: string
  kind: string
  /** 图片/视频/音频类素材的地址 */
  url?: string
  /** 持久资源引用；有它时地址由调用方按环境 resolve（新节点只写这个字段） */
  resourceId?: string
  /** 文本类素材的内容 */
  value?: string
  /** 提供这条素材的节点 id（画布接口要用；底栏给了才有） */
  nodeId?: string
}

/** 把底栏递来的 resources 归一成 UpstreamItem[]（形状不对的丢掉，不猜） */
export function normalizeUpstream(raw: unknown): UpstreamItem[] {
  if (!Array.isArray(raw)) return []
  const out: UpstreamItem[] = []
  // 序号按 **kind 各自计**（图片1 / 图片2 / 文本1 …），与底栏的 collectUpstreamMaterials
  // 同一套口径 —— 两边若不一致，用户 @ 到的「图片2」到了这里就变成另一个名字。
  const seq: Record<string, number> = {}
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const kind = typeof rec.kind === 'string' && rec.kind ? rec.kind : 'other'
    const url = typeof rec.url === 'string' && rec.url ? rec.url : undefined
    const resourceId = typeof rec.resourceId === 'string' && rec.resourceId ? rec.resourceId : undefined
    const value = typeof rec.value === 'string' && rec.value ? rec.value : undefined
    // 既没地址、也没引用、也没内容 = 空素材，给 AI 只会变成一行废话
    if (!url && !resourceId && !value) continue
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : ''
    const nodeId = typeof rec.id === 'string' && rec.id ? rec.id : undefined
    seq[kind] = (seq[kind] ?? 0) + 1
    const refName = name || (CN_KIND[kind] ?? kind) + seq[kind]
    out.push({
      refName,
      kind,
      ...(url ? { url } : {}),
      ...(resourceId ? { resourceId } : {}),
      ...(value ? { value } : {}),
      ...(nodeId ? { nodeId } : {}),
    })
  }
  return out
}

/** 素材类型 → 中文前缀（与底栏 collectUpstreamMaterials 里那张表同款） */
const CN_KIND: Record<string, string> = { image: '图片', video: '视频', audio: '音频', text: '文本' }

/**
 * 可视化节点的**输出类型**：存在节点自己的 data 里，决定右侧有没有端口、能连到谁。
 *
 * 用户口径（2026-11-17）：不要按节点类型写死 —— 这个节点的界面是 Agent 现写的，
 * 这次产出图片、下次可能产出 mp3。所以输出类型是**每个节点一份配置**：
 * - image / video / audio / text → 右侧有输出口，类型就是它；
 * - 空串 / null / 不认识的词 → **没有输出口**（右侧不画口，也不许连出）。
 *
 * 与产物的关系：产物写回时（save / 任务脚本 ctx.save）按扩展名自动填一次，
 * 页面也可以用 CanvasUI.setOutputType(...) 主动声明。
 */
export const UI_OUTPUT_TYPE_KEY = 'outputType'

/** 输出类型词表（顺序即菜单顺序）；不在表里 = 无输出 */
export const UI_OUTPUT_TYPES = ['image', 'video', 'audio', 'text'] as const
export type UiOutputType = (typeof UI_OUTPUT_TYPES)[number]

/** 读节点 data 里的输出类型；空 / 不认识 → undefined（= 无输出口） */
export function readOutputType(data: Record<string, unknown> | undefined): UiOutputType | undefined {
  const raw = data?.[UI_OUTPUT_TYPE_KEY]
  if (typeof raw !== 'string') return undefined
  const v = raw.trim().toLowerCase()
  return (UI_OUTPUT_TYPES as readonly string[]).includes(v) ? (v as UiOutputType) : undefined
}

/**
 * 解析节点**实际**的输出类型（端口与产物都用它）。
 *
 * 与 readOutputType 的差别只有一条，专为老节点：**字段完全不存在**、但已经有产物地址
 * （`data.url`）时，按产物扩展名推断一次。
 *
 * 为什么要这一步：规则是「配置决定端口」，而这个字段是 2026-11-17 才加的 ——
 * 「首尾静音裁剪」这类节点当时已经算出了 mp3，但没有这一项。严格按「不存在 = 无输出」
 * 会让它们**突然失去右侧端口**，用户看到的是一条原本能连的线没了。
 * 注意：字段**存在**但为空 / null / 不认识，仍然是无输出（用户明确要的规则）；
 * 只有字段从未写过才推断。
 */
export function resolveOutputType(data: Record<string, unknown> | undefined): UiOutputType | undefined {
  if (!data) return undefined
  if (data[UI_OUTPUT_TYPE_KEY] !== undefined) return readOutputType(data)
  const url = typeof data.url === 'string' ? data.url : ''
  return url ? outputTypeForName(url) : undefined
}

/**
 * 产物文件名的扩展名 → 输出类型。
 *
 * 判定规则只此一处（canvas-data 的 `mediaTypeOfName`）：以前后台、UI 节点、任务脚本
 * 各写一份，.mkv / .flac 这些就分家了 —— 后台算视频、UI 当图片，右侧端口类型直接错。
 */
export function outputTypeForName(name: string): UiOutputType {
  return mediaTypeOfName(name)
}

/**
 * 画布接口速查（写进提示词，让 AI 真的能动手而不用猜）。
 *
 * 为什么要有这份：用户的口径是「提示词写得好，它就能直接请求后台」。光说"你可以调接口"
 * 没用 —— 模型不知道有哪些接口、参数长什么样，只能编。给一份**准确的最小子集**
 * （改数据 / 建节点 / 删节点 / 下单生成，这四件是它真会用的），它就能写出能跑的代码。
 *
 * ⚠️ 这份表与 cloud-server 的路由对齐，改接口时要一起改（见 routes/canvasOps.ts 与 jobs.ts）。
 */
export const CANVAS_API_GUIDE = [
  '以下接口都相对 `base`（下面的「后台地址」）。**必须写绝对地址**——页面在 srcdoc 里，',
  '相对路径解析不出来，写 \`fetch("/api/…")\` 或 \`fetch("api/…")\` 都会失败。',
  '',
  '- 读整张画布：`GET  ${base}/api/canvases/${canvasId}` → `{ ok, nodes, edges, view }`',
  '- 改节点（**整体替换**，不是合并！）：',
  '  `PUT ${base}/api/canvases/${canvasId}`  body `{ nodes, edges }`',
  '  想改一个节点的字段：先 GET 拿全量 → 改那个字段 → 把整份 POST 回去。**少一个节点它就没了。**',
  '- 节点形状：`{ id, type, position:{x,y}, data:{…} }`',
  '- 新增/删除节点：先 GET 拿全量，在 nodes 数组里加减，再 PUT 回去。新节点的 id 自己起',
  '  （建议 `ui-` 开头 + 时间戳，避免撞上已有数字 id）。',
  '- 画布列表：`GET ${base}/api/canvases` → `{ canvases: [{id,name}] }`',
  '- 提交一次生成任务（AI 出图/出视频）：`POST ${base}/api/jobs`',
  '  body `{ canvasId, nodeId, actionId, prompts?, values?, resources? }`',
  '  prompts 是分段数组：[{type:"tag",value:资源id},{type:"prompt",value:文字}]；',
  '  resources 里每一项都有 id / name / kind，标签的 value 就是那个 id。',
  '  先 `GET ${base}/api/actions` 看有哪些 actionId 与参数。任务进度由后台写回那个节点。',
].join('\n')

/** 一次生成请求（底栏动作的输入 + 节点现状） */
export interface UiGenRequest {
  /** 用户写在底栏输入框里的话 */
  prompt: string
  /** 节点声明的输入参数 */
  inputs: UiInputDecl[]
  /** 上游连进来的素材（底栏算好的） */
  upstream: UpstreamItem[]
  /** 上一次生成的 HTML（有它 = 这是一次「改」，不是从零写） */
  previousHtml?: string
  /** 后台绝对地址（生成页面调接口要用；空 = 不给它接口文档） */
  baseUrl?: string
  /** 当前画布 id */
  canvasId?: string
  /** 本节点自己的 id（写回/自查时用） */
  nodeId?: string
}

/** 输入声明 → 给 AI 看的那张表（键 → 类型人话） */
export function buildInputsContract(inputs: readonly UiInputDecl[]): Array<{ key: string; type: string; note?: string }> {
  return inputs.map((d) => ({
    key: d.key,
    type: UI_INPUT_TYPE_LABELS[d.type],
    ...(d.note ? { note: d.note } : {}),
  }))
}

/**
 * 组装给 AI 的提示词。
 *
 * 硬性约束（不是风格偏好，缺一条生成的 HTML 就跑不起来）：
 *   1. **只输出 HTML** —— 模型默认爱包一层 markdown 代码块与解释文字；
 *   2. 不许外链 js/css —— 沙箱里只有你这一个后台可达，CDN 一律连不上；
 *   3. 请求要写**绝对地址**（页面的基地址是 about:srcdoc，相对路径解析不出来）；
 *   4. 数据已经注入在 window 上，不用自己去取。
 */
export function buildUiPrompt(req: UiGenRequest): string {
  const parts: string[] = []
  parts.push('你是「画布可视化节点」的前端。请生成一段**自包含的 HTML**，在节点卡片里把这些数据画出来，必要时提供可以操作画布的交互。')
  parts.push('')
  parts.push('## 硬性约束（缺一条就跑不起来）')
  parts.push('1. 只输出 HTML 代码本身，**不要** markdown 代码块、不要任何解释文字。')
  parts.push('2. 不许外链任何 js / css / 字体（CDN 连不上）；样式写在 <style>、脚本写在 <script>，图标用内联 SVG 或字符。')
  parts.push('3. 要请求后台时必须写**绝对地址**（页面在 srcdoc 里，相对路径解析不出来）。')
  parts.push('4. 图片直接用给定的地址放进 img 的 src。')
  parts.push('5. 自适应：占满 100% 宽高（body 的 margin 归 0），字号 12–14px；深浅色都要能看清。')
  parts.push('')
  parts.push('## 数据从哪来（渲染前已经注入，直接用）')
  parts.push('- window.__CANVAS_INPUTS__ ：本节点声明的输入参数（键 → 值）')
  parts.push('- window.__CANVAS_UPSTREAM__ ：画布上连进本节点的上游素材（数组）')
  parts.push("- window.__CANVAS_UI__ ：{ theme: 'light' | 'dark', baseUrl, canvasId, nodeId }")
  parts.push('- 根元素上有 data-theme 属性（light / dark），可以用它分支写 CSS')
  parts.push('**不要假设还有别的数据。**')
  parts.push('')

  const contract = buildInputsContract(req.inputs)
  parts.push('## 本节点声明的输入参数')
  if (contract.length === 0) {
    parts.push('（还没声明任何参数。若确实没有数据可画，就按用户的话生成一个界面。）')
  } else {
    for (const c of contract) {
      parts.push('- ' + c.key + ' —— ' + c.type + (c.note ? '：' + c.note : ''))
    }
  }
  parts.push('')

  parts.push('## 画布上连进来的上游素材')
  if (req.upstream.length === 0) {
    parts.push('（没有连任何素材。）')
  } else {
    for (const u of req.upstream) {
      // 只给引用时也要说清楚：不是没数据，而是地址要现取
      const payload = u.url
        ? '地址 ' + u.url
        : u.resourceId
          ? '资源 ' + u.resourceId + '（不是地址；先把它换成可显示地址再用）'
          : '内容：' + truncate(u.value ?? '', 400)
      const idPart = u.nodeId ? '，节点 id ' + u.nodeId : ''
      parts.push('- ' + u.refName + '（' + u.kind + idPart + '）—— ' + payload)
    }
  }
  parts.push('')

  if (req.baseUrl) {
    parts.push('## 你可以操作画布（后台接口）')
    parts.push('base = ' + req.baseUrl)
    parts.push('canvasId = ' + (req.canvasId ?? 'default'))
    if (req.nodeId) parts.push('本节点 id = ' + req.nodeId)
    parts.push(CANVAS_API_GUIDE)
    parts.push('')
  } else {
    parts.push('## 说明')
    parts.push('这次没有后台地址，**不要**尝试发任何网络请求，只做纯展示。')
    parts.push('')
  }

  if (req.prompt.trim()) {
    parts.push('## 用户的要求')
    parts.push(req.prompt.trim())
    parts.push('')
  }

  if (req.previousHtml && req.previousHtml.trim()) {
    parts.push('## 现有实现（在它基础上改，保留仍然正确的部分）')
    parts.push(truncate(req.previousHtml, 12000))
    parts.push('')
  }

  parts.push('现在输出 HTML（第一行就是 < 开头的标签或 <!DOCTYPE html>）。')
  return parts.join('\n')
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '\n…（已截断）' : s
}

/**
 * 从模型回包里抠出 HTML。
 *
 * 模型再听话也会带壳：最常见的是 markdown 代码块，其次是「好的，我为你生成了……」这种开场白。
 * 这里把壳剥掉，只留文档本体；认不出标签就当原文（宁可不认，也不截掉用户真正要的那段）。
 */
export function extractHtml(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  let text = raw.trim()
  if (!text) return ''
  const fence = /```[a-zA-Z]*\n([\s\S]*?)```/.exec(text)
  if (fence && fence[1] !== undefined) text = fence[1].trim()
  const start = text.search(/<!DOCTYPE|<html|<div|<svg|<style|<script|<table|<canvas|<!--/i)
  if (start > 0) text = text.slice(start).trim()
  return text
}

/**
 * 把一个值编成**能安全塞进 script 标签里的 JS 字面量**。
 *
 * 为什么不能直接 JSON.stringify：内容里出现 </script> 会把脚本标签提前闭合
 * （AI 生成的 HTML 里带这个字符串完全可能），后面剩下的字节就变成正文被浏览器当标签解析。
 * 把 < 转成 \u003c 之后，JSON 的语义一个字节都不变，但再也拼不出结束标签。
 */
export function serializeForScript(value: unknown): string {
  let json: string
  try {
    json = JSON.stringify(value) ?? 'null'
  } catch {
    return 'null'
  }
  return json
    .split('<').join('\\u003c')
    .split('\u2028').join('\\u2028')
    .split('\u2029').join('\\u2029')
}

/**
 * 生成页面的内容安全策略 —— **只有「纯展示」那一档才写**。
 *
 * ## 现在的做法（2026-11-26 用户口径，简化过）
 *
 * 用户原话：「我现在支持任意接口调用，就跟普通浏览器一样操作就行，不需要做任何限制。
 * 而且你的后台已经放开了所有限制，所以前端做不做限制其实都已经无所谓了」。
 *
 * 所以：**允许联网时干脆不写 CSP** —— 像普通页面一样，script / style / font / fetch 都不限。
 * 保留的那一档是**纯展示**（用户主动在设置里关掉「允许界面调用后台」）：那时页面连不上
 * 任何地方，CSP 才有意义，用来把「只展示」这件事真正做实。
 *
 * ## 那安全靠什么
 *
 * 不是靠 CSP，而是靠 iframe 的 sandbox：**不给 allow-same-origin**。于是这个页面是不透明源，
 * 拿不到宿主的 localStorage（里面是整张画布）、cookie、DOM。这才是真正那一道门。
 *
 * 为什么以前写得那么细、现在砍掉：内联脚本本来就允许，粘一段代码和引一段代码能做的事一样；
 * 拦着只拦住组件库、图表库这些正经用途，属于给自家用户上镣铐。
 *
 * @param lockDown true = 纯展示档（连不上任何地方）；false / 省略 = 不写 CSP，像普通页面
 */
export function buildCsp(lockDown = false): string {
  if (!lockDown) return ''
  return [
    "default-src 'none'",
    'img-src * data: blob:',
    'media-src * data: blob:',
    "style-src 'unsafe-inline'",
    "script-src 'unsafe-inline'",
    'font-src data:',
    "connect-src 'none'",
  ].join('; ')
}

/**
 * 一个色板 token 的登记项。
 *
 * 字段取名照抄 canvas-render 的 ThemeColorToken（真实来源），所以它**没有** name ——
 * 语义名（accent / danger …）是从 cssVar 推出来的：--ui-accent-hover → accentHover。
 */
export interface PaletteToken {
  /** settings 里的键基名（如 accentColor），亮/暗两格是 <key>Light / <key>Dark */
  key: string
  /** 消费方的 CSS 变量名（如 --ui-accent），语义名由它派生 */
  cssVar: string
  /** 一句话说明它用在哪 */
  description: string
  /** 亮色默认值 */
  light: string
  /** 暗色默认值 */
  dark: string
}

/** --ui-accent-hover → accentHover（生成物里用的英文语义名） */
export function paletteNameOf(cssVar: string): string {
  const bare = cssVar.replace(/^--(ui-)?/, '')
  return bare.replace(/-([a-z0-9])/g, (_m, c: string) => c.toUpperCase())
}

/**
 * 把画布的主题色板读出来（亮 / 暗两套），交给生成物。
 *
 * 读法：每个 token 有两格 settings（<key>Light / <key>Dark），用户可能改过、也可能留空；
 * 留空就回落到 token 表里的默认值。
 *
 * 含结构性颜色（背景 / 文字 / 边框）—— 用户口径是提供完善的配置。
 * 注意：这里只**提供**，不强制 —— 生成的界面用不用由它自己决定。
 */
export function buildPalette(
  tokens: readonly PaletteToken[],
  settings?: { get(key: string): unknown },
): UiPalette {
  const light: Record<string, string> = {}
  const dark: Record<string, string> = {}
  const read = (key: string, fallback: string): string => {
    const v = settings?.get(key)
    return typeof v === 'string' && v.trim() ? v : fallback
  }
  for (const t of tokens) {
    const name = paletteNameOf(t.cssVar)
    light[name] = read(t.key + 'Light', t.light)
    dark[name] = read(t.key + 'Dark', t.dark)
  }
  // 结构性颜色：不做成可配置项，但生成物需要它们才能跟画布一个调。
  // 这几组值目视对齐 node-theme.css 的 --canvas-node-* 与 ui-theme.css 的灰阶；
  // 改主题色板时这几行要跟着看一眼。
  //
  // 为什么写成字面量而不是 var()：它们要**跨过沙箱边界**送给生成物（沙箱是不透明源，
  // 读不到宿主 html 上的 CSS 变量），所以只能是实际色值 —— 与 iframe 外壳样式同一个理由。
  const structural = {
    light: {
      background: '#ffffff', // 主题色白名单: 跨沙箱边界送给生成物的色板，取不到宿主 CSS 变量
      surface: '#f9fafb', // 主题色白名单: 同上
      text: '#111827', // 主题色白名单: 同上
      textMuted: '#6b7280', // 主题色白名单: 同上
      textFaint: '#9ca3af', // 主题色白名单: 同上
      border: '#e5e7eb', // 主题色白名单: 同上
      // 滚动条（与宿主 plugin-theme-components 的细滚动条同一档灰度）：节点里的界面是独立文档，
      // 拿不到宿主的 --ui-scroll-thumb，只能把值跟着色板一起送进去。
      scrollThumb: 'rgb(0 0 0 / 0.2)', // 主题色白名单: 跨沙箱边界送给生成物
      scrollThumbHover: 'rgb(0 0 0 / 0.32)', // 主题色白名单: 同上
    },
    dark: {
      background: '#16181d', // 主题色白名单: 同上，暗色那一套
      surface: '#1e2026', // 主题色白名单: 同上
      text: '#f3f4f6', // 主题色白名单: 同上
      textMuted: '#9ca3af', // 主题色白名单: 同上
      textFaint: '#6b7280', // 主题色白名单: 同上
      border: '#2c2f36', // 主题色白名单: 同上
      scrollThumb: 'rgb(255 255 255 / 0.16)', // 主题色白名单: 同上，暗色那一套
      scrollThumbHover: 'rgb(255 255 255 / 0.26)', // 主题色白名单: 同上
    },
  }
  return { light: { ...structural.light, ...light }, dark: { ...structural.dark, ...dark } }
}

/** 注入给生成页面的全局变量名（写在提示词里那份契约的落实处，改这里就要一起改提示词） */
export const INPUTS_GLOBAL = '__CANVAS_INPUTS__'
export const UPSTREAM_GLOBAL = '__CANVAS_UPSTREAM__'
export const UI_GLOBAL = '__CANVAS_UI__'

/** 注入给生成页面的**助手对象**名（它替页面处理「往外报」的那两件事，见 buildUiBridge） */
export const BRIDGE_GLOBAL = 'CanvasUI'

/**
 * 把节点里存的 state 变成「能过 postMessage 的普通对象」。
 *
 * ## 为什么必须有这一步（2026-10-13 真机定位到的根因）
 *
 * 节点 data 经 VueFlow 传到组件 props 上时是 **Vue 响应式代理（Proxy）**。
 * 而 postMessage 的**结构化克隆算法遇到 Proxy 会直接抛 DataCloneError**（规范如此，不是能力不足）。
 * 更要命的是这个异常是**同步**抛的 —— 外层一个空 catch 一吞，表现就是「什么都没有发生」：
 * 宿主以为发了、页面一条也没收到，没有任何报错可看。
 * 「刷新后数据在、笔迹回不来、还顺手把槽位图覆盖成空白的」就是它。
 *
 * 做法用 JSON 往返：本状态是笔迹/参数（数字、字符串、数组、普通对象），
 * JSON 往返既是深拷贝、又顺带剥掉所有层的代理，正好是要的语义。
 * （不用 Vue 的 toRaw：它是**浅**的，嵌套笔画里的数组仍是代理。）
 */
export function toCloneableState<T>(state: T): T {
  if (state === null || typeof state !== 'object') return state
  try {
    return JSON.parse(JSON.stringify(state)) as T
  } catch {
    // 极端情况（自引用等）宁可退回原值，也不要让整条上报链挂掉
    return state
  }
}

/**
 * 注入给生成页面的助手 `window.CanvasUI`。
 *
 * ## 为什么要有它（两个「往外说」的通道，页面不用记协议）
 *
 * 1. **setInputs(params)** —— 把**参数**交出去（笔迹、选项、配置都是参数）。
 *    外面走**可撤销**那条路写进节点，所以撤销退的是"你上一次交的参数"，而不是一张图。
 * 2. **save(data, name)** —— 把「产物」（图 / 视频 / 音频 / 文本）交出去。外面走**不进历史**
 *    那条路，并且**覆盖到本节点自己的槽位**（同一个节点永远一份文件）。
 *
 * 为什么上传由**宿主**做、页面不自己请求后台：
 * 沙箱页是不透明源，所有请求都是 `Origin: null`，请求边界根本没法把它和恶意网页区分开。
 * 所以页面只把字节 / 参数 postMessage 给宿主（UiContent.vue，同源、带管理令牌），
 * 由宿主代发并回一条结果。页面永远碰不到网络层。
 * 三种载荷（Blob / Uint8Array / ArrayBuffer）都走结构化克隆，不需要 base64。
 *
 * 注意两端都要校验来源：宿主靠 ev.source 认这个 iframe，页面靠 ev.source===parent 认宿主。
 *
 * ## 页面主动报到（2026-10-13 修「刷新后笔迹回不来」）
 *
 * 原来恢复靠宿主在 iframe 的 load 事件里**猜时机**往里发指令（还试过发四次兜底）。
 * 真机逐层取证的结论是：宿主那几次消息**一条都进不来** —— 页面刷新后 data.uiState
 * 明明在、iframe 也活着，就是收不到；而同一个 iframe 上由父页面手动发的同一条指令
 * **立刻就通**。
 *
 * 根因是「时序赌注」本身：消息**早于** iframe 文档建好监听就发出去，等于白发；宿主只看得见
 * load，看不见「页面什么时候开始听」。多发几次只是把概率调大，不是修好。
 *
 * 现在把方向反过来 —— **页面报到，宿主应答**：
 *   1) 页面脚本一跑起来就发 type:"ready" 报到。这一步在同步脚本里，报到发得出去，
 *      就说明它必定已经能收消息；
 *   2) 宿主收到报到（也认 load 做兜底）才把状态送回来。
 * 「报到」永远发生在「能收消息」之后，时序赌注消失，重发链整条删掉。
 *
 * 报到在 DOMContentLoaded / load 时还会再发一次：两边都幂等（页面收到状态是
 * 「清空 + 重放 + 出图」，重复收到只是白重放一遍，不丢东西）。
 */
export function buildUiBridge(token?: string): string {
  const S = String.fromCharCode(39)
  // 两个数据全局的名字（注入时由 bootstrap 赋值；这里要用同一份，别写死字面量）
  const IN = JSON.stringify(INPUTS_GLOBAL)
  const UP = JSON.stringify(UPSTREAM_GLOBAL)
  return [
    '<script>',
    '(function(){',
    // 每条上行消息都带上宿主注入的随机令牌：iframe 被导航到外部页面后，
    // 外部页面（仍是沙箱不透明源 'null'）拿不到令牌，无法冒充生成页面发桥接消息。
    '  function post(msg){' + (token ? ' msg.__canvasUiToken = ' + JSON.stringify(token) + ';' : '') + ' parent.postMessage(msg, ' + S + '*' + S + '); }',
    '  var cmdHandlers = [];',
    // 请求-回包：每条代发请求带一个 reqId，宿主回 {__canvasUi:1, type:'*-result', reqId}。
    // 页面这边只留 pending 表，按 reqId 结算；不再自己 fetch。
    '  var seq = 0, pending = {};',
    '  function call(type, fields, hooks){',
    '    hooks = hooks || {};',
    '    return new Promise(function(resolve, reject){',
    '      var id = ' + S + 'q' + S + ' + (++seq);',
    '      var p = pending[id] = { resolve: resolve, reject: reject, onTaskEvent: hooks.onTaskEvent };',
    // 中止语义沿用旧版：只结束等待、resolve 成 cancelled，不替调用方去取消后台任务。
    '      if (hooks.signal) {',
    '        var onAbort = function(){',
    '          if (!pending[id]) return; delete pending[id];',
    '          resolve({ ok: false, state: ' + S + 'cancelled' + S + ' });',
    '        };',
    '        if (hooks.signal.aborted) { onAbort(); return; }',
    '        hooks.signal.addEventListener(' + S + 'abort' + S + ', onAbort);',
    '        p.cleanup = function(){ hooks.signal.removeEventListener(' + S + 'abort' + S + ', onAbort); };',
    '      }',
    '      fields = fields || {};',
    '      fields.__canvasUi = 1; fields.type = type; fields.reqId = id;',
    '      post(fields);',
    '    });',
    '  }',
    '  function settle(m){',
    '    var p = pending[m.reqId];',
    // 取消不是错误：旧实现 resolve({ok:false,state:'cancelled'})，这里保持一致。
    '    if (p) { delete pending[m.reqId]; if (p.cleanup) p.cleanup();',
    '      if (m.ok === false && m.state !== ' + S + 'cancelled' + S + ') p.reject(new Error(m.error || ' + S + '宿主代发失败' + S + '));',
    '      else p.resolve(m); }',
    '  }',
    '  function ready(){ post({ __canvasUi: 1, type: ' + S + 'ready' + S + ' }); }',
  /*
   * 快捷键透传（2026-12-04 用户口径）：鼠标点进生成页面后，按键落在 iframe 文档里，
   * 宿主收不到 k / g / Esc（DOM 事件不跨文档冒泡）。这里只做**一件事**：把裸键报给宿主，
   * 宿主再决定切全屏 / 退出全屏 / 转交画布。
   *
   * 输入框里按 k / g 必须保持原样（那是用户在打字），所以先判 target；Esc 除外。
   */
  '  window.addEventListener(' + S + 'keydown' + S + ', function(e){',
  /*
   * Esc 一律透传：它是「退出全屏 / 退出交互」的明确意图，焦点在哪个输入控件里都一样。
   * k / g 只在**裸键**且非输入态时透传：
   *   · 裸键 —— Ctrl+K / Cmd+G 这类组合是生成页面自己的快捷键，抢了会改变它的行为；
   *   · 非输入态 —— 输入框里那一个字母是用户在打字，不能抢走。
   */
  '    if (e.key !== ' + S + 'Escape' + S + ' && e.key !== ' + S + 'k' + S + ' && e.key !== ' + S + 'g' + S + ') return;',
  '    if (e.key !== ' + S + 'Escape' + S + ') {',
  '      if (e.ctrlKey || e.metaKey || e.altKey) return;',
  '      var t = e.target;',
  '      if (t && (t.tagName === ' + S + 'INPUT' + S + ' || t.tagName === ' + S + 'TEXTAREA' + S + ' || t.isContentEditable)) return;',
  '    }',
  '    post({ __canvasUi: 1, type: ' + S + 'host-key' + S + ', key: e.key });',
  '  }, true);',
    '  window.addEventListener(' + S + 'message' + S + ', function(e){',
    '    if(e.source !== parent) return;',
    '    var d = e.data; if(!d) return;',
    // 代发回包（save-result / task-result / task-event）
    '    if (d.__canvasUi === 1 && d.reqId) {',
    '      if (d.type === ' + S + 'task-event' + S + ') {',
    '        var pe = pending[d.reqId];',
    '        if (pe && pe.onTaskEvent) pe.onTaskEvent(d.event || {});',
    '        return;',
    '      }',
    '      settle(d);',
    '      return;',
    '    }',
    '    if(!d.__canvasUiCmd) return;',
  // ★ 收到新数据先把两个全局变量刷新掉，再通知 onChange。
  //
  // 为什么必须刷新（2026-11-26 真机：没有连线却显示「上游 图片 1」）：
  // 界面的通行写法是**每次现读** `window.__CANVAS_UPSTREAM__`（手册里那个例子就是）。
  // 而这里以前只回调 onChange，全局变量永远停在文档加载那一刻 ——
  // 删掉连线后，读全局变量的界面自然还看到旧上游，看着就像写死的假数据。
    '    if (d.type === ' + S + 'data' + S + ') {',
  '      if (d.upstream !== undefined) window[' + UP + '] = d.upstream;',
  '      if (d.inputs !== undefined) window[' + IN + '] = d.inputs;',
  /*
   * 主题跟着同一条消息走（2026-11-27 用户实测：切主题色整个节点被重构/重载）。
   *
   * 以前 theme 是 srcdoc 的依赖 —— 一换主题，srcdoc 字符串变了，浏览器重建整份文档：
   * 用户正在输的内容全丢、脚本从头再跑。这跟"上游/参数变化不重挂"是同一类问题。
   * 现在主题只做两件事，都不碰文档生命周期：
   *   ① 更新 __CANVAS_UI__.theme（界面现读它做深浅分支的写法继续有效）；
   *   ② 给 <html data-theme> 打上新值（CSS 里 html[data-theme="dark"] 那类写法也继续有效）。
   * 老界面两种写法都能吃到，不需要自己监听任何新东西。
   */
  '      if (d.ui !== undefined) {',
  '        var ui = window[' + JSON.stringify(UI_GLOBAL) + '];',
  '        var next = {};',
  '        for (var k in ui) if (Object.prototype.hasOwnProperty.call(ui, k)) next[k] = ui[k];',
  '        for (var k2 in d.ui) if (Object.prototype.hasOwnProperty.call(d.ui, k2)) next[k2] = d.ui[k2];',
  '        window[' + JSON.stringify(UI_GLOBAL) + '] = next;',
  '        var root = document.documentElement;',
  '        if (next.theme) root.setAttribute(' + S + 'data-theme' + S + ', next.theme);',
  // 滚动条那两格颜色是按主题算好的值，随消息一起送（壳里的 CSS 用 var() 读它们）。
  '        if (d.scrollThumb) {',
  '          root.style.setProperty(' + S + '--ui-scroll-thumb' + S + ', d.scrollThumb);',
  '          root.style.setProperty(' + S + '--ui-scroll-thumb-hover' + S + ', d.scrollThumbHover || d.scrollThumb);',
  '        }',
  '      }',
  '    }',
    '    for(var i = 0; i < cmdHandlers.length; i++){',
    '      try { cmdHandlers[i](d); } catch(err) {}',
    '    }',
    '  });',
    '  ready();',
    '  if(document.readyState === ' + S + 'loading' + S + '){',
    '    document.addEventListener(' + S + 'DOMContentLoaded' + S + ', ready);',
    '  }',
    '  window.addEventListener(' + S + 'load' + S + ', ready);',
    '  window[' + JSON.stringify(BRIDGE_GLOBAL) + '] = {',
  // ── 交参数 ────────────────────────────────────────────────────
  // 用户 2026-10-13 定的口径（我绕了好几圈才懂）：**没有"状态"这个东西，
  // 它就是参数**。所以你交上去的笔迹/选项，跟"上游给的素材"是同一类东西 ——
  // 都是**这个节点的参数**，都会出现在 __CANVAS_INPUTS__ 里。
  //
  '    setInputs: function(params){ post({ __canvasUi: 1, type: ' + S + 'state' + S + ', state: params }); },',
  // ── 声明输出类型（右侧端口）────────────────────────────────────
  // 用户 2026-11-17：输出类型是这个节点自己的配置，不是类型写死的。
  // 传 image/video/audio/text 就有对应的输出口；传空 / null 就没有输出口。
  // 不调用也没关系：产物一落地（save / task 的 ctx.save）会自动按扩展名补上。
  '    setOutputType: function(type){',
  '      var v = (type === null || type === undefined) ? ' + S + "" + S + ' : String(type).toLowerCase();',
  '      post({ __canvasUi: 1, type: ' + S + 'output-type' + S + ', value: v });',
  '    },',
  // ── 参数变了，就一个监听 ────────────────────────────────────────
  // 对界面来说永远是同一件事：**这个节点的参数变了，照着重画**。
  // 不拆成 onUpstream / onState 那些 —— 那些都是同一个东西的不同叫法。
  //
  // 回调参数：
  //   { upstream, inputs }   ← 上游素材 + 参数（含你自己交上去的那些）
  '    onChange: function(fn){',
  '      cmdHandlers.push(function(d){',
  '        if (d.type === ' + S + 'data' + S + ') fn({ upstream: d.upstream, inputs: d.inputs });',
  '      });',
  '    },',
    // ── 交产物 ────────────────────────────────────────────────
    // 与脚本侧的 ctx.save **同名、同手感**：字节或字符串都收，默认落本节点槽位。
    // 与脚本侧的 ctx.save **同名同手感**：一边叫 save、一边叫别的，手册得解释两遍、AI 也容易记混。
    '    save: function(data, name){',
    '      var bytes = data;',
    '      if (typeof data === ' + S + 'string' + S + ') {',
    '        bytes = new Blob([data], { type: ' + S + 'text/plain' + S + ' });',
    '      }',
    '      var fname = String(name || ' + S + 'out.png' + S + ');',
    '      var withExt = /\\./.test(fname) ? fname : fname + ' + S + '.png' + S + ';',
    '      return call(' + S + 'save' + S + ', { payload: bytes, name: withExt })',
    '        .then(function(j){',
    // 文本把**正文**一起报上去：下游读的 data.text 一直是内容、不是地址（文本节点就是这样）。
    // 与脚本侧 ctx.save 同一条规矩 —— 两边不一致的话，同一个界面用哪半边写法结果就不同。
    "          post({ __canvasUi: 1, type: " + S + "output" + S + ", url: j.url, text: (typeof data === " + S + "string" + S + ") ? data : undefined });",
    '          return j.url;',
    '        });',
    '    },',
    // ── 叫后台干活 ────────────────────────────────────────────
    // 为什么还要包一层：canvasId / nodeId、等待语义、日志订阅都在宿主那边拼好；
    // 页面只用说「跑哪个脚本、要不要日志」。
    // subscribe=true 时宿主订阅 SSE，用 task-event 把日志/进度转回来，终局走 task-result。
    '    task: function(name, methods, args, opts){',
    '      opts = opts || {};',
    // 回调名两种都认：onLog / onProgress 是手册里的写法，log / progress 是凭直觉写的。
    // 只认前者的话，写成 log 的界面既不会订阅事件、也拿不到终局结果 —— 最后只看到
    // 一句“Cannot read properties of undefined”（用户 2026-11-17 实测：静音裁剪节点）。
    '      var onLog = opts.onLog || opts.log;',
    '      var onProgress = opts.onProgress || opts.progress;',
    '      var wantEvents = !!(onLog || onProgress) && opts.wait !== true;',
    '      var onEvent = function(ev){',
    '        if (ev.type === ' + S + 'log' + S + ' && onLog) onLog(ev.line);',
    '        else if (ev.type === ' + S + 'progress' + S + ' && onProgress) onProgress(ev.value);',
    '      };',
    '      var body = { name: String(name), methods: String(methods), args: args || [],',
    '        wait: opts.wait === true, subscribe: wantEvents };',
    '      var hooks = { onTaskEvent: wantEvents ? onEvent : undefined, signal: opts.signal };',
    '      return call(' + S + 'task' + S + ', body, hooks).then(function(j){',
    '        if (j.state === ' + S + 'cancelled' + S + ') return j;',
    '        if (j.ok === false) throw new Error(j.error || ' + S + '脚本跑失败了' + S + ');',
    // 既没订阅、又没等结果时后台只回 state: running。别再让调用方拿着半截回包去猜：
    // 明确说清楚缺什么，比一句 undefined 的报错有用得多。
    '        if (j.state === ' + S + 'running' + S + ' && j.result === undefined) {',
    '          var err = new Error(' + S + '后台还在跑，但这次没订阅进度：传 opts.log / opts.progress，或用 opts.wait: true 等结果' + S + ');',
    '          err.runId = j.runId;',
    '          throw err;',
    '        }',
    '        return j;',
    '      });',
    '    },',
    // 取消（要自己留 runId：它不写进节点，是这次调用的凭证）
    '    cancel: function(runId){',
    '      return call(' + S + 'task-cancel' + S + ', { runId: runId })',
    '        .catch(function(err){ return { ok: false, error: err.message }; });',
    '    },',
    // ── 直接调后台接口（经宿主代发）────────────────────────────
    // 沙箱页是不透明源，自己 fetch 会被请求边界拒绝（Origin: null），
    // 所以这里把「路径 + 方法 + 头 + 体」交给宿主，由它带令牌与同源身份发。
    // 返回形状尽量贴近 fetch：{ ok, status, json(), text(), arrayBuffer() }。
    '    api: function(path, init){',
    '      init = init || {};',
    '      var headers = init.headers || {};',
    '      var body = init.body;',
    '      return call(' + S + 'api' + S + ', { path: String(path), method: init.method || ' + S + 'GET' + S + ',',
    '        headers: headers, body: body == null ? null : body })',
    '        .then(function(j){',
    '          var bytes = j.body;',
    '          var textCache = null;',
    '          return {',
    '            ok: j.status >= 200 && j.status < 300,',
    '            status: j.status,',
    '            headers: {',
    '              get: function(k){ return (j.headers || {})[String(k).toLowerCase()] || null; },',
    '            },',
    '            arrayBuffer: function(){ return Promise.resolve(bytes); },',
    '            text: function(){',
    '              if (textCache === null) textCache = new TextDecoder().decode(bytes);',
    '              return Promise.resolve(textCache);',
    '            },',
    '            json: function(){',
    '              if (textCache === null) textCache = new TextDecoder().decode(bytes);',
    '              return Promise.resolve(JSON.parse(textCache));',
    '            },',
    '          };',
    '        });',
    '    },',
  '  };',
    '})();',
    '<\/script>',
  ].join('\n')
}

/** 生成页面的外壳样式（铺满卡片、深浅色都对） */
export const SHELL_STYLE = [
  'html, body { margin: 0; padding: 0; width: 100%; height: 100%; }',
  'body { font: 13px/1.5 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }',
  "html[data-theme='light'] body { color: #374151; background: transparent; }", // 主题色白名单: iframe 是不透明源，取不到宿主主题变量（见下方说明）
  "html[data-theme='dark'] body { color: #d1d5db; background: transparent; }", // 主题色白名单: 同上，暗色那一套
  '* { box-sizing: border-box; }',
  /**
   * 滚动条：与宿主同一个观感（细、低对比）。
   *
   * 为什么必须在**这里**写：生成页住在 `sandbox` iframe 里，是独立文档 ——
   * 宿主主题插件（plugin-theme-components/styles/scrollbars.css）的 `*::-webkit-scrollbar`
   * 进不来。不写的话节点里就是浏览器默认的 15px 粗滚动条，比画布其它地方大一倍
   * （用户 2026-11-17 截图指出）。颜色用下面注入的 --ui-scroll-thumb 变量，跟着亮/暗色走。
   */
  '* { scrollbar-width: thin; scrollbar-color: var(--ui-scroll-thumb, rgb(128 128 128 / 0.45)) transparent; }',
  '*::-webkit-scrollbar { width: 6px; height: 6px; }',
  '*::-webkit-scrollbar-track { background: transparent; }',
  '*::-webkit-scrollbar-thumb { border-radius: 6px; background: var(--ui-scroll-thumb, rgb(128 128 128 / 0.45)); }',
  '*::-webkit-scrollbar-thumb:hover { background: var(--ui-scroll-thumb-hover, rgb(128 128 128 / 0.65)); }',
  '*::-webkit-scrollbar-corner { background: transparent; }',
].join('\n')

/**
 * 当前画布的**主题色板**（亮 / 暗两套值都带上）。
 *
 * 为什么要给：生成物住在沙箱里，**读不到宿主 html 上的 CSS 变量**（不透明源 + 另一个文档），
 * 所以「跟着画布配色」这件事只能由宿主把值送进去。
 *
 * 给了**不等于**必须用 —— 与用户口径一致：「你提供是一回事，AI 参不参考又是另外一回事」。
 * 手册里写的是「想跟画布一致就用这些；想自己配色也行」。
 */
export interface UiPalette {
  light: Record<string, string>
  dark: Record<string, string>
}

/** 渲染 iframe 时的运行参数 */
export interface SrcdocOptions {
  /** 浅色还是深色（跟着画布走） */
  theme?: 'light' | 'dark'
  /** 节点 id（生成的界面里可能用它自查时带上） */
  nodeId?: string
  /** 后台绝对地址（写进 __CANVAS_UI__ / <base>，界面拿它拼请求地址） */
  baseUrl?: string
  /** 当前画布 id */
  canvasId?: string
  /**
   * 允许联网（默认 false = 纯展示）。
   *
   * true 时**不写 CSP**，页面像普通浏览器一样（script / style / fetch 都不限）；
   * false 时写一份锁死的 CSP，让「只展示」真正成立。
   */
  allowNetwork?: boolean
  /** 画布主题色板（亮/暗两套）；缺省 = 不给（生成物自己配色） */
  palette?: UiPalette
  /**
   * 桥接上行消息令牌（随机串，只注入给这一份文档）。
   *
   * 沙箱 iframe 被导航到外部页面后仍是不透明源（'null'），单靠 origin 分不出
   * 「真生成页面」和「外站页面」；宿主校验消息里的令牌即可挡住导航后的冒充。
   */
  bridgeToken?: string
}

/**
 * 给生成页面用的 `<base href>`。
 *
 * 为什么需要：srcdoc 文档的地址是 `about:srcdoc`，**相对路径解析不出来**（实测：
 * `fetch("/health")` 直接 TypeError）。有了 base，页面里写相对地址就能落到后台；
 * 模型少犯一类错。文档里已经反复强调"写绝对地址"，这是额外的兜底。
 */
function baseTagHref(raw?: string): string {
  if (!raw) return ''
  try {
    const u = new URL(raw)
    return u.origin + (u.pathname.endsWith('/') ? u.pathname : u.pathname + '/')
  } catch {
    return ''
  }
}

/**
 * 把 AI 的 HTML 组装成一整份可以交给 iframe srcdoc 的文档。
 *
 * 两种形态都认：
 * - 模型给了完整文档（有 html 标签）→ 只往它里面**插**外壳样式、base 与引导脚本；
 * - 模型只给了一段片段（大多数情况）→ 用我们的骨架把它包起来。
 *
 * 为什么不额外「消毒」HTML：真正兜住安全的是 iframe 的 sandbox（不给 allow-same-origin，
 * 生成物拿不到宿主的 localStorage / cookie / DOM）+ 上面那份 CSP（它连不上后台以外的任何地方）。
 * 在这里用正则去洗标签只会一边误伤正常界面、一边漏掉能绕过的写法 —— 那是「看起来很安全」。
 */
export function buildSrcdoc(
  html: string,
  inputs: Record<string, unknown>,
  upstream: readonly UpstreamItem[],
  options: SrcdocOptions = {},
): string {
  const theme = options.theme === 'dark' ? 'dark' : 'light'
  const baseUrl = baseTagHref(options.baseUrl)

  // ⚠️ 这里**绝不能**放 Date.now() 之类每次都变的值。
  //
  // 这个函数的结果直接喂给 iframe 的 srcdoc，而它是上游的一个 computed —— 只要它每次
  // 算出不同的字符串，Vue 就会认定属性变了、去更新 srcdoc，浏览器随即**整页重载**那个 iframe
  // （2026-10-12 用户实测：拖节点时里面的界面一直在刷新，因为拖动会导致节点数据对象重建、
  //   computed 跟着重算）。纯函数 = 输入没变就不产出新值 = iframe 一次都不重载。
  const uiPayload: Record<string, unknown> = {
    theme,
    baseUrl: options.baseUrl ?? '',
    canvasId: options.canvasId ?? 'default',
    nodeId: options.nodeId ?? '',
    // 画布主题色板（亮/暗两套）。给了不代表必须用 —— 手册里是「想跟画布一致就用这些」。
    ...(options.palette ? { palette: options.palette } : {}),
  }
  const bootstrap =
    '<script>window[' + JSON.stringify(INPUTS_GLOBAL) + ']=' + serializeForScript(inputs) + ';' +
    'window[' + JSON.stringify(UPSTREAM_GLOBAL) + ']=' + serializeForScript(upstream) + ';' +
    'window[' + JSON.stringify(UI_GLOBAL) + ']=' + serializeForScript(uiPayload) + ';</script>'

  /*
   * CSP：**只有纯展示档才写**（允许联网时像普通浏览器一样，不设限制）。
   * 这里由宿主注入，不由 AI 生成的 HTML 负责 —— 它写不写、写错都没关系。
   */
  const csp = buildCsp(!options.allowNetwork)

  /*
   * 滚动条颜色跟着主题走：壳里的 CSS 用的是 --ui-scroll-thumb / --ui-scroll-thumb-hover，
   * 但这两个变量的值来自宿主主题，跨不过沙箱边界 —— 所以按当前亮/暗色值写进根元素。
   * 拿不到色板（生成时没给）就什么都不写，CSS 里那两处 var() 有兜底色。
   */
  const themeColors = options.palette?.[theme]
  const scrollVars =
    themeColors && themeColors.scrollThumb
      ? '<style>:root{--ui-scroll-thumb:' + themeColors.scrollThumb + ';' +
        '--ui-scroll-thumb-hover:' + (themeColors.scrollThumbHover || themeColors.scrollThumb) + ';}</style>'
      : ''

  const head =
    '<meta charset="utf-8">' +
    // 只有纯展示档才有 CSP（允许联网时为空串，连 meta 都不写 —— 与普通页面一致）
    (csp ? '<meta http-equiv="Content-Security-Policy" content="' + csp + '">' : '') +
    (baseUrl ? '<base href="' + baseUrl + '">' : '') +
    '<style>' + SHELL_STYLE + '</style>' +
    scrollVars +
    bootstrap +
    // 助手（window.CanvasUI）：页面用它把「状态」与「产物」交出来，不必自己记 postMessage 协议。
    buildUiBridge(options.bridgeToken)

  const body = html.trim()

  // 完整文档：插进 head 之后（没有 head 就插在 html 之后，再不行插到最前）
  if (/<html[\s>]/i.test(body)) {
    const headMatch = /<head[^>]*>/i.exec(body)
    if (headMatch && headMatch.index !== undefined) {
      const at = headMatch.index + headMatch[0].length
      return body.slice(0, at) + head + body.slice(at)
    }
    const htmlMatch = /<html[^>]*>/i.exec(body)
    if (htmlMatch && htmlMatch.index !== undefined) {
      const at = htmlMatch.index + htmlMatch[0].length
      return body.slice(0, at) + head + body.slice(at)
    }
    return head + body
  }

  // 片段：套我们的骨架
  return (
    '<!DOCTYPE html><html data-theme="' + theme + '"><head>' + head + '</head><body>' + body + '</body></html>'
  )
}

