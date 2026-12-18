/**
 * createCanvasMcpServer —— 把画布能力包成 MCP 工具。
 *
 * 设计取向：**面向 AI 的最小可用面**。
 * - 读：`canvas_get` 一次给全量（节点+边），AI 先看清再动手。
 * - 写：全部收敛到 `canvas_batch_nodes` / `canvas_batch_edges`，三段式
 *   `{add, delete, update}` 一次合并执行 —— 不暴露单点原语，省得 AI 反复往返。
 *   连线这条只收节点 id（没有端口/类型/自定 id 可填）：端口由网页端固定为右出左入。
 * - 另给 `canvas_overview` 一个"只看规模"的轻量读数，避免大画布每次读全量。
 *
 * 数据面：全部经 `CanvasDocument` 落到网页端同一份 `canvas:*` key 上，
 * 所以 AI 改完刷新浏览器就能看到，不需要任何同步机制。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { CanvasDocument } from './canvasDoc.js'
import type { ProviderRegistry } from '../providers/registry.js'
import type { TaskManager } from '../tasks/taskManager.js'
import type { ActionDef } from '../providers/types.js'
import { computeActionLabels, actionTextInputOf } from '../routes/actionLabels.js'
import { DEFAULT_CANVAS_ID } from '../store/canvasPaths.js'
import { kindOfMime, mimeFromName } from '../store/mime.js'
import {
  parseResourceNameFromUrl,
  isSafeResourceName,
  toResourceUrl,
} from '../store/canvasResources.js'
import type { McpToolDef } from '../serverFramework/mcp.js'
import {
  skillRefsOfAction,
  skillHintOf,
  displayDescription,
} from '@plume-canvas/plugin-agent/server/skills/refs.js'

/**
 * CanvasDocument 的最小用面（工具只用到这几个方法）。
 *
 * 抽成接口是为了「按画布取文档」—— 默认画布用服务启动时建好的那一个实例，
 * 其它画布每次现建一个（轻量对象，内部只是拼路径）。
 */
export interface CanvasDocLike {
  read(): Promise<{
    nodes: Array<{ id: string; type: string; data?: Record<string, unknown> }>
    edges: Array<{ source: string; target: string }>
    viewport?: unknown
  }>
  /** 返回值里 `url` 是**同源 URL**（`/api/canvases/<画布id>/resources/<哈希>`） */
  saveResource(bytes: Uint8Array, opts?: { fileName?: string; mime?: string }): Promise<{
    url: string
    size: number
    mime: string
  }>
  listResources(): Promise<string[]>
  /**
   * 带类型信息的资源清单（可选：老调用方 / 极简替身不一定实现）。
   * 缺了时 resource_list 退回 listResources + 本地拼 —— 但拿不到 mime/kind，前端只能按名字猜。
   */
  listResourceInfos?(): Promise<Array<{ name: string; mime: string; kind: 'image' | 'video' | 'audio' | 'other'; url: string }>>
  batchNodes(input: unknown): Promise<{
    ok: boolean
    added: string[]
    deleted: string[]
    updated: string[]
    errors: Array<{ message: string }>
  }>
  batchEdges(input: unknown): Promise<{
    ok: boolean
    added: string[]
    deleted: string[]
    updated: string[]
    errors: Array<{ message: string }>
  }>
}

/** 按画布 id 取文档；返回 undefined = 该画布不存在（工具据此报错，而不是悄悄写进 default） */
export type CanvasDocResolver = (canvasId: string) => Promise<CanvasDocLike | undefined> | CanvasDocLike | undefined

/** 参考素材（交给 provider 的一份上游内容） */
export interface CanvasResourceRef {
  id?: string
  kind: string
  name?: string
  url?: string
  value?: string
}

/**
 * 给 AI 看的平台只读视图。
 *
 * **绝不带密钥**：配置项只给「有没有值」，值本身由宿主在生成这个视图时丢掉。
 */
export interface ProviderReadonlyView {
  id: string
  title?: string
  description?: string
  origin: 'user' | 'plugin' | 'builtin'
  owner?: { kind: 'plugin'; id: string; title?: string }
  enabled: boolean
  deletable: boolean
  configFields: Array<{
    key: string
    label?: string
    description?: string
    type: string
    required?: boolean
    /** 这个字段有没有填值（secret 也只看这个） */
    hasValue: boolean
  }>
  accounts: Array<{ id: string; name?: string; default?: boolean; filledFields: string[] }>
  models: Array<{
    id: string
    title: string
    description?: string
    nodeTypes: string[]
    enabled: boolean
    /** 这个模型建议用的技能（Provider 声明；Agent 按需安装） */
    skillRefs?: Array<Record<string, unknown>>
  }>
}

/** 参数当前显示文案（与前端一致：有 options 用 label，否则原样） */
function paramLabelsOf(action: ActionDef, values?: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of action.fields ?? []) {
    const v = values?.[p.key]
    if (v === undefined || v === null || v === '') continue
    const opt = p.options?.find((o) => String(o.value) === String(v))
    out[p.key] = opt ? opt.label : String(v)
  }
  return out
}

/** 参数摘要（与底栏一致：只显示改过默认值的；最多两个 + N） */
function paramSummaryOf(action: ActionDef, values?: Record<string, unknown>): string {
  const rows = action.fields ?? []
  if (rows.length === 0) return ''
  const changed: string[] = []
  for (const p of rows) {
    const v = values?.[p.key]
    if (v === undefined || v === null || v === '') continue
    if (p.default !== undefined && String(p.default) === String(v)) continue
    const label = paramLabelsOf(action, values)[p.key]
    if (!label) continue
    const name = (p.label ?? '').trim()
    changed.push((p.options?.length ?? 0) > 0 || !name ? label : name + ' ' + label)
  }
  if (changed.length === 0) return '参数'
  if (changed.length <= 2) return changed.join(' · ')
  return changed.slice(0, 2).join(' · ') + ' +' + (changed.length - 2)
}

/**
 * 从目标节点的**入边**收集参考素材（纯函数，可单测）。
 *
 * 语义与底栏一致：「连进来的就算素材」。provider 的参考图只认 `input.resources`，
 * 所以 MCP 下单时必须自己从边算出这份清单，否则参考图根本没传过去。
 * 按边出现的顺序、去重；图片/视频取媒体地址，文本取 text。
 */
export function collectReferenceResources(
  nodes: Array<{ id: string; type: string; data?: Record<string, unknown> }>,
  edges: Array<{ source: string; target: string }>,
  targetNodeId: string,
  extraNodeIds: string[] = [],
  canvasId = '',
): CanvasResourceRef[] {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const wanted = [...edges.filter((e) => e.target === targetNodeId).map((e) => e.source), ...extraNodeIds]
  const out: CanvasResourceRef[] = []
  const seen = new Set<string>()
  for (const id of wanted) {
    if (seen.has(id)) continue
    seen.add(id)
    const n = byId.get(id)
    if (!n) continue
    const d = (n.data ?? {}) as Record<string, unknown>
    // 文本节点给 'text'（与底栏同一套词表）：provider 的 textBlocks 只认它，
    // 给 'other' 会让参考文本被当成「平台不收」静默丢掉。
    const kind = n.type === 'video' ? 'video' : n.type === 'audio' ? 'audio' : n.type === 'image' ? 'image' : 'text'
    // 媒体地址统一 `data.url`（用户 2026-12-02）；没有地址时回退用 resourceId 拼同源地址。
    // 很多媒体节点持久化时只写了 resourceId，只认地址会丢参考图（不只影响 ffmpeg provider）。
    const url =
      (typeof d.url === 'string' && d.url ? d.url : undefined) ??
      (typeof d.resourceId === 'string' && d.resourceId
        ? toResourceUrl(canvasId, d.resourceId.replace(/^[^/]+\//, ''))
        : undefined)
    const text = typeof d.text === 'string' ? d.text : undefined
    const name = typeof d.label === 'string' && d.label.trim() !== ''
      ? d.label
      : kind === 'video' ? '视频' : kind === 'audio' ? '音频' : kind === 'image' ? '图片' : '文本'
    out.push({ id, kind, name, ...(url ? { url } : {}), ...(text && !url ? { value: text } : {}) })
  }
  return out
}

/** 工具清单（给 `--list-tools` 与诊断用；与实际注册保持一致） */
export interface McpTool {
  name: string
  description: string
}

export const TOOL_LIST: McpTool[] = [
  { name: 'canvas_list_canvases', description: '列出所有画布（id + 名字），写画布前用它确认该往哪张画布写' },
  { name: 'canvas_get', description: '读取整张画布（节点/连线/视口全量），供 AI 掌握画布当前全貌' },
  { name: 'canvas_overview', description: '只读画布规模（节点数/边数/节点类型分布），大画布时先看这个再决定要不要读全量' },
  { name: 'canvas_add_media', description: '一步往画布放一份媒体（上传字节 → 建对应类型的节点）：type=image/video/audio，支持本地路径 / http(s) 链接 / dataURL' },
  { name: 'resource_upload', description: '把资源字节交给服务器（本地路径 / http(s) 链接 / base64 / 已有 dataURL），返回稳定 URL 供节点引用' },
  { name: 'resource_list', description: '列出本画布已存资源（名字 / 类型 / 访问地址），据此判断每个资源该当图、视频还是音频用' },
  { name: 'resource_local_path', description: '把画布资源的同源地址（或节点）翻成本机磁盘绝对路径；喂 ffmpeg / 自己读文件时用' },
  { name: 'canvas_resource_fetch', description: '取回画布资源的字节（base64 + 落一份到 Agent 工作目录），不必关心它在磁盘哪里' },
  { name: 'canvas_batch_nodes', description: '节点批量增删改（add/delete/update 合并一次执行）' },
  { name: 'canvas_batch_edges', description: '连线增删改（只收节点 id；连线 id 自动生成）' },
  { name: 'ask', description: '向用户发起一次带选项 / 输入框的询问；确认后返回用户填写的值' },
  { name: 'render_ui', description: '把一段 HTML 渲染成观察卡；普通工具调用，不阻塞、不确认' },
  { name: 'generation_actions', description: '列出后台可用的生成动作（模型 + 要什么参数），AI 据此挑一个' },
  { name: 'generation_providers', description: '列出平台（来源 / 是否启用 / 配置项是否填好 / 有哪些账号），只读、不返回密钥' },
  { name: 'generation_quote', description: '按当前参数和素材估算这次生成的档位摘要与人民币价格（只读、不扣费）' },
  { name: 'generation_create', description: '提交一次生成任务（不开页面也能干活）；结果写回指定节点' },
  { name: 'generation_status', description: '查一次生成任务的状态与产物' },
  { name: 'skill_status', description: '查看技能库里哪些技能已安装、缺失或失败，以及失败原因' },
  { name: 'skill_ensure', description: '按 key 或 GitHub / npx 引用安装技能；装好后读返回目录里的 SKILL.md' },
]

/** 列出所有工具 */
export function listTools(): McpTool[] {
  return TOOL_LIST
}

/** 位置参数（多处复用） */
const positionSchema = z.object({ x: z.number(), y: z.number() })

/**
 * 连线工具只认节点 id。旧字段（id/type/handle/data）不再对外暴露，但调用方塞进来时必须
 * **明确报错**而不是静默丢掉：AI 若写了 sourceHandle:'out'，它会以为端口已按自己的意思配好，
 * 而实际保存的是一条默认端口的线 —— 这正是 2026-10-25 用户报的底部中心连线问题的来源。
 */
function rejectLegacyEdgeFields(
  entries: unknown[],
  kind: 'add' | 'update',
): { index: number; key: string } | null {
  const allowed = kind === 'add' ? new Set(['source', 'target']) : new Set(['id', 'source', 'target'])
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (!e || typeof e !== 'object' || Array.isArray(e)) continue
    for (const key of Object.keys(e)) {
      if (allowed.has(key)) continue
      return { index: i, key }
    }
  }
  return null
}

/** 媒体地址字段（用户 2026-12-02：任何媒体类型都只写 `url`） */
const MEDIA_URL_FIELD = 'url'

/** 媒体类型 → 原文件名落点（展示用；缺省就不写） */
const MEDIA_NAME_FIELD_BY_TYPE: Record<'image' | 'video' | 'audio', string> = {
  image: 'imageName',
  video: 'videoName',
  audio: 'audioName',
}

export function createCanvasMcpServer(
  doc: CanvasDocument | CanvasDocLike,
  registry?: ProviderRegistry,
  tasks?: TaskManager,
  /** 插件注册的额外 MCP 工具（ctx.mcp 的落点）；缺省 = 没有插件工具 */
  pluginTools?: McpToolDef[],
  /**
   * 按画布取文档。**必须给**才能多画布工作：AI 传 `canvasId` 时用它取对应画布，
   * 不传则用默认画布（`doc`）。缺省时退回「只有默认画布」的旧行为（测试 / 单画布够用）。
   */
  resolveDoc?: CanvasDocResolver,
  /** 列出全部画布（画布 id + 名字）。给 AI 用来发现「该往哪张画布写」的 id */
  listCanvases?: () => Promise<Array<{ id: string; name: string }>>,
  /**
   * 数据根（`<根>/canvases` 的上一级）。
   *
   * 只给「把同源地址翻成磁盘路径」的两个工具用（`resource_local_path` /
   * `canvas_resource_fetch`）。拿不到就不返回路径 ——
   * 宁可少给一个字段，也不编一个可能是错的绝对路径。
   */
  dataRoot?: () => string | undefined,
  /**
   * 「把取回的字节落一份给 Agent 文件工具读」的目录（按画布给）。
   *
   * 为什么需要单独一处：Agent 的文件类工具被限制在它自己的工作目录里，
   * 而画布资源在 `<根>/canvases/<id>/resources` —— 是**兄弟目录**，读不到。
   * 所以取回字节时另存一份到工作目录下，返回 `agentLocalPath` 给它。
   * 不传就不落盘，只回 base64。
   */
  agentFilesDir?: (canvasId: string) => string | undefined,
  /**
   * 平台只读视图（Agent 的 `generation_providers` 用）。
   *
   * 由宿主注入：这里不该知道「配置存在哪个 JSON、密钥怎么掩码」。宿主只交出**已经脱敏**的
   * 平台清单（配置项只说明「有没有填」），MCP 层负责拼成 AI 好读的形状。
   */
  providerView?: () => Promise<ProviderReadonlyView[]> | ProviderReadonlyView[],
  /**
   * 技能库（用户口径 2026-12-04）。
   *
   * Agent 拿到带 skillRefs 的模型后，先用 skill_ensure 安装，
   * 再读根 SKILL.md。不给就不注册这两个工具（老宿主 / 单测）。
   */
  skills?: {
    list(): Promise<Array<{ key: string; title?: string; description?: string; state: string; dir?: string; source?: string; error?: string }>>
    status?(): Promise<Array<{ key: string; title?: string; description?: string; state: string; dir?: string; source?: string; error?: string }>>
    read(key: string): Promise<string | undefined>
    ensure(
      ref: unknown,
      opts?: { link?: boolean; agentId?: string },
    ): Promise<{ key: string; state: string; dir?: string; error?: string; linkedToAgent?: boolean }>
  },
  /**
   * 生成默认参数：按动作和节点类型取用户保存的默认 values。
   * 合并顺序由调用方保证为 用户默认 < 节点已存 < AI 明确给。
   */
  generationDefaults?: (
    actionId: string | undefined,
    kind?: 'image' | 'video' | 'audio' | 'text',
  ) => Promise<{ actionId?: string; values: Record<string, unknown> }>,
): McpServer {
  const server = new McpServer({ name: 'plume-canvas', version: '0.0.0' })
  const toText = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] })

  /** 本次调用该操作哪张画布：给了 canvasId 就按它取（不存在则报错），没给就用默认画布 */
  async function pickDoc(canvasId?: string): Promise<{ doc: CanvasDocument | CanvasDocLike } | { error: string }> {
    if (canvasId) {
      const d = resolveDoc ? await resolveDoc(canvasId) : undefined
      if (!d) return { error: '画布不存在: ' + canvasId }
      return { doc: d }
    }
    return { doc }
  }

  /** 统一的 canvasId 入参（所有读写工具都收） */
  const canvasIdSchema = z
    .string()
    .optional()
    .describe('画布 id（省略 = default）。用户的画布 id 在引用里是 `画布id#节点id` 的前半段；不确定就先 canvas_list_canvases')

  /**
   * 同源资源地址 → 本机磁盘绝对路径。
   *
   * 为什么放在服务端算：数据根随部署变（`.plume` / 容器内路径 / 临时目录），
   * Agent 手上只有 `/api/canvases/<id>/resources/<名>`。让它自己拼等于把一条
   * 「路径规则」写进提示词，改一次布局就全错。
   *
   * 只认白名单里的资源名（内容哈希 / slot-），且路径必须落在本画布的 resources/ 下 ——
   * 调用方给 `../../` 之类拼不出画布外。
   */
  function localPathOf(canvasId: string, name: string): string | undefined {
    const root = dataRoot?.()
    if (!root) return undefined
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(canvasId)) return undefined
    if (!isSafeResourceName(name)) return undefined
    return path.join(root, 'canvases', canvasId, 'resources', name)
  }

  /** 从节点 data 里找它指向的画布资源名（媒体字段 / 产物字段都认） */
  function resourceNameOfNode(canvasId: string, node: { data?: Record<string, unknown> }): string | undefined {
    const d = node.data ?? {}
    for (const key of ['url']) {
      const v = d[key]
      if (typeof v !== 'string' || !v) continue
      const name = parseResourceNameFromUrl(v, canvasId)
      if (name) return name
    }
    // 只写了 resourceId（`<画布>/<名>`）的老/新存档：同样能翻
    const ref = d.resourceId
    if (typeof ref === 'string') {
      const i = ref.indexOf('/')
      if (i > 0) {
        const name = ref.slice(i + 1)
        if (isSafeResourceName(name)) return name
      }
    }
    return undefined
  }

  /**
   * 把"资源来源"取成字节。支持三种给法，覆盖 AI 手里常见的形态：
   * - `path`：服务器本机的文件路径（AI 在本地干活最常见）；
   * - `url` ：http(s) 链接（AI 从网上下到的图）；
   * - `dataUrl` / `base64`：已经拿在手里的字节。
   *
   * 一次只接受一种，说不清就报错 —— 宁可让 AI 明确一次，也不要猜错拿错图。
   */
  async function readResourceSource(src: {
    path?: string
    url?: string
    dataUrl?: string
    base64?: string
    fileName?: string
    mime?: string
  }): Promise<{ bytes: Uint8Array; fileName?: string; mime?: string }> {
    const given = [src.path, src.url, src.dataUrl, src.base64].filter((v) => v !== undefined && v !== '')
    if (given.length === 0) throw new Error('需要给出 path / url / dataUrl / base64 之一')
    if (given.length > 1) throw new Error('path / url / dataUrl / base64 只能给一个')

    if (src.path) {
      const bytes = new Uint8Array(await fs.readFile(src.path))
      const name = src.fileName ?? src.path.split(/[\\/]/).pop() ?? undefined
      return { bytes, ...(name ? { fileName: name } : {}) }
    }
    if (src.url) {
      const res = await fetch(src.url)
      if (!res.ok) throw new Error(`拉取失败 ${res.status}: ${src.url}`)
      const mime = res.headers.get('content-type') ?? undefined
      const bytes = new Uint8Array(await res.arrayBuffer())
      const fromUrl = src.url.split('?')[0].split('/').pop() ?? undefined
      const name = src.fileName ?? fromUrl
      return { bytes, ...(name ? { fileName: name } : {}), ...(mime ? { mime } : {}) }
    }
    const dataUrl = src.dataUrl ?? `data:${src.mime ?? 'application/octet-stream'};base64,${src.base64 ?? ''}`
    const comma = dataUrl.indexOf(',')
    if (comma < 0) throw new Error('dataUrl 格式不对（缺逗号）')
    const header = dataUrl.slice(0, comma)
    const payload = dataUrl.slice(comma + 1)
    const isBase64 = header.includes(';base64')
    const mime = header.slice('data:'.length).split(';')[0] || src.mime || undefined
    const bytes = isBase64
      ? Uint8Array.from(Buffer.from(payload, 'base64'))
      : new Uint8Array(Buffer.from(decodeURIComponent(payload), 'utf8'))
    return { bytes, ...(src.fileName ? { fileName: src.fileName } : {}), ...(mime ? { mime } : {}) }
  }

  /** 资源来源的参数 schema（上传与 add_image 共用） */
  const sourceSchema = {
    path: z.string().optional().describe('服务器本机的文件绝对路径'),
    url: z.string().optional().describe('http(s) 链接'),
    dataUrl: z.string().optional().describe('data:image/png;base64,... 形式'),
    base64: z.string().optional().describe('纯 base64（需配合 mime）'),
    fileName: z.string().optional().describe('文件名（用于推断扩展名/展示名）'),
    mime: z.string().optional().describe('MIME，如 image/png'),
  }

  server.tool(
    'canvas_list_canvases',
    '列出这台服务器上的**所有画布**（id + 名字）。' +
      '写画布前用它确认「该往哪张画布写」——用户正看着哪张，就用哪张的 id；' +
      '所有读写工具的 canvasId 参数都从这里取',
    {},
    async () => {
      if (!listCanvases) return toText({ ok: true, canvases: [] })
      const canvases = await listCanvases()
      return toText({ ok: true, canvases })
    },
  )

  server.tool(
    'canvas_get',
    '读取画布。不给 nodeId = 读整张全量（nodes/edges/viewport），AI 编辑前先读一次掌握现状；' +
      '给 nodeId = 只读那一个节点（引用某个节点时用，不必为看一个节点拉回整张画布）',
    {
      nodeId: z.string().optional().describe('只读这一个节点；省略 = 读整张画布'),
      canvasId: canvasIdSchema,
    },
    async ({ nodeId, canvasId }) => {
      const picked = await pickDoc(canvasId)
      if ('error' in picked) return toText({ ok: false, error: picked.error })
      const snap = await picked.doc.read()
      // 按 id 只取一个：省掉"读全量再自己筛"。找不到就如实回空，不编一个空节点。
      if (nodeId !== undefined) {
        const node = snap.nodes.find((n) => n.id === nodeId)
        if (!node) return toText({ ok: false, error: '节点不存在: ' + nodeId })
        const related = snap.edges.filter((e) => e.source === nodeId || e.target === nodeId)
        const byId = new Map(snap.nodes.map((n) => [n.id, n]))
        return toText({
          ok: true,
          node,
          // 顺带把直接相连的边与对端节点给出：AI 常要"这个节点连了谁"，省一次往返
          edges: related,
          neighbors: related
            .map((e) => byId.get(e.source === nodeId ? e.target : e.source))
            .filter((n): n is NonNullable<typeof n> => n !== undefined)
            .map((n) => ({ id: n.id, type: n.type, label: n.data?.label ?? null })),
        })
      }
      return toText({
        ok: true,
        nodeCount: snap.nodes.length,
        edgeCount: snap.edges.length,
        nodes: snap.nodes,
        edges: snap.edges,
        viewport: snap.viewport ?? null,
      })
    },
  )

  server.tool(
    'canvas_overview',
    '只读画布规模与节点类型分布（不返回节点明细）。大画布时先看这个，避免一次拉回太多内容',
    { canvasId: canvasIdSchema },
    async ({ canvasId }) => {
      const picked = await pickDoc(canvasId)
      if ('error' in picked) return toText({ ok: false, error: picked.error })
      const snap = await picked.doc.read()
      const byType: Record<string, number> = {}
      for (const n of snap.nodes) byType[n.type] = (byType[n.type] ?? 0) + 1
      return toText({ ok: true, nodeCount: snap.nodes.length, edgeCount: snap.edges.length, types: byType })
    },
  )

  server.tool(
    'resource_upload',
    '把资源字节交给服务器存储，返回**同源 URL**（`/api/canvases/<画布>/resources/<哈希>`，可直接写进节点 data.url）。' +
      '来源四选一：path(服务器本机路径) / url(http(s) 链接) / dataUrl / base64+mime。' +
      '返回里的 url 就是那个地址，浏览器直接就能请求。' +
      '同内容只存一份（按内容哈希），重复上传会返回同一个地址',
    { ...sourceSchema, canvasId: canvasIdSchema },
    async (args) => {
      try {
        const picked = await pickDoc(args.canvasId)
        if ('error' in picked) return toText({ ok: false, error: picked.error })
        const src = await readResourceSource(args)
        const stored = await picked.doc.saveResource(src.bytes, {
          ...(src.fileName !== undefined ? { fileName: src.fileName } : {}),
          ...(src.mime !== undefined ? { mime: src.mime } : {}),
        })
        return toText({ ok: true, ...stored })
      } catch (err) {
        return toText({ ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  server.tool(
    'resource_list',
    '列出本画布已存资源（每个资源带 name / mime / kind / url）。kind 是 image/video/audio/other ——' +
      '按扩展名认不出时会读文件头嗅探（画布资源按内容哈希落盘、很多没有扩展名）。' +
      '根据 kind 决定怎么展示：只有 image 能进 <img>，音频硬塞进 <img> 就是裂图',
    { canvasId: canvasIdSchema },
    async ({ canvasId }) => {
      const picked = await pickDoc(canvasId)
      if ('error' in picked) return toText({ ok: false, error: picked.error })
      // 优先用带类型的清单（kind 不全靠调用方猜）；拿不到就退回名字清单，本地补上 url/类型
      const resources = picked.doc.listResourceInfos
        ? await picked.doc.listResourceInfos()
        : (await picked.doc.listResources()).map((name) => ({
            name,
            mime: mimeFromName(name),
            kind: kindOfMime(mimeFromName(name)),
            url: toResourceUrl(canvasId ?? DEFAULT_CANVAS_ID, name),
          }))
      return toText({ ok: true, count: resources.length, resources })
    },
  )

  server.tool(
    'resource_local_path',
    '把「画布资源的同源地址」翻成**本机磁盘绝对路径**（喂 ffmpeg / 自己读文件时用）。' +
      '输入二选一：url（`/api/canvases/<画布>/resources/<名>`，带 origin 或 ?v= 也认）' +
      '或 canvasId + nodeId（自动从那个节点里找它指向的资源）。' +
      '算不出来就明确报错，不会编一个路径。只想拿字节（连路径都不要）用 canvas_resource_fetch。',
    {
      url: z.string().optional().describe('资源地址，如 /api/canvases/<画布>/resources/<名>'),
      canvasId: canvasIdSchema,
      nodeId: z.string().optional().describe('从某个节点里找它指向的资源（与 url 二选一）'),
    },
    async ({ url, canvasId, nodeId }) => {
      const effectiveCanvasId = canvasId ?? DEFAULT_CANVAS_ID
      let name: string | undefined
      if (url) {
        name = parseResourceNameFromUrl(url, effectiveCanvasId)
        if (!name) {
          return toText({
            ok: false,
            error: '这不是画布 ' + effectiveCanvasId + ' 的资源地址：' + url +
              '（只认 /api/canvases/<画布>/resources/<名>；资产库文件走 /api/assets/files/<名>）',
          })
        }
      } else if (nodeId) {
        const picked = await pickDoc(canvasId)
        if ('error' in picked) return toText({ ok: false, error: picked.error })
        const snap = await picked.doc.read()
        const node = snap.nodes.find((n) => n.id === nodeId)
        if (!node) return toText({ ok: false, error: '节点不存在: ' + nodeId })
        name = resourceNameOfNode(effectiveCanvasId, node)
        if (!name) {
          return toText({
            ok: false,
            error: '节点 ' + nodeId + ' 上没有指向本画布资源的字段（url / resourceId 都是空的或不在本画布）',
          })
        }
      } else {
        return toText({ ok: false, error: '要指定 url，或者 canvasId + nodeId' })
      }
      const abs = localPathOf(effectiveCanvasId, name)
      if (!abs) {
        return toText({
          ok: false,
          error: '算不出本机路径（后台没给数据根，或资源名不在白名单：' + name + '）',
        })
      }
      const exists = await fs
        .access(abs)
        .then(() => true)
        .catch(() => false)
      return toText({
        ok: true,
        canvasId: effectiveCanvasId,
        name,
        localPath: abs,
        exists,
        ...(exists ? {} : { note: '文件现在不在磁盘上（可能已被清理 / 还没生成完）' }),
      })
    },
  )

  server.tool(
    'canvas_resource_fetch',
    '直接取回「画布资源」的字节（不必知道它在磁盘哪里）。返回 size / mime / 原始 base64，' +
      '并**自动存一份到 Agent 工作目录**（给客户端文件工具用），返回 agentLocalPath。' +
      '适合：要算哈希、要自己解析像素、要把图贴进别处。只看/引用图请用节点里的 url。',
    {
      url: z.string().optional().describe('资源地址（与 canvasId+nodeId 二选一）'),
      canvasId: canvasIdSchema,
      nodeId: z.string().optional().describe('取这个节点指向的资源'),
      fileName: z.string().optional().describe('存到工作目录时用的文件名（缺省沿用资源名）'),
    },
    async ({ url, canvasId, nodeId, fileName }) => {
      const effectiveCanvasId = canvasId ?? DEFAULT_CANVAS_ID
      let name: string | undefined
      if (url) {
        name = parseResourceNameFromUrl(url, effectiveCanvasId)
        if (!name) return toText({ ok: false, error: '这不是画布 ' + effectiveCanvasId + ' 的资源地址：' + url })
      } else if (nodeId) {
        const picked = await pickDoc(canvasId)
        if ('error' in picked) return toText({ ok: false, error: picked.error })
        const snap = await picked.doc.read()
        const node = snap.nodes.find((n) => n.id === nodeId)
        if (!node) return toText({ ok: false, error: '节点不存在: ' + nodeId })
        name = resourceNameOfNode(effectiveCanvasId, node)
        if (!name) return toText({ ok: false, error: '节点 ' + nodeId + ' 上没有可取的画布资源' })
      } else {
        return toText({ ok: false, error: '要指定 url，或者 canvasId + nodeId' })
      }
      const abs = localPathOf(effectiveCanvasId, name)
      if (!abs) return toText({ ok: false, error: '算不出本机路径（资源名不在白名单：' + name + '）' })
      let bytes: Uint8Array
      try {
        bytes = new Uint8Array(await fs.readFile(abs))
      } catch {
        return toText({ ok: false, error: '读不到文件（可能已被清理 / 还没生成完）：' + abs })
      }
      const mime = mimeFromName(name)
      const wanted = (fileName ?? name).replace(/[^A-Za-z0-9._-]/g, '_')
      const agentDir = agentFilesDir?.(effectiveCanvasId)
      let agentLocalPath: string | undefined
      if (agentDir) {
        try {
          await fs.mkdir(agentDir, { recursive: true })
          const target = path.join(agentDir, wanted)
          await fs.writeFile(target, bytes)
          agentLocalPath = target
        } catch {
          /* 落盘失败不影响取值本身：下面照样回 base64 */
        }
      }
      return toText({
        ok: true,
        canvasId: effectiveCanvasId,
        name,
        size: bytes.byteLength,
        mime,
        ...(agentLocalPath ? { agentLocalPath } : {}),
        base64: Buffer.from(bytes).toString('base64'),
      })
    },
  )

  server.tool(
    'canvas_add_media',
    '一步往画布放一份媒体：先把字节存成画布资源，再建一个对应类型的节点指向它。' +
      '省掉"先 upload 再 batch_nodes 建节点"两次往返 —— AI 说"放个东西进画布"通常就是这个意图。' +
      'type 决定建什么节点：image（默认）/ video / audio；各自的地址写进该类型的媒体字段' +
      '（data.url）。' +
      '来源同样是 path / url / dataUrl / base64 四选一。返回新节点 id 与资源地址（同源 URL）',
    {
      ...sourceSchema,
      canvasId: canvasIdSchema,
      type: z
        .enum(['image', 'video', 'audio'])
        .optional()
        .describe('要放的媒体类型（决定建 image / video / audio 节点），缺省 image'),
      position: positionSchema.optional().describe('可省略；省略则自动摆在现有节点右侧空位'),
      id: z.string().optional().describe('节点 id，可省略（服务端发一个自增数字号，并在 added 里返回）'),
      label: z.string().optional().describe('节点标题（写进 data.label，没有 title 的节点靠它辨认）'),
      data: z.record(z.unknown()).optional().describe('额外写进节点 data 的字段（会与媒体地址合并）'),
    },
    async (args) => {
      try {
        const picked = await pickDoc(args.canvasId)
        if ('error' in picked) return toText({ ok: false, error: picked.error })
        const nodeType = args.type ?? 'image'
        const src = await readResourceSource(args)
        const stored = await picked.doc.saveResource(src.bytes, {
          ...(src.fileName !== undefined ? { fileName: src.fileName } : {}),
          ...(src.mime !== undefined ? { mime: src.mime } : {}),
        })
        // 节点里写**同源 URL**（/api/canvases/<画布>/resources/<哈希>）：
        // 节点里存的东西就该是浏览器/下游能直接请求的地址。
        //
        // 媒体地址统一写 `data.url`（所有节点类型共用）：写错字段节点会渲染成空白。
        const nameField = MEDIA_NAME_FIELD_BY_TYPE[nodeType]
        const data: Record<string, unknown> = { ...(args.data ?? {}), [MEDIA_URL_FIELD]: stored.url }
        if (src.fileName) data[nameField] = src.fileName
        if (args.label) data.label = args.label
        const r = await picked.doc.batchNodes({
          add: [
            {
              type: nodeType,
              ...(args.id !== undefined ? { id: args.id } : {}),
              ...(args.position !== undefined ? { position: args.position } : {}),
              data,
            },
          ],
        })
        if (!r.ok) {
          return toText({ ...r, ok: false, error: r.errors.map((e) => e.message).join('; ') })
        }
        return toText({ ok: true, nodeId: r.added[0], type: nodeType, url: stored.url, size: stored.size, mime: stored.mime })
      } catch (err) {
        return toText({ ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  server.tool(
    'canvas_batch_nodes',
    '节点批量增删改，合并一次执行：{ add:[{type,position?,data?,id?,size?}], delete:[nodeId...], update:[{id,position?,data?,dataUnset?}] }。' +
      'type 用画布注册的节点类型（如 text / image / 3d-preview / image-compare）。' +
      '删节点会连带删掉它的连线。整批先预校验，任一非法则一个都不改（返回 errors）。' +
      'id 可省略，服务端会发一个自增数字 id 并在 added 里返回',
    {
      canvasId: canvasIdSchema,
      add: z
        .array(
          z.object({
            type: z.string().describe('节点类型，如 text / image'),
            id: z.string().optional().describe('可省略；省略则由服务端生成'),
            position: positionSchema.optional().describe('可省略；省略则自动摆在现有节点右侧空位'),
            data: z.record(z.unknown()).optional().describe('节点数据，如 text 节点的 { text: "..." }'),
            size: z.object({ w: z.number(), h: z.number() }).optional(),
            parentId: z.string().optional().describe('父节点 id（分组嵌套）'),
          }),
        )
        .optional(),
      delete: z.array(z.string()).optional().describe('要删除的节点 id 列表'),
      update: z
        .array(
          z.object({
            id: z.string(),
            position: positionSchema.optional(),
            data: z.record(z.unknown()).optional().describe('浅合并进节点 data'),
            dataUnset: z
              .array(z.string())
              .optional()
              .describe('要删除的 data key；浅合并只能覆盖不能删除，清字段必须用它'),
          }),
        )
        .optional(),
    },
    async ({ add, delete: del, update, canvasId }) => {
      const picked = await pickDoc(canvasId)
      if ('error' in picked) return toText({ ok: false, error: picked.error, added: [], deleted: [], updated: [], errors: [] })
      const result = await picked.doc.batchNodes({
        ...(add ? { add } : {}),
        ...(del ? { delete: del } : {}),
        ...(update ? { update } : {}),
      })
      return toText(result)
    },
  )

  server.tool(
    'canvas_batch_edges',
    '连线增删改，合并一次执行。只收节点 id：' +
      'add 传 [{source,target}]（source=线从哪个节点出发，target=连到哪个节点，两端都必须已存在）；' +
      'update 传 [{id,source?,target?}]（id=要改哪条线，只改端点）；delete 传连线 id 数组。' +
      '连线 id 由服务端自动生成（added 里返回）；不用传 type、端口或 data。',
    {
      canvasId: canvasIdSchema,
      add: z
        .array(
          z.object({
            source: z.string().describe('源节点 id'),
            target: z.string().describe('目标节点 id'),
          }).passthrough(),
        )
        .optional(),
      delete: z.array(z.string()).optional(),
      update: z
        .array(
          z.object({
            id: z.string(),
            source: z.string().optional(),
            target: z.string().optional(),
          }).passthrough(),
        )
        .optional(),
    },
    async ({ add, delete: del, update, canvasId }) => {
      const picked = await pickDoc(canvasId)
      if ('error' in picked) return toText({ ok: false, error: picked.error, added: [], deleted: [], updated: [], errors: [] })
      // 旧字段在 zod 层会被剥掉，必须先对**原始参数**检查，否则会静默忽略（见 rejectLegacyEdgeFields 注释）。
      // 这里拿不到原始 args 时（老 SDK/直调），只靠上面的 schema 已经把字段拒之门外，行为仍然安全。
      const legacyAdd = rejectLegacyEdgeFields(add ?? [], 'add')
      const legacyUpdate = legacyAdd ? null : rejectLegacyEdgeFields(update ?? [], 'update')
      const legacy = legacyAdd ?? legacyUpdate
      if (legacy) {
        const op = legacyAdd ? 'add' : 'update'
        const message =
          `不支持字段 ${legacy.key}：连线只认节点 id。` +
          'add 只需 source / target，update 只需 id / source / target；' +
          '连线 id 由服务端自动生成，端口固定为右侧出、左侧入。'
        // 明确列出行号、字段名与替代写法；不要只有一句泛泛的「参数错误」，AI 会继续猜。
        return toText({
          ok: false,
          added: [],
          deleted: [],
          updated: [],
          errors: [{ op, index: legacy.index, message }],
        })
      }
      const result = await picked.doc.batchEdges({
        ...(add ? { add } : {}),
        ...(del ? { delete: del } : {}),
        ...(update ? { update } : {}),
      })
      return toText(result)
    },
  )

  /**
   * ==================== 技能（按需安装）====================
   *
   * 两个工具都只在宿主给了技能库时注册。
   * Agent 的用法：generation_actions 里看到 skillRefs → skill_ensure 装好 → 读 SKILL.md。
   * 用户明确说「不需要技能」时可以不装，所以这两个工具是「按需」，不是启动必跑。
   */
  if (skills) {
    server.tool(
      'skill_status',
      '查看技能库里有哪些技能、装没装、失败原因。用户问「这个技能装了吗 / 为什么没生效」时用它',
      {
        key: z.string().optional().describe('只看某个技能（省略 = 全部）'),
      },
      async (args) => {
        try {
          const rows = await (skills.status ? skills.status() : skills.list())
          const filtered = args.key ? rows.filter((r) => r.key === args.key) : rows
          return toText({ ok: true, skills: filtered })
        } catch (err) {
          return toText({ ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      },
    )

    server.tool(
      'skill_ensure',
      '安装一个技能（幂等：已装过直接返回目录）。传 key（清单里的名字）或 ref（github 仓库声明）。' +
        '装好后用 read_file 读返回目录里的 SKILL.md，再按里面的说明做事。用户说不需要技能时可以跳过',
      {
        key: z.string().optional().describe('技能 key（来自 generation_actions 的 skillRefs）'),
        ref: z
          .object({
            github: z
              .object({
                repo: z.string().describe('owner/name'),
                ref: z.string().optional().describe('分支 / tag，缺省 main'),
                subdir: z.string().optional().describe('仓库内的子目录'),
                layout: z
                  .object({
                    mode: z.enum(['whole-repo', 'children', 'subdir']),
                    root: z.string().optional().describe('children / subdir 使用的仓库内目录'),
                  })
                  .optional(),
                index: z
                  .object({
                    enabled: z.boolean().optional(),
                    title: z.string().optional(),
                    description: z.string().optional(),
                  })
                  .optional()
                  .describe('根目录没有 SKILL.md 时生成的索引'),
              })
              .optional(),
            npx: z.string().optional().describe('固定形式：npx -y skills add owner/repo 或 npm 包名'),
          })
          .optional()
          .describe('结构化引用（没有 key 时用）'),
      },
      async (args) => {
        const ref = args.key ? { key: args.key } : args.ref ? { ...args.ref, key: args.key } : undefined
        if (!ref) return toText({ ok: false, error: '需要 key 或 ref' })
        try {
          // 装完必须挂到当前 Agent；只返回共享库绝对路径时，Agent 的文件工具可能读不到。
          const status = await skills.ensure(ref, { link: true })
          return toText({
            ok: status.state !== 'failed',
            ...status,
            ...(status.dir ? { skillFile: path.join(status.dir, 'SKILL.md') } : {}),
          })
        } catch (err) {
          return toText({ ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      },
    )
  }

  // ==================== 生成任务（不开页面也能干活）====================
  //
  // 这三个工具的存在理由：**用户不打开页面时，AI 也得能下单**。
  // 没有它们，"把生成交给后台"这条承诺就只剩"页面开着的时候"成立。
  // 后台跑任务、写节点、记历史整套都在 TaskManager 里，这里只是给它开个 MCP 口。
  // ==================== 通用询问（A2UI）====================
  //
  // `ask` 本身不产生副作用，只把用户确认后的值原样返回。
  // 真正弹卡由 Agent 的审批层负责：它在默认清单里被标成 alwaysAsk，
  // 即使总开关关闭也一定会停下来。
  server.tool(
    'ask',
    '需要用户确认参数、选择选项、填写信息时调用。提供 title 和 fields；' +
      '界面会把 fields 渲染成控件，用户确认后返回 values。不要在聊天里问完就继续执行。',
    {
      title: z.string().describe('卡片标题，例如「确认视频参数」'),
      description: z.string().optional().describe('一句说明，例如预计花费'),
      fields: z
        .array(z.record(z.unknown()))
        .optional()
        .describe('要渲染的字段（ToolParamDef 形状：key / label / type / options / default…）'),
      values: z.record(z.unknown()).optional().describe('字段的初始值'),
      html: z.string().optional().describe('整块 HTML（v1.1 再启用；v1 会回落成 fields）'),
      submitLabel: z.string().optional().describe('确认按钮文案'),
      cancelLabel: z.string().optional().describe('取消按钮文案'),
      layout: z.enum(['form', 'cards']).optional().describe('卡片布局'),
      cancelled: z.boolean().optional().describe('内部使用：用户点取消时写回'),
    },
    async (args) => {
      if (args.cancelled) return toText({ ok: true, cancelled: true })
      return toText({ ok: true, values: args.values ?? {} })
    },
  )

  // ==================== 通用 HTML 观察卡 ====================
  //
  // 只渲染，不阻塞；UI 把入参里的 html 画成一张卡。它不在默认审批清单里，
  // 也不产生副作用，和普通工具一样执行完就结束。
  server.tool(
    'render_ui',
    '把一段 HTML 渲染成对话里的观察卡（图表、摘要、预览都行）。' +
      '普通工具调用：不弹确认、不阻塞 Agent；只渲染，不回写画布。',
    {
      title: z.string().optional().describe('卡片标题'),
      html: z.string().describe('要渲染的 HTML 正文（可含样式和脚本）'),
      data: z.unknown().optional().describe('可选的附加数据（只给 UI 用）'),
    },
    async (args) => toText({ ok: true, title: args.title ?? '', html: args.html }),
  )

  if (registry) {
    server.tool(
      'generation_actions',
      '列出后台可用的生成动作（有哪些模型、要什么参数）。AI 先看这个，再挑一个 actionId 下单',
      {},
      async () => {
        /**
         * 带上平台信息与「关掉的模型」过滤（用户 2026-12-03）。
         *
         * 为什么不能只回 registry.listActions()：底栏拿到的清单是**过滤过**的
         * （停用平台 / 关掉模型都不下发），AI 却能看到全部 —— 它挑一个用户关掉的模型
         * 下单，必然失败，而且报错只说「未找到动作」，看不出是开关问题。
         */
        const providers = new Map<string, ProviderReadonlyView>()
        try {
          const rows = (await providerView?.()) ?? []
          for (const r of rows) providers.set(r.id, r)
        } catch {
          /* 平台视图拿不到不该挡「看模型」：动作清单照样给 */
        }
        const actions = registry.listPublicActions().flatMap((a: ActionDef) => {
          const provider = registry.providerOf(a.id)
          const view = provider ? providers.get(provider.id) : undefined
          if (view && view.enabled === false) return []
          const model = view?.models.find((m) => m.id === a.id)
          if (model && model.enabled === false) return []
          const skillRefs = skillRefsOfAction(a, provider)
          const skillHint = skillHintOf(skillRefs)
          // `fields` 里也可能写 [skill:key]（老 Provider 的轻量写法）；
          // 直接展开 `...a` 会把标记原样带给 AI，用户看到的参数说明里也会留着。
          const fields = a.fields?.map((f) => ({
            ...f,
            ...(f.description ? { description: displayDescription(f.description) } : {}),
          }))
          return [
            {
              ...a,
              ...(fields ? { fields } : {}),
              // 界面显示用的描述去掉 [skill:key] 标记；结构化引用单独给
              ...(a.description ? { description: displayDescription(a.description) } : {}),
              providerId: provider?.id ?? '',
              providerTitle: provider?.title ?? provider?.id ?? '',
              ...(view ? { providerEnabled: view.enabled, providerOrigin: view.origin } : {}),
              ...(skillRefs.length ? { skillRefs, skillHint } : {}),
            },
          ]
        })
        return toText({ ok: true, actions })
      },
    )

    server.tool(
      'generation_providers',
      '列出后台的平台：来源（数据目录 / 插件自带 / 随包自带）、是否启用、需要哪些配置项、' +
        '哪些填好了、有几个账号、平台下有哪些模型和它们的开关状态。只读；密钥一律不返回。' +
        '用户问「这个平台配好了吗 / 我有哪些平台 / 哪个模型能用」时用它',
      {
        providerId: z.string().optional().describe('只看某个平台（省略 = 全部）'),
        includeDisabled: z.boolean().optional().describe('是否连停用的平台一起列（缺省 true）'),
      },
      async (args) => {
        try {
          const rows = (await providerView?.()) ?? []
          const filtered = rows
            .filter((r) => !args.providerId || r.id === args.providerId)
            .filter((r) => args.includeDisabled !== false || r.enabled)
          return toText({ ok: true, providers: filtered })
        } catch (err) {
          return toText({ ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      },
    )

    server.tool(
      'generation_quote',
      '估算这次生成的档位摘要与价格：传 actionId + 当前参数值（键 = generation_actions 里的 fields.key）' +
        ' + 本地的素材数量 / 地址。返回 selectLabel（下拉标题，如「5s · 1080p」）与 sendLabel（如「¥0.65」）。' +
        '只读、不扣费；生成前想告诉用户「将花多少钱」时用它',
      {
        actionId: z.string().describe('动作 id，从 generation_actions 里挑'),
        values: z.record(z.unknown()).optional().describe('当前参数值（键 = 参数 key）'),
        promptText: z.string().optional().describe('用户输入的提示词文字（按字数计价的音频模型要用）'),
        resources: z
          .object({ image: z.number().optional(), video: z.number().optional(), audio: z.number().optional(), text: z.number().optional() })
          .optional()
          .describe('参考素材条数'),
      },
      async (args) => {
        const action = registry.getAction(args.actionId)
        if (!action) return toText({ ok: false, error: '未找到动作 ' + args.actionId })
        const kind = action.nodeTypes?.[0]
        const defaults: { actionId?: string; values: Record<string, unknown> } = generationDefaults
          ? await generationDefaults(args.actionId, kind).catch(() => ({ values: {} }))
          : { values: {} }
        const values = { ...(defaults.values ?? {}), ...(args.values ?? {}) }
        const row = computeActionLabels(args.actionId, action, actionTextInputOf({
          actionId: args.actionId,
          values,
          labels: paramLabelsOf(action, values),
          summary: paramSummaryOf(action, values),
          ...(args.promptText ? { promptText: args.promptText } : {}),
          resources: args.resources ?? {},
        }))
        return toText({
          ok: true,
          actionId: args.actionId,
          title: action.title,
          selectLabel: row.selectLabel ?? null,
          sendLabel: row.sendLabel ?? null,
          note: row.sendLabel ? undefined : '这个模型没有声明价格（provider 没写 sendLabel）',
        })
      },
    )

    if (tasks) server.tool(
      'generation_create',
      '提交一次生成任务。立即返回 jobId；进度与产物由后台写回目标节点（data.runState），' +
        '产物也会自动写进节点的媒体字段（data.url），无需再手动搬运。' +
        '参数：canvasId（用户那张画布）、actionId（从 generation_actions 拿）、nodeId（结果写回哪个节点，**必须已存在**）、' +
        'prompt（提示词）、values（动作声明的参数）。' +
        '**参考图**：把参考图节点用 canvas_batch_edges 连到目标节点（source=参考图节点, target=目标节点），' +
        '后台会自动把入边上的图片/视频当作参考图；也可以用 referenceNodeIds 显式补充。' +
        '审批卡里临时替换 / 删除的参考图通过 referenceResources 与 excludedReferenceNodeIds 传回：' +
        '前者是这次额外用到的图（通常来自临时上传），后者是用户在卡片里删掉的入边节点',
      {
        actionId: z
          .string()
          .optional()
          .describe('动作 id，从 generation_actions 里挑；省略 = 使用该节点类型配置的默认模型'),
        nodeId: z.string().describe('结果写回哪个节点（节点必须已存在）'),
        prompt: z.string().optional().describe('提示词'),
        values: z.record(z.unknown()).optional().describe('动作参数（键 = 参数 key）'),
        canvasId: canvasIdSchema,
        referenceNodeIds: z
          .array(z.string())
          .optional()
          .describe('额外的参考图节点 id（除入边之外再补几个）；一般不用，连好边就够了'),
        referenceResources: z
          .array(
            z.object({
              kind: z.string().describe('image / video / audio / text'),
              name: z.string().optional().describe('给人看的名字'),
              url: z.string().optional().describe('同源 URL'),
              value: z.string().optional().describe('文本素材的内容（没有 url 时用）'),
            }),
          )
          .optional()
          .describe('这次额外用到的参考素材（审批卡里临时上传的图走这条），与入边素材合并'),
        excludedReferenceNodeIds: z
          .array(z.string())
          .optional()
          .describe('这次不要用的入边节点 id（用户在审批卡里点了删除）；只影响本次请求，不改画布'),
      },
      async (args) => {
        const canvasId = args.canvasId ?? DEFAULT_CANVAS_ID
        let storedValues: Record<string, unknown> = {}
        let storedActionId = ''
        let nodeType: string | undefined
        // 参考图来自画布上的**入边**（与底栏「连进来就算素材」同一套语义）：
        // target=本节点 的边，其 source 节点若有图片/视频/音频，就当参考素材交给 provider。
        // 这条不能少 —— provider 的参考图只认 input.resources，MCP 不收集的话参考图根本没传过去。
        const resources: CanvasResourceRef[] = []
        let targetDoc: CanvasDocLike | undefined
        try {
          const picked = await pickDoc(args.canvasId)
          if (!('error' in picked)) {
            targetDoc = picked.doc
            const snap = await picked.doc.read()
            const target = snap.nodes.find((node) => node.id === args.nodeId)
            nodeType = typeof target?.type === 'string' ? target.type : undefined
            const barValues = target?.data?.barValues
            if (barValues && typeof barValues === 'object' && !Array.isArray(barValues)) {
              const rest = { ...(barValues as Record<string, unknown>) }
              delete rest.actionId
              storedValues = rest
              if (typeof (barValues as Record<string, unknown>).actionId === 'string') {
                storedActionId = String((barValues as Record<string, unknown>).actionId)
              }
            }
            resources.push(...collectReferenceResources(snap.nodes, snap.edges, args.nodeId, args.referenceNodeIds ?? [], canvasId ?? ''))
            // 审批卡里删掉的入边节点：只对这次请求生效（画布与连线都不动）
            const excluded = new Set(Array.isArray(args.excludedReferenceNodeIds) ? args.excludedReferenceNodeIds : [])
            if (excluded.size) {
              for (let i = resources.length - 1; i >= 0; i--) {
                const id = resources[i]?.id
                if (id && excluded.has(id)) resources.splice(i, 1)
              }
            }
            // 审批卡里临时上传的参考图：追加（同 URL 去重，避免和入边素材重复）
            const seenUrls = new Set(resources.map((r) => r.url).filter((u): u is string => Boolean(u)))
            for (const extra of args.referenceResources ?? []) {
              const kind = String(extra.kind ?? 'image')
              if (!['image', 'video', 'audio', 'text'].includes(kind)) continue
              const url = typeof extra.url === 'string' && extra.url ? extra.url : undefined
              const value = typeof extra.value === 'string' ? extra.value : undefined
              if (!url && !value) continue
              if (url && seenUrls.has(url)) continue
              if (url) seenUrls.add(url)
              resources.push({
                kind,
                ...(typeof extra.name === 'string' && extra.name ? { name: extra.name } : {}),
                ...(url ? { url } : {}),
                ...(value && !url ? { value } : {}),
              })
            }
          }
        } catch {
          /* 收集参考图失败不该挡下单：缺参考图仍可生成，只是少了参考 */
        }
        const nodeKind =
          nodeType === 'image' || nodeType === 'video' || nodeType === 'audio' || nodeType === 'text'
            ? nodeType
            : undefined
        const defaults: { actionId?: string; values: Record<string, unknown> } = generationDefaults
          ? await generationDefaults(args.actionId, nodeKind).catch(() => ({ values: {} }))
          : { values: {} }
        const actionId = args.actionId || defaults.actionId
        if (!actionId) {
          return toText({
            ok: false,
            error: args.actionId
              ? '未找到动作 ' + args.actionId
              : '没有指定 actionId，也没有为这个节点类型配置默认模型',
          })
        }
        const action = registry.getAction(actionId)
        const kind = nodeKind ?? action?.nodeTypes?.[0]
        const resolved: { actionId?: string; values: Record<string, unknown> } =
          kind === nodeKind
            ? defaults
            : action && generationDefaults
              ? await generationDefaults(actionId, kind).catch(() => ({ values: {} }))
              : { values: {} }
        const mergedValues = {
          ...(resolved.values ?? {}),
          // 节点上的旧参数只属于它当年选的那个模型；AI 换了模型就不能再串过去。
          ...(!storedActionId || storedActionId === actionId ? storedValues : {}),
          ...(args.values ?? {}),
        }
        // 把**提示词与参数写进目标节点**（用户口径：点开节点就能看到这次用的提示词）。
        // 与底栏同一套字段：参数落 `data.barValues`、提示词落 `data.barPrompt` ——
        // 底栏重挂载后会从这两个字段恢复，用户点开节点看到的就是 AI 这次用的内容。
        try {
          const data: Record<string, unknown> = { barValues: { ...mergedValues, actionId } }
          if (args.prompt !== undefined) data.barPrompt = args.prompt
          await targetDoc?.batchNodes({ update: [{ id: args.nodeId, data }] })
        } catch {
          /* 写回提示词失败不该挡下单（任务照样能跑，只是节点上看不到提示词） */
        }
        // 动作不存在时下单必失败，但提示词/参数已经写回节点（点开节点仍能看到 AI 这次想生成什么）。
        if (!action) return toText({ ok: false, error: '未找到动作 ' + actionId })
        const job = await tasks.createJob({
          canvasId,
          nodeId: args.nodeId,
          actionId,
          ...(args.prompt !== undefined ? { prompts: [{ type: 'prompt' as const, value: args.prompt }] } : {}),
          ...(Object.keys(mergedValues).length ? { values: mergedValues } : {}),
          ...(resources.length ? { resources } : {}),
        })
        if ('error' in job) return toText({ ok: false, error: job.error })
        return toText({ ok: true, jobId: job.id, status: job.status, canvasId, nodeId: args.nodeId })
      },
    )

    if (tasks) server.tool(
      'generation_status',
      '查一次生成任务的状态与产物（AI 提交后可以隔一会儿问一次）',
      { jobId: z.string().describe('generation_create 返回的 jobId') },
      async (args) => {
        const job = tasks.getJob(args.jobId)
        return job ? toText({ ok: true, job }) : toText({ ok: false, error: '任务不存在' })
      },
    )
  }

  // ==================== 插件注册的 MCP 工具（ctx.mcp）====================
  //
  // 放在最后、由调用方把「当前注册场里的工具」传进来。为什么让**调用方**取列表而不是本函数
  // 自己去读注册场：本函数只认识 doc/registry/tasks，不该知道"插件系统"的存在
  // （与 agentSessions 的 preTurn 参数同一取向：谁在轮次前做什么，由宿主注入）。
  if (pluginTools && pluginTools.length > 0) {
    // 已注册的名字（内置工具）；插件工具若同名，SDK 会抛
    // `Tool X is already registered` 让整个 /mcp 500 —— 所以这里先查重、跳过并警告。
    // 为什么不用"插件优先覆盖"：内置工具是宿主承诺的能力，被插件悄悄顶掉更危险。
    const taken = new Set(TOOL_LIST.map((x) => x.name))
    for (const t of pluginTools) {
      if (taken.has(t.name)) {
        console.warn(
          '[mcp] 插件工具 "' + t.name + '" 与已注册的工具重名，已跳过（换个名字，或加插件名前缀）',
        )
        continue
      }
      taken.add(t.name)
      // 参数简表 → zod schema（MCP SDK 只认 zod）
      //
      // 每个参数除了类型还可以带一句说明（`{ type, description }`）。
      // 这句说明必须原样交给 `describe()`：它会进 inputSchema.description，
      // Agent 面板悬停工具时按它显示「这个参数干什么」。
      // 只认类型也能跑（老写法不受影响）。
      const shape: Record<string, z.ZodTypeAny> = {}
      for (const [key, spec] of Object.entries(t.input ?? {})) {
        const type = typeof spec === 'string' ? spec : spec?.type
        const description = typeof spec === 'string' ? '' : String(spec?.description ?? '').trim()
        let base: z.ZodTypeAny =
          type === 'number'
            ? z.number()
            : type === 'boolean'
              ? z.boolean()
              : z.string()
        if (description) base = base.describe(description)
        shape[key] = (t.required ?? []).includes(key) ? base : base.optional()
      }
      const cb = async (args: Record<string, unknown>) => {
        try {
          const value = await t.handler(args ?? {})
          return toText(value === undefined ? { ok: true } : value)
        } catch (err) {
          return toText({ ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }
      // shape 与 cb 都是动态构造的，SDK 的重载在类型层认不出来；运行时契约一致
      ;(server.tool as unknown as (n: string, d: string, s: unknown, c: unknown) => unknown)(
        t.name,
        t.description,
        shape,
        cb,
      )
    }
  }

  return server
}
