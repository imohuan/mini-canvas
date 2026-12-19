/**
 * TaskManager —— 后台的任务调度中心（唯一驱动层）。
 *
 * 流程：下单 → 立刻返回 jobId → 后台自己轮 provider → 每一帧都把状态**写进节点**
 * （`data.runState`）→ 前端经 SSE 跟着变 → 终态归档一笔历史。
 *
 * 两条设计要点：
 *
 * 1. **写节点走增量口**（`batchNodes`，内部有串行锁）。整包写会与网页端的保存互相覆盖
 *    （网页端与后台是两个写方，谁后写谁覆盖 —— 这正是增量口存在的理由）。
 * 2. **进度帧不节流到"不写"**：前端要知道跑到哪了，所以每帧都写；
 *    但写的是**同一个 runState 键**，不会把节点撑大。
 */
import { randomUUID } from 'node:crypto'
import type { CanvasDocument } from '../mcp/canvasDoc.js'
import type { ProviderRegistry } from '../providers/registry.js'
import type { ActionDef, JobInput, Provider } from '../providers/types.js'
import type { ProviderMediaApi } from './mediaApi.js'
import type { HistoryStore } from './history.js'
import type { HistoryEntry, Job } from './types.js'
import {
  runWithProviderCalls,
  type ProviderCallLog,
  type ProviderCallRecord,
} from '../providers/requestLog.js'
import {
  imageSizeFromBytes,
  videoSizeFromBytes,
  mediaKindFromName,
  probeMedia,
  type MediaProbe,
} from './mediaSize.js'
import { parseResourceNameFromUrl, resourceUrlOfRef, toResourceUrl } from '../store/canvasResources.js'
import { fetchArtifactBytes } from './fetchArtifact.js'

/** 默认轮询间隔（ms） */
export const DEFAULT_INTERVAL = 1500
/** 默认整体超时（ms）—— 长视频会被动作自己的 pollTimeoutMs 顶掉 */
export const DEFAULT_TIMEOUT = 300_000

/** 一次任务要用的外部能力（注入，便于单测给假货） */
export interface TaskDeps {
  doc: CanvasDocument
  /**
   * 按画布 id 取该画布的文档（多画布：**进度/终态要写进任务所属的那张画布**）。
   *
   * 不传时回落 `doc`（默认画布）。曾经的写法固定用 `doc`（默认画布的文档），于是
   * **非默认画布**上的任务，进度全写进了 default（那里根本没有那个节点 id）→ 静默失败，
   * 表现就是"进度一直卡在 0%"（用户实测）。
   */
  docForCanvas?: (canvasId: string) => CanvasDocument
  registry: ProviderRegistry
  history: HistoryStore
  /**
   * 把节点里的资源地址解析成 **provider 能拿到的素材**（多画布 + 跨服务器的关键）。
   *
   * 返回 **data URL**（内嵌字节），不是地址：cloud-server 与 web2api 是**两个独立服务**
   * （可能不在同一台机器），给 web2api 一个 cloud-server 的地址它可能根本下载不到。
   * 而 web2api 的 `utils/reference-images.ts` 明确支持 data URL（**它会自己落盘成本地文件**），
   * 所以把字节直接交给它最稳，不依赖任何网络可达性。
   */
  resolveResourceUrl(canvasId: string, ref: string): Promise<string>
  /**
   * 给 provider 注入媒体处理上下文（压缩 / data URL / 本机路径 / 元信息）。
   * 不传时 provider 只能走旧的 data URL 路径。
   */
  mediaFor?: (canvasId: string) => ProviderMediaApi
  /** 测试可注入假时钟 / 睡眠 */
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** 任务成功产出资源时的回调（server 用来把产物登记进资产目录；测试可省） */
  onArtifact?: (canvasId: string, urls: string[]) => void
  /**
   * 文本任务每拍广播一次临时预览（可选）。
   *
   * 只给前端看逐字效果，不写节点、不进历史；完成结果仍由 finish 一次性落盘。
   */
  onTaskStream?: (event: {
    canvasId: string
    nodeId: string
    taskId: string
    actionId: string
    /** 文本写进节点的哪个字段（缺省 text = 正文）：前端据此决定是否在正文里显示预览 */
    textField?: string
    text: string
    stats?: { chars?: number; tokens?: number }
  }) => void
  /**
   * 取产物字节（落进画布资源目录用）。默认真 fetch；测试注入假货，免得去连真地址。
   */
  fetchArtifact?: (url: string) => Promise<Uint8Array>
  /**
   * 查某个节点**当前是否有在跑的任务**（用于挡住重复下单）。
   *
   * 返回 undefined 表示没有。宿主（server）可以用它做跨实例的判定；
   * 省略时 TaskManager 退回查自己内存里的任务表（单实例足够）。
   */
  activeJob?: (canvasId: string, nodeId: string) => { id: string } | undefined
  /**
   * provider 原始 HTTP 调用记录（可选）。
   *
   * 给了之后，provider 里发出的每一次 fetch 都会记进 <数据根>/provider-calls/<jobId>.json：
   * 原始请求体（参考素材只留摘要）、响应体、状态码、耗时。排障时不必再重复花钱打接口
   * （用户 2026-12-02）。省略 = 不记录。
   */
  providerCalls?: ProviderCallLog
  onError?: (message: string, err?: unknown) => void
  /**
   * 下单前最后一道开关检查（用户 2026-12-03）。
   *
   * 平台被停用、或某个模型被用户关掉时，底栏不会显示它们；但 Agent 的 MCP 工具、
   * 手写脚本、旧页面缓存都可能绕过菜单直接下单。这里是**权威拦截**：
   * 返回错误就拒绝建任务，并说清是「平台停了」还是「模型关了」。
   */
  canRun?: (actionId: string) => { ok: true } | { error: string }
}

/** 写 runState 的小工具（把"节点可能已被删"收敛掉：任务还在跑，只是没地方写进度） */
function nodeRunStatePatch(runState: Record<string, unknown>): { data: Record<string, unknown> } {
  return { data: { runState } }
}

/** 字段名白名单的形状：只有简单的标识符才可能进 data（挡住 `__proto__` / 带点的路径写法） */
const SAFE_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

/**
 * 这次文本产物要写进节点的哪个 data 字段。
 *
 * - 动作没声明 `textOutput` → 永远是 `text`（节点正文；所有老动作行为不变）；
 * - 声明了 → 下单方可以用 `values[key]` 指定字段，但**只能在白名单里挑**，
 *   给了别的值直接拒单（返回错误句），免得一个手滑的字段名把 `runState` 这类系统字段写坏。
 */
function resolveTextOutput(
  action: ActionDef,
  input: JobInput,
): { field: string; unset: string[]; keepOnStart: boolean } | { error: string } {
  const out = action.textOutput
  if (!out) return { field: 'text', unset: [], keepOnStart: false }
  let field = out.field ?? 'text'
  if (out.fromValues) {
    const raw = (input.values ?? {})[out.fromValues.key]
    if (raw !== undefined && raw !== null && raw !== '') {
      if (typeof raw !== 'string' || !out.fromValues.allowed.includes(raw)) {
        return {
          error:
            '不能把结果写进字段「' +
            String(raw) +
            '」（只允许：' +
            out.fromValues.allowed.join(' / ') +
            '）',
        }
      }
      field = raw
    }
  }
  if (!SAFE_FIELD_RE.test(field)) return { error: '结果字段名不合法：' + field }
  const unset = (out.unset ?? []).filter((key) => SAFE_FIELD_RE.test(key) && key !== field)
  return { field, unset, keepOnStart: out.keepOnStart === true }
}

/**
 * 动作声明的进度口径 → 首帧 runState 字段。
 *
 * 没有声明就什么都不写（老动作照旧按百分比走）；声明了 `suffix: 'tokens'`
 * 就在第一帧显示「0tokens」，不必等 provider 第一次轮询。
 */
function displayOf(action: ActionDef): Record<string, unknown> {
  const d = action.progressDisplay
  if (!d) return {}
  return {
    ...(d.startValue !== undefined ? { value: d.startValue } : {}),
    ...(d.suffix !== undefined ? { suffix: d.suffix } : {}),
  }
}

/**
 * 这条任务能不能取消 → 写进 runState.canCancel（用户 2026-11-10）。
 *
 * 为什么写进节点：取消按钮归节点壳画，壳不查动作表、也不认识任何业务插件 ——
 * 它只读节点自己的 data。把答案写在数据里，刷新 / 换标签页 / 换浏览器都还是一句话，
 * 不用等动作清单加载完才知道按钮该不该出现。
 *
 * 判定口径与 /api/actions 的 `cancellable` 完全一致：动作自己声明了 cancel，
 * 或者平台提供了 cancel。
 */
function canCancelOf(action: ActionDef, provider: Provider): boolean {
  return typeof action.cancel === 'function' || typeof provider.cancel === 'function'
}

export class TaskManager {
  private readonly jobs = new Map<string, Job>()
  /** 每个 job 一个取消句柄 */
  private readonly cancels = new Map<string, AbortController>()
  /** 已经不在跑的 job（终态）；后台循环据此提前收工，不留悬挂的循环 */
  private readonly settled = new Set<string>()
  /** 在跑的后台循环（dispose 要等它们退干净，否则关停后还有人在写盘） */
  private readonly running = new Set<Promise<void>>()
  /** jobId → provider 调用记录（终态时收尾用；不记录时不放） */
  private readonly callRecords = new Map<string, ProviderCallRecord>()

  constructor(private readonly deps: TaskDeps) {}

  /** 运行期把流式帧交给宿主（宿主在装配事件路由后接线）。 */
  onTaskStream?: (event: {
    canvasId: string
    nodeId: string
    taskId: string
    actionId: string
    textField?: string
    text: string
    stats?: { chars?: number; tokens?: number }
  }) => void

  /**
   * 文本 provider 每吐一段就推给前端（不落盘、不进历史；终态仍由 finish 一次写）。
   * provider 只知道自己发的 taskId，这里按 providerTaskId 找回 job 再广播。
   */
  streamText(providerTaskId: string, text: string, stats?: { chars?: number; tokens?: number }): void {
    for (const job of this.jobs.values()) {
      if (job.providerTaskId !== providerTaskId) continue
      if (job.status !== 'running') return
      this.onTaskStream?.({
        canvasId: job.canvasId,
        nodeId: job.nodeId,
        taskId: job.id,
        actionId: job.actionId,
        textField: job.textField ?? 'text',
        text,
        ...(stats ? { stats } : {}),
      })
      return
    }
  }

  /**
   * 停掉所有在跑的任务（服务关停 / 测试收尾）。
   *
   * **要 await**：abort 只是让循环"下一次检查时退出"，它可能正卡在一次写盘中间；
   * 不等的话，关停之后还会有一次迟到的写入（测试里实测过：清理临时目录时报非空）。
   */
  async dispose(): Promise<void> {
    for (const ctrl of this.cancels.values()) ctrl.abort()
    this.cancels.clear()
    await Promise.allSettled([...this.running])
  }

  /**
   * 建一个任务。**立即返回**（后台开始跑）。
   *
   * 提交是同步等 provider 的 `submit`（拿到 taskId 或立即完成），
   * 之后的推进全在后台循环里 —— 所以前端点完"发送"马上拿得到 jobId。
   */
  async createJob(input: JobInput): Promise<Job | { error: string }> {
    /**
     * 开关检查要在**找动作之前**：平台停用后它的动作已不在 registry 里，
     * 按「未找到动作」报错会让人以为是拼错了 id（用户 2026-12-03 的只读发现口径）。
     */
    const gate = this.deps.canRun?.(input.actionId)
    if (gate && 'error' in gate) return { error: gate.error }
    const action = this.deps.registry.getAction(input.actionId)
    if (!action) return { error: '未找到动作 ' + input.actionId }
    const provider = this.deps.registry.providerOf(input.actionId)
    if (!provider) return { error: '动作 ' + input.actionId + ' 没有归属的 provider' }
    // 文本产物写哪个字段：不合法直接拒单（不让前端把结果写进任意节点字段）
    const textOutput = resolveTextOutput(action, input)
    if ('error' in textOutput) return { error: textOutput.error }


    // ★ 挡重复下单：同一个（画布, 节点）已经有在跑的任务时，直接返回它，不再新建。
    //   用户实测：卡的时候连点「发送」会创建多个相同任务（既浪费额度、又互相打架）。
    //   前端也会在点后禁用按钮，但那是 UI 层的尽力而为；**服务端这一层才是权威**（多标签页/重放也挡得住）。
    const active = this.deps.activeJob
      ? this.deps.activeJob(input.canvasId, input.nodeId)
      : [...this.jobs.values()].find((j) => j.canvasId === input.canvasId && j.nodeId === input.nodeId && j.status === 'running')
    if (active) return { error: '该节点已有任务在进行中（jobId: ' + active.id + '）' }

    const job: Job = {
      id: randomUUID(),
      canvasId: input.canvasId,
      nodeId: input.nodeId,
      actionId: input.actionId,
      providerId: provider.id,
      textField: textOutput.field,
      ...(textOutput.unset.length > 0 ? { textUnset: textOutput.unset } : {}),
      ...(action.softWhileRunning === true ? { softWhileRunning: true } : {}),
      status: 'running',
      progress: 0,
      message: '任务已提交，等待执行…',
      // 一条任务的可取消性在下单时就定了：节点壳每一帧都读它
      canCancel: canCancelOf(action, provider),
      request: {
        ...(input.prompts ? { prompts: input.prompts } : {}),
        ...(input.values ? { values: input.values } : {}),
        ...(input.resources && input.resources.length > 0
          ? {
              resources: input.resources.map((r) => ({
                ...(r.id ? { id: r.id } : {}),
                kind: r.kind,
                ...(r.name ? { name: r.name } : {}),
                ...(r.url ? { url: r.url } : {}),
                ...(typeof r.value === 'string' ? { value: r.value } : {}),
              })),
            }
          : {}),
      },
      createdAt: this.now(),
    }
    this.jobs.set(job.id, job)

    /**
     * 提交帧：立刻写节点，用户马上能看到「排队中」。
     *
     * 文本任务要**先清掉上一次的正文**：用户的输入此刻已经落进 data.text（底栏发送前写的），
     * 不重新开始的话，模型吐第一个字之前节点上还挂着上一次的回答（实测踩到）。
     *
     * 改写类任务（`keepOnStart`）反过来：**原文留着** —— 模型还没吐字、或者中途失败时，
     * 节点上必须还是用户写的东西。
     */
    await this.writeRunState(
      job,
      {
        status: 'running',
        progress: 0,
        message: job.message,
        actionId: action.id,
        taskId: job.id,
        startedAt: job.createdAt,
        // 节点壳只读这一条决定画不画「取消」按钮（不能取消的动作不给假按钮）
        canCancel: canCancelOf(action, provider),
        // 提交帧就照动作声明的口径显示（用户 2026-11-10：点发送立刻看到 0tokens）
        ...displayOf(action),
        // 轻量加载：内容照常可看、可拖，只在右上角挂一个小胶囊
        ...(job.softWhileRunning ? { soft: true } : {}),
      },
      this.kindOf(action) === 'text' && !textOutput.keepOnStart ? { [textOutput.field]: '' } : undefined,
    )

    const ctrl = new AbortController()
    this.cancels.set(job.id, ctrl)
    // 后台跑（不阻塞 createJob 返回）
    // resolveInput 要读资源字节（异步）→ 先把它算出来再交给后台循环
    const resolved = await this.resolveInput(job.canvasId, input, provider)
    /**
     * 原始 HTTP 记录（用户 2026-12-02）：动作 id / 提示词 / 可视化参数 / 素材元信息先存一份，
     * 之后 provider 的每一次 fetch 都由 installFetchRecorder 追加进同一个文件。
     * 素材只记「类型 + 名字 + 画布内地址」，不记解析后的 data URL（那是几十 MB 的内嵌字节）。
     */
    const callRecord: ProviderCallRecord | undefined = this.deps.providerCalls?.newRecord({
      jobId: job.id,
      canvasId: job.canvasId,
      nodeId: job.nodeId,
      actionId: action.id,
      providerId: provider.id,
      ...(action.title ? { title: action.title } : {}),
      input: {
        ...(input.prompts ? { prompts: input.prompts } : {}),
        ...(input.values ? { values: input.values } : {}),
        ...(input.resources && input.resources.length > 0
          ? {
              resources: input.resources.map((r) => ({
                ...(r.id ? { id: r.id } : {}),
                kind: r.kind,
                ...(r.name ? { name: r.name } : {}),
                ...(r.url ? { url: r.url } : {}),
                ...(typeof r.value === 'string' ? { value: r.value } : {}),
              })),
            }
          : {}),
      },
    })
    if (callRecord) this.callRecords.set(job.id, callRecord)
    const loop = this.run(job, provider, action, resolved, ctrl.signal, callRecord)
    this.running.add(loop)
    void loop.finally(() => this.running.delete(loop))
    return job
  }

  /** 查任务（前端轮询 / 续查用） */
  getJob(jobId: string): Job | undefined {
    return this.jobs.get(jobId)
  }

  /** 按节点反查（诊断用） */
  findJobByNode(canvasId: string, nodeId: string): Job | undefined {
    return [...this.jobs.values()].find((j) => j.canvasId === canvasId && j.nodeId === nodeId)
  }

  /** 列出全部任务（诊断用） */
  listJobs(): Job[] {
    return [...this.jobs.values()]
  }

  /**
   * 取消一个任务。
   *
   * 先 abort 本地等待（立刻收敛），再让 provider 去服务端真取消 ——
   * 只 abort 的话服务端那个任务还在跑、还在花钱。
   */
  async cancel(jobId: string): Promise<boolean> {
    const job = this.jobs.get(jobId)
    if (!job) return false
    this.cancels.get(jobId)?.abort()
    if (job.providerTaskId) {
      const provider = this.deps.registry.providerOf(job.actionId)
      const action = this.deps.registry.getAction(job.actionId)
      if (!action) return true
      /**
       * 取消走**动作自己声明的那一个**（用户 2026-11-10）。
       *
       * 以前只认 provider 级的 `cancel`：一个文件里多条动作共用一份，
       * 分不清谁支持取消，于是对不支持的动作也发取消（并且点了没反应）。
       * 动作自己没声明 cancel、provider 也没有，就跳过 —— 调用方据此提示「这条不可取消」。
       */
      const actionCancel = action.cancel
      const providerCancel = provider?.cancel
      if (actionCancel || providerCancel) {
        try {
          if (actionCancel) await actionCancel(job.providerTaskId, { action })
          else if (providerCancel) await providerCancel(job.providerTaskId, action)
        } catch (err) {
          // 服务端取消失败不改变"本地已取消"这个事实（用户已经看到取消了）
          this.deps.onError?.('[tasks] 服务端取消失败', err)
        }
      }
    }
    return true
  }

  // ==================== 内部 ====================

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  private sleep(ms: number): Promise<void> {
    return this.deps.sleep ? this.deps.sleep(ms) : new Promise((r) => setTimeout(r, ms))
  }

  /** 把节点里的资源地址换成 provider 能取的真实字节（data URL） */
  private async resolveInput(canvasId: string, input: JobInput, provider: Provider): Promise<JobInput> {
    const mode = provider.mediaInput ?? 'dataUrl'
    const previewMaxSide = Math.min(4096, Math.max(256, Math.round(provider.previewMaxSide ?? 2048)))
    const resources = await Promise.all(
      (input.resources ?? []).map(async (r) => {
        if (typeof r.url !== 'string' || !r.url) return r
        // 旧行为完全不变：默认仍把字节内嵌成 data URL。
        if (mode === 'dataUrl') {
          return { ...r, url: await this.deps.resolveResourceUrl(canvasId, r.url) }
        }
        const previewUrl = this.previewUrlOf(canvasId, r.url, previewMaxSide)
        const withPreview = previewUrl ? { ...r, previewUrl } : { ...r }
        if (mode === 'url') return withPreview
        return { ...withPreview, dataUrl: await this.deps.resolveResourceUrl(canvasId, r.url) }
      }),
    )
    return { ...input, resources }
  }

  /** 画布资源 → 压缩后的同源预览地址；不是本画布资源就返回 undefined。 */
  private previewUrlOf(canvasId: string, ref: string, maxSide: number): string | undefined {
    const name = parseResourceNameFromUrl(ref, canvasId)
    if (!name) return undefined
    return toResourceUrl(canvasId, name) + '?variant=display&max=' + maxSide + '&q=82&format=webp'
  }

  /**
   * 产物该写进节点的哪个字段。
   *
   * 用户 2026-12-02：**所有类型统一写 `url`**，不再按节点类型查表 ——
   * 新增节点类型（3D / 新多媒体…）不用改这里。
   */
  private mediaFieldFor(_type: string | undefined): string {
    return 'url'
  }

  /**
   * 按产物后缀给出该写进节点的那对「尺寸字段」名。
   * 图片写 `imageWidth/imageHeight`、视频写 `videoWidth/videoHeight`（前端就是读这两对来定卡片比例）。
   */
  private sizeFieldsFor(fileName: string): { w: string; h: string } | null {
    const kind = mediaKindFromName(fileName)
    if (kind === 'image') return { w: 'imageWidth', h: 'imageHeight' }
    if (kind === 'video') return { w: 'videoWidth', h: 'videoHeight' }
    return null
  }

  /** 从字节里量尺寸（按后缀选图片还是视频解析器；认不出返回 null） */
  private measureBytes(bytes: Uint8Array, fileName: string): { width: number; height: number } | null {
    const kind = mediaKindFromName(fileName)
    if (kind === 'image') return imageSizeFromBytes(bytes)
    if (kind === 'video') return videoSizeFromBytes(bytes)
    // 后缀认不出：两种都试一下（产物常见就是图 / 视频）
    return imageSizeFromBytes(bytes) ?? videoSizeFromBytes(bytes)
  }

  /**
   * 产物要落到**这个节点自己**的哪种地址字段。
   *
   * 为什么读节点而不是只看动作声明：同一个动作可以被不同节点类型接住 —— 比如可视化节点
   * （type=ui）也能接生成任务，它的产物地址统一存在 `url`。只按动作的 nodeTypes 猜，
   * 会把地址写进一个该节点根本不读的字段（表现就是「任务成功了，卡片还是空的」）。
   * 读不到节点（已被删除 / 读盘失败）时退回动作声明。
   */
  private async targetNodeType(job: Job, doc: CanvasDocument, action: ActionDef): Promise<string | undefined> {
    try {
      const snap = await doc.read()
      const node = snap.nodes.find((n) => n.id === job.nodeId)
      if (node?.type) return node.type
    } catch {
      /* 读不到就退回动作声明 */
    }
    return action.nodeTypes?.[0]
  }

  /**
   * UI 节点这次产出的内容类型（image / video / audio / text）。
   *
   * 与前端 plugin-node-ui 的 outputTypeForName 同一套口径：按产物扩展名认，
   * 认不出再看实测到的媒体类型（有些平台给 .bin，扩展名不可靠）。
   */
  private outputTypeOf(fileName: string | undefined, media: MediaProbe): 'image' | 'video' | 'audio' | 'text' {
    const ext = (String(fileName ?? '').match(/\.([a-z0-9]+)(?:\?|$)/i)?.[1] ?? '').toLowerCase()
    if (ext === 'mp4' || ext === 'webm' || ext === 'mov') return 'video'
    if (ext === 'mp3' || ext === 'wav' || ext === 'ogg' || ext === 'm4a') return 'audio'
    if (ext === 'txt' || ext === 'md' || ext === 'json' || ext === 'csv') return 'text'
    if (media.width !== undefined && media.height !== undefined) return 'image'
    return 'image'
  }

  /**
   * 把**一份**产物的字节收进本画布资源目录，返回要写进节点的那份数据。
   *
   * 关键：不能只把 provider 的地址（`http://localhost:8033/...`）抄进节点 —— 那是另一个服务的地址，
   * 换机器 / 换端口就取不到，画布上只会显示「图片已失效」。必须先 `saveResource` 把字节落到
   * `<画布>/resources/`（按内容哈希，重复不重复存），再把 `saveResource` 返回的同源地址写进节点。
   * 这个地址形如 `/api/canvases/<画布>/resources/<hash>.<ext>`，文件**确实存在**，图片节点直接就能加载。
   *
   * 单份失败（地址取不到 / 存盘失败）只返回 undefined，让调用方跳过这一份 —— 不能因为第 3 张挂了，
   * 把前两张和整次任务一起判失败。
   */
  private async localizeArtifact(
    job: Job,
    action: ActionDef,
    raw: string,
    doc: CanvasDocument,
  ): Promise<
    | {
        url: string
        resourceId: string
        hashName: string
        media: MediaProbe
        fileName?: string
        size: { width: number; height: number } | null
        sizeFields: { w: string; h: string } | null
      }
    | undefined
  > {
    try {
      const bytes = this.deps.fetchArtifact
        ? await this.deps.fetchArtifact(raw)
        : // 超时/重试口径见 tasks/fetchArtifact：4K 大图十几 MB，30 秒会直接超时
          await fetchArtifactBytes(raw)
      const fileName = raw.split('?')[0]?.split('/').pop() ?? undefined
      const stored = await doc.saveResource(bytes, fileName ? { fileName } : {})
      /**
       * 先定**引用**，再由引用推出地址（用户口径 2026-11-20）。
       *
       * 引用是长期身份；地址只是它的投影，不能反过来当真相。写成"先有地址再拼引用"
       * 就是这次「图片 17 重新生成还是旧图」的根因：地址换了、引用没换，画面按引用显示旧图。
       */
      const resourceId = job.canvasId + '/' + stored.hashName
      const url = resourceUrlOfRef(resourceId) ?? toResourceUrl(job.canvasId, stored.hashName)
      // 一次量全卡片要用的元数据（尺寸 / 时长 / 字节数）：历史里存下来，
      // 卡片就不必等 <video>/<audio> 的 metadata 才敢画真实比例（会先闪一下再跳）。
      // 后缀认不出（如 web2api 给的 .bin / 无扩展名）时按节点类型兜底：
      // 视频节点必然要量视频、音频节点必然要量音频，否则历史里就永远缺时长。
      const kindByAction = this.kindOf(action)
      const probeName =
        fileName && mediaKindFromName(fileName) !== 'unknown'
          ? fileName
          : fileName
            ? fileName.replace(/\.[^./]*$/, '') + (kindByAction === 'video' ? '.mp4' : kindByAction === 'audio' ? '.mp3' : '.png')
            : kindByAction === 'video'
              ? 'out.mp4'
              : kindByAction === 'audio'
                ? 'out.mp3'
                : 'out.png'
      const media = fileName ? probeMedia(bytes, probeName) : { bytes: bytes.length }
      // 量出宽高一起写：前端靠 imageWidth/Height（图片）或 videoWidth/Height（视频）算卡片比例，
      // 缺了就会停在类型默认的 4:3 —— 9:16 的竖图被塞成横的（用户实测）。
      const size = fileName ? this.measureBytes(bytes, fileName) : null
      const sizeFields = fileName ? this.sizeFieldsFor(fileName) : null
      return { url, resourceId, hashName: stored.hashName, media, ...(fileName ? { fileName } : {}), size, sizeFields }
    } catch (err) {
      this.deps.onError?.('[tasks] 产物落盘失败，跳过这一份：' + raw, err)
      return undefined
    }
  }

  /** 一份已本地化的产物 → 写进节点的 data 字段（地址永远是 resourceId 的投影） */
  private fieldsForArtifact(
    artifact: {
      url: string
      resourceId: string
      media: MediaProbe
      fileName?: string
      size: { width: number; height: number } | null
      sizeFields: { w: string; h: string } | null
    },
    targetType: string | undefined,
  ): Record<string, unknown> {
    const fields: Record<string, unknown> = {
      resourceId: artifact.resourceId,
      [this.mediaFieldFor(targetType)]: artifact.url,
      ...(artifact.size && artifact.sizeFields
        ? { [artifact.sizeFields.w]: artifact.size.width, [artifact.sizeFields.h]: artifact.size.height }
        : {}),
    }
    // 可视化节点还要定「这次产物是哪一类」：右侧端口类型与下游能不能连都读它。
    if (targetType === 'ui') fields.outputType = this.outputTypeOf(artifact.fileName, artifact.media)
    return fields
  }

  /**
   * 多产物落地：第 1 张写回任务节点，其余每张**各建一个同类型节点**。
   *
   * 用户口径（2026-11-20）：豆包这类网页自动化生图一次会回多张，现在只显示第一张。
   * 多出来的要「配置相同的输入节点，和底部状态栏的参数」：
   * - 位置：原节点右侧，一行 3 个，排满换行；
   * - 输入：复制原节点的入边（参考图 / 参考文字接上）；
   * - 底栏：复制 `barValues` / `barPrompt` / `barPromptDoc`，点开就是同一个模型同一套参数；
   * - 状态：直接标 done（**不带 taskId**），前端对账不会把它当成原任务再写一遍；
   * - 名称：不复制 label，交给数据层自动起名「图片 N」，避免重名。
   *
   * 为什么不限数量：生图要花钱，正常不会回一大把；真出现了就都落下来，比悄悄丢掉强。
   * 同一张图（内容哈希相同）重复返回只建一个节点。
   */
  private async spawnExtraArtifactNodes(
    job: Job,
    action: ActionDef,
    extras: Array<{
      url: string
      resourceId: string
      hashName: string
      media: MediaProbe
      fileName?: string
      size: { width: number; height: number } | null
      sizeFields: { w: string; h: string } | null
    }>,
    doc: CanvasDocument,
  ): Promise<void> {
    if (extras.length === 0) return
    try {
      const snap = await doc.read()
      const origin = snap.nodes.find((n) => n.id === job.nodeId)
      // 原节点被删了（用户中途删掉）：没有可参照的位置与参数，干脆不建，别凭空冒节点
      if (!origin) return
      const originW = origin.size?.w ?? 320
      const originH = origin.size?.h ?? 240
      const gapX = 48
      const gapY = 48
      const cols = 3
      /**
       * 卡片尺寸（宽和高都要算，不能只算高）。
       *
       * 用户实测 2026-11-20：一张 1296×500 的横图卡片比 320 宽得多，按固定列宽摆会压住下一张。
       * 这里用与前端 imageFit 同一套规则（最短边 ≥120、最长边 ≤420，冲突时最短边优先），
       * 算出来的尺寸直接写进新节点 —— 摆放和显示用的是同一份数字，不会再对不上。
       */
      const cardSizeOf = (
        artifact: { size: { width: number; height: number } | null },
      ): { w: number; h: number } => {
        const w = artifact.size?.width ?? originW
        const h = artifact.size?.height ?? originH
        if (!w || !h) return { w: originW, h: originH }
        const short = Math.min(w, h)
        const long = Math.max(w, h)
        const ratio = Math.max(120 / short, Math.min(1, 420 / long))
        return { w: Math.max(1, Math.round(w * ratio)), h: Math.max(1, Math.round(h * ratio)) }
      }
      /**
       * 避让已占用的位置（用户实测 2026-11-20）：同一个节点再生成一次时，
       * 新一批节点会正好压住上一批 —— 画布上看像"没生成"，其实是叠在一起了。
       *
       * 用矩形相交判断，只比同分组的节点：不同分组里坐标含义不同（父/画布），拿来比会误判。
       * 老节点没存 size 的按类型默认 320×240 估。
       */
      const siblings = snap.nodes.filter((n) => (n.parentId ?? '') === (origin.parentId ?? ''))
      const occupied = (x: number, y: number, w: number, h: number): boolean =>
        siblings.some((n) => {
          const nw = n.size?.w ?? 320
          const nh = n.size?.h ?? 240
          /**
           * 真正的矩形相交（AABB），各留 8px 余量。
           * 之前用「左上角距离 < 尺寸和的一半」近似：宽图卡片（420 宽）会被误判成
           * 与原节点重叠 —— 实际中间还隔着 48px 空隙 —— 整行被错误推到下一行
           *（用户实测 2026-11-20：新节点跑到了原节点右下方）。
           */
          return (
            x < n.position.x + nw + 8 &&
            n.position.x < x + w + 8 &&
            y < n.position.y + nh + 8 &&
            n.position.y < y + h + 8
          )
        })
      /** 底栏「这次准备用什么」的那几个字段：新节点抄一份，点开就是同一套配置 */
      const copied: Record<string, unknown> = {}
      for (const key of ['barValues', 'barPrompt', 'barPromptDoc'] as const) {
        if (origin.data?.[key] !== undefined) copied[key] = origin.data[key]
      }
      const seen = new Set<string>()
      const add = extras
        .filter((a) => {
          if (seen.has(a.hashName)) return false
          seen.add(a.hashName)
          return true
        })
        .map((artifact) => ({
          artifact,
          card: cardSizeOf(artifact),
          position: null as { x: number; y: number } | null,
        }))
      /**
       * 逐行摆放：同一行按**这一行最宽/最高**的卡片推位置，下一行从它下面开始。
       *
       * 之前只按固定列宽和固定高度摆，横图（比原节点宽）会压住右边、竖图会压住下一行
       *（两次都是截图实测到的）。现在每一列的实际宽度累加，行高取这一行最高那张。
       */
      let rowY = Math.round(origin.position.y)
      for (let start = 0; start < add.length; start += cols) {
        const rowItems = add.slice(start, start + cols)
        const rowH = Math.max(originH, ...rowItems.map((it) => it.card.h))
        for (let guard = 0; guard < 200; guard += 1) {
          let x = Math.round(origin.position.x + originW + gapX)
          const clash = rowItems.some((it) => {
            const hit = occupied(x, rowY, it.card.w, it.card.h)
            x += it.card.w + gapX
            return hit
          })
          if (!clash) break
          rowY += rowH + gapY
        }
        let x = Math.round(origin.position.x + originW + gapX)
        for (const it of rowItems) {
          it.position = { x, y: rowY }
          x += it.card.w + gapX
        }
        rowY += rowH + gapY
      }
      const placed = add.map(({ artifact, card, position }) => ({
        type: origin.type,
        position: position ?? { x: origin.position.x, y: origin.position.y },
        /**
         * 尺寸直接写进节点：前端拿到就有正确比例，不用等图片加载完再量一次；
         * 摆放用的是同一份尺寸，节点之间不会互相压住。
         */
        size: card,
        // 原节点在分组里时，新节点也要进同一个分组：否则会掉到分组外面，
        // 而且坐标含义会从「相对父节点」变成「相对画布」，位置整个错位。
        ...(origin.parentId ? { parentId: origin.parentId } : {}),
        data: {
          ...copied,
          ...this.fieldsForArtifact(artifact, origin.type),
          runState: { status: 'done', progress: 100, actionId: action.id, message: '已完成' },
        },
      }))
      if (placed.length === 0) return
      const added = await doc.batchNodes({ add: placed })
      if (!added.ok) {
        this.deps.onError?.('[tasks] 多产物建节点失败：' + added.errors.map((e) => e.message).join('；'))
        return
      }
      /**
       * 复制入边：源节点与端口都照抄，只把 target 换成新节点。
       * 放到建完节点之后单独一批 —— batchNodes 的预校验要求两端节点都已存在。
       */
      const incoming = snap.edges.filter((e) => e.target === job.nodeId)
      if (incoming.length === 0) return
      const newEdges = added.added.flatMap((target) =>
        incoming.map((e) => ({
          source: e.source,
          target,
          type: e.type ?? 'custom',
          ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
          ...(e.targetHandle ? { targetHandle: e.targetHandle } : {}),
        })),
      )
      const linked = await doc.batchEdges({ add: newEdges })
      if (!linked.ok) {
        this.deps.onError?.('[tasks] 多产物复制连线失败：' + linked.errors.map((e) => e.message).join('；'))
      }
    } catch (err) {
      // 拆节点失败不该把任务判失败：第 1 张已经落到原节点上了
      this.deps.onError?.('[tasks] 多产物拆节点失败（不影响主产物）', err)
    }
  }

  /** 写 runState（进度帧）；extra 里的字段与 runState 同帧写入（文本生成写 data.text 用） */
  private async writeRunState(
    job: Job,
    runState: Record<string, unknown>,
    extra?: Record<string, unknown>,
    unset?: string[],
  ): Promise<void> {
    try {
      // 写进**任务所属那张画布**的文档（多画布）：用 deps.doc 会写错画布 → 静默失败 → 进度卡 0
      const doc = this.deps.docForCanvas?.(job.canvasId) ?? this.deps.doc
      /**
       * canCancel 每一帧都补上：runState 是**整块替换**写的，漏一帧就等于把按钮的
       * 显示依据抹掉（卡片会在进度更新后突然失去「取消」按钮）。
       */
      const frame = {
        ...runState,
        ...(job.canCancel === undefined ? {} : { canCancel: job.canCancel }),
        ...(job.softWhileRunning ? { soft: true } : {}),
      }
      const data = extra ? { ...nodeRunStatePatch(frame).data, ...extra } : nodeRunStatePatch(frame).data
      await doc.batchNodes({ update: [{ id: job.nodeId, data, ...(unset && unset.length > 0 ? { dataUnset: unset } : {}) }] })
    } catch (err) {
      this.deps.onError?.('[tasks] 写节点进度失败（节点可能已被删除）', err)
    }
  }

  /** 后台推进：提交 → 轮询 → 终态 → 归档 */
  private async run(
    job: Job,
    provider: Provider,
    action: ActionDef,
    input: JobInput,
    signal: AbortSignal,
    callRecord?: ProviderCallRecord,
  ): Promise<void> {
    const interval = action.pollIntervalMs ?? DEFAULT_INTERVAL
    const timeoutMs = action.pollTimeoutMs ?? DEFAULT_TIMEOUT
    const startedAt = this.now()
    /**
     * 「等外部条件」累计时长（ms）—— 从超时预算里扣掉。
     *
     * 为什么必须扣：web2api 的 paused 是「等用户在浏览器里过验证码」，人处理多久不由程序决定；
     * 拿它顶 pollTimeoutMs 的话，人还在操作就被判超时失败（真出过的 bug：
     * 用户过验证码时 cloud-server 那边已经收工）。普通生成中的等待不在此列，仍按超时算。
     */
    let waitingMs = 0
    let lastPollAt = startedAt

    try {
      // 取消信号透传给 provider：长跑型（Agent 对话）靠它响应节点上的「取消」
      // 动作自带的投递函数优先（一个 provider 里多条动作各用各的），没声明才回落到 provider 级
      /**
       * 把这段 provider 调用包进记录上下文：provider 里的 fetch 会走 installFetchRecorder
       * 装的审计版，记到这条任务下面（cancel / poll 也一起记）。
       */
      const callScoped = <T>(fn: () => Promise<T>): Promise<T> =>
        callRecord && this.deps.providerCalls
          ? runWithProviderCalls(this.deps.providerCalls, callRecord, fn)
          : fn()
      const media = this.deps.mediaFor?.(job.canvasId)
      const submitted = await callScoped(() =>
        action.submit
          ? action.submit({ action, input, ...(media ? { media } : {}) }, signal)
          : provider.submit(action, input, signal, media ? { media } : undefined),
      )

      // 提交即完成（同步生成）
      if ('done' in submitted) {
        if (submitted.urls && submitted.urls.length > 0) this.deps.onArtifact?.(job.canvasId, submitted.urls)
        return this.finish(job, action, { ok: true, urls: submitted.urls, text: submitted.text })
      }
      if ('error' in submitted) {
        return this.finish(job, action, { ok: false, error: submitted.error })
      }

      job.providerTaskId = submitted.taskId

      // 轮询到终态
      while (true) {
        // 已经收敛过（被取消 / 已判超时）→ 立刻退出，不留悬挂循环
        if (this.settled.has(job.id)) return
        if (signal.aborted) {
          this.settled.add(job.id)
          await this.writeRunState(job, {
            status: 'error',
            label: '已取消',
            message: '已取消',
            reason: '已取消',
            actionId: action.id,
            taskId: job.id,
          })
          job.status = 'error'
          job.message = '已取消'
          job.finishedAt = this.now()
          return
        }
        if (this.now() - startedAt - waitingMs > timeoutMs) {
          const minutes = Math.max(1, Math.round(timeoutMs / 60000))
          /**
           * 超时必须**真的掐断上游**（用户 2026-12-18：AI 按钮的超时闸从 frontend
           * 搬到后台后，只报错不停流 —— 上游还在吐字、还在计费）。
           * 先通知 provider 停（它自己那条流的手柄），再 abort 本地信号。
           */
          try {
            if (job.providerTaskId) {
              if (action.cancel) await action.cancel(job.providerTaskId, { action })
              else if (provider.cancel) await provider.cancel(job.providerTaskId, action)
            }
          } catch (err) {
            this.deps.onError?.('[tasks] 超时后通知 provider 停止失败', err)
          }
          // 本地这条任务的取消手柄（与「用户点取消」走同一个开关）
          this.cancels.get(job.id)?.abort()
          return this.finish(job, action, { ok: false, error: '任务超时（已等待 ' + minutes + ' 分钟）' })
        }

        const poll = action.poll
          ? await callScoped(() => action.poll!(submitted.taskId, { action }))
          : provider.poll
            ? await callScoped(() => provider.poll!(submitted.taskId, action))
            : { status: 'running' as const }
        // 这一拍如果是「等外部条件」（过验证码 / 换号退避），把它耗掉的时间记进 waitingMs
        if (poll.waiting) waitingMs += Math.max(0, this.now() - lastPollAt)
        lastPollAt = this.now()
        if (poll.taskId) job.providerTaskId = poll.taskId

        if (poll.status === 'running') {
          job.progress = poll.progress ?? job.progress
          job.message = poll.message ?? job.message
          // 加载 UI 的展示字段：provider 说什么就写什么（用户 2026-11-10 ——
          // 进度由后台给，前端只负责画）。undefined 时保留上一拍，不回退成百分比。
          if (poll.value !== undefined) job.value = poll.value
          if (poll.suffix !== undefined) job.suffix = poll.suffix
          if (poll.progressText !== undefined) job.progressText = poll.progressText
          if (poll.tail !== undefined) job.tail = poll.tail
          /**
           * 产出量只增不减：上游重试或两拍乱序时，数字倒退会让用户以为任务被重置。
           * 取本次任务的历史最大值，界面上的 token 数只会往上走。
           */
          const streamStats = poll.stats
            ? {
                chars: Math.max(poll.stats.chars ?? 0, job.streamStats?.chars ?? 0),
                tokens: Math.max(poll.stats.tokens ?? 0, job.streamStats?.tokens ?? 0),
              }
            : undefined
          if (streamStats) job.streamStats = streamStats
          if (streamStats) job.stats = streamStats
          // 文本生成的流式预览：provider 给了 partialText 就写进节点正文 —— 用户边跑边看内容长出来。
          // 整段覆盖式更新（provider 每拍给的是「目前累计到哪」，不是增量）。
          await this.writeRunState(job, {
            status: 'running',
            progress: job.progress,
            message: job.message,
            actionId: action.id,
            taskId: job.id,
            startedAt: job.createdAt,
            ...(job.value !== undefined ? { value: job.value } : {}),
            ...(job.suffix !== undefined ? { suffix: job.suffix } : {}),
            ...(job.progressText !== undefined ? { progressText: job.progressText } : {}),
            ...(job.tail !== undefined ? { tail: job.tail } : {}),
            /** 已产出量：加载层显示「已输出 N 字 / ≈M tokens」（用户 2026-11-10） */
            ...(streamStats ? { stats: streamStats } : {}),
          })
          if (typeof poll.partialText === 'string') {
            this.onTaskStream?.({
              canvasId: job.canvasId,
              nodeId: job.nodeId,
              taskId: job.id,
              actionId: job.actionId,
              textField: job.textField ?? 'text',
              text: poll.partialText,
              ...(streamStats ? { stats: streamStats } : {}),
            })
          }
          await this.sleep(interval)
          continue
        }

        if (poll.status === 'error') {
          /*
           * 上游只说「失败」不给原因时，别把一句「任务失败」丢给用户（2026-11-10：
           * 卡片上只有这四个字，完全看不出问题在哪）。带上动作名与 provider，
           * 至少能定位是哪个平台、哪个模型。
           */
          const reason = typeof poll.error === 'string' && poll.error.trim()
            ? poll.error.trim()
            : '上游返回失败但没给原因（' + (action.title || action.id) + '）'
          return this.finish(job, action, { ok: false, error: reason })
        }
        // 产物是 provider 那边的地址（可能跨机 / 换端口就取不到）：先让宿主把它收进本画布资源目录
        // （onArtifact），再写回节点 —— 顺序不能反，否则节点上写的同源地址取不到字节（显示空白）。
        const urls = poll.urls
        if (urls && urls.length > 0) this.deps.onArtifact?.(job.canvasId, urls)
        return this.finish(job, action, { ok: true, urls, text: poll.text })
      }
    } catch (err) {
      // 任何异常都收敛成失败，不留悬挂的 running
      /*
       * 异常也要有可读原因。空 message 的 Error（比如底层抛了 `new Error()`）
       * 会让卡片显示成「任务失败」—— 这里补上动作名与异常名，方便定位。
       */
      const msg = err instanceof Error ? err.message.trim() : String(err ?? '').trim()
      const fallback = err instanceof Error && err.name && err.name !== 'Error'
        ? err.name + '：' + (action.title || action.id) + ' 执行失败'
        : (action.title || action.id) + ' 执行失败（后台没有给出具体原因）'
      return this.finish(job, action, { ok: false, error: msg || fallback })
    } finally {
      this.cancels.delete(job.id)
    }
  }

  /** 终态：写节点 + 归档历史 */
  private async finish(
    job: Job,
    action: ActionDef,
    result: { ok: boolean; urls?: string[]; text?: string; error?: string },
  ): Promise<void> {
    if (this.settled.has(job.id)) return
    this.settled.add(job.id)
    // 先落盘（节点 + 历史），**最后**才把 job 标成终态 ——
    // 反过来的话，别人一看到 status 变了就来读节点，可能读到的还是上一帧
    // （测试里实测过这个竞态）。
    const finishedAt = this.now()
    // 产物落到节点的**媒体字段** `data.url`（所有类型共用）—— 这一步不能少：
    // 节点只有在「有产物字段」时才把图/音频显示出来；只写 runState.urls 的话画布上是空的。
    // 前端那条路是靠底栏的 applier 写这个字段；MCP 下的单没有底栏，必须由后台补写。
    // 写之前先把字节收进画布资源目录（见 localizeArtifact），写的是**确实存在**的同源地址。
    // 它返回的同源地址要**回填进 result**：历史 / runState 也用它 —— 否则那两处仍存 web2api 的原始地址，
    // 前端拿它当缩略图会因为「文件名不是内容哈希」被资源接口判非法（400），历史卡片就是一片裂图。
    let media: MediaProbe | undefined
    /** 产物落地后的**引用**：任务结果也带上它，前端不必再从地址反推（地址只是投影） */
    let resourceId: string | undefined
    /** 文本产物：节点类型是 text（或动作声明 text）时，正文写进 data.text —— 与前端 applier 同一字段 */
    const isTextProduct = this.kindOf(action) === 'text' || action.nodeTypes?.[0] === 'text'
    const textPayload =
      isTextProduct && result.ok && typeof result.text === 'string' ? { [job.textField ?? 'text']: result.text } : undefined
    if (result.ok) {
      const doc = this.deps.docForCanvas?.(job.canvasId) ?? this.deps.doc
      /**
       * 多产物（用户口径 2026-11-20）：provider 一次回几张就落几张。
       *
       * 顺序落盘而不是并发：都是小文件，但并发会同时抢同一张画布的写锁（saveResource / batchNodes
       * 内部串行），排队反而更慢，也看不出第几张失败。单张失败跳过，不影响其它张。
       */
      const localized: NonNullable<Awaited<ReturnType<typeof this.localizeArtifact>>>[] = []
      const failed: string[] = []
      for (const raw of result.urls ?? []) {
        const one = await this.localizeArtifact(job, action, raw, doc)
        if (one) localized.push(one)
        else failed.push(raw)
      }
      /**
       * 按内容哈希去重：同一张图被重复返回（不同地址、同一份字节）只落一次，
       * 否则会在画布上多出一个一模一样的节点。
       */
      const unique: typeof localized = []
      const seenHashes = new Set<string>()
      for (const one of localized) {
        if (seenHashes.has(one.hashName)) continue
        seenHashes.add(one.hashName)
        unique.push(one)
      }
      const targetType = await this.targetNodeType(job, doc, action)
      const [primary, ...extras] = unique
      if (primary) {
        try {
          await doc.batchNodes({
            update: [{ id: job.nodeId, data: this.fieldsForArtifact(primary, targetType) }],
          })
        } catch (err) {
          this.deps.onError?.('[tasks] 写节点产物字段失败（产物可能取不到，或节点已被删除）', err)
        }
        media = primary.media
        resourceId = primary.resourceId
        /**
         * 其余每一张各建一个节点：配置（入边 / 底栏参数）与原节点相同。
         *
         * 只对图片节点拆：多产物是生图平台的特征（豆包一次回多张）；视频 / 音频 / 文本
         * 一次只有一个产物，多余地址留在历史里，不凭空造出一堆节点。
         */
        if (targetType === 'image') await this.spawnExtraArtifactNodes(job, action, extras, doc)
        /**
         * 只回填**确实落进画布**的地址：历史 / runState 用这些当初图。
         * 取不到字节的那几张不进 urls（留在 web2api 上只会变成 400 裂图），
         * 失败本身已经通过 onError 记了日志。
         */
        result = { ...result, urls: unique.map((a) => a.url) }
      }
    }
    await this.writeRunState(
      job,
      result.ok
        ? {
            status: 'done',
            progress: 100,
            message: '已完成',
            actionId: action.id,
            taskId: job.id,
            ...(resourceId ? { resourceId } : {}),
            urls: result.urls ?? [],
            /** 文本任务带总量：用户想知道这次一共用了多少 token（只是过程信息） */
            ...(isTextProduct && typeof result.text === 'string'
              ? { stats: { chars: [...result.text].length, tokens: Math.round([...result.text].length * 0.9) } }
              : {}),
          }
        : {
            status: 'error',
            label: '执行失败',
            message: result.error ?? '任务失败',
            reason: result.error ?? '任务失败',
            hint: '可以调整参数后再点一次',
            actionId: action.id,
            taskId: job.id,
          },
      textPayload,
      textPayload ? job.textUnset : undefined,
    )

    await this.deps.history.append(job.canvasId, this.toHistoryEntry(job, action, result, finishedAt, media))

    // 产物登记（onArtifact）**已经在上游做过**（见 run 里轮询到终态那一步）——
    // 这里不再重复调：目的是让「字节先落进画布资源目录」发生在写节点媒体字段之前。
    job.status = result.ok ? 'done' : 'error'
    job.progress = result.ok ? 100 : job.progress
    job.result = { ...result, taskId: job.id, ...(resourceId ? { resourceId } : {}) }
    job.finishedAt = finishedAt
    // provider 原始调用记录收尾：终态与错误原因一起落盘（排障时一条记录看到底）
    const callRecord = this.callRecords.get(job.id)
    if (callRecord && this.deps.providerCalls) {
      this.callRecords.delete(job.id)
      await this.deps.providerCalls.finish(
        callRecord,
        result.ok ? 'done' : 'error',
        result.ok ? undefined : (result.error ?? '任务失败'),
      )
    }
  }

  /** 从动作声明推断产物类型（前端按它分组 / 计数） */
  private kindOf(action: ActionDef): HistoryEntry['kind'] {
    const t = action.nodeTypes?.[0]
    return t === 'image' || t === 'video' || t === 'audio' || t === 'text' ? t : 'other'
  }

  private toHistoryEntry(
    job: Job,
    action: ActionDef,
    result: { ok: boolean; urls?: string[]; text?: string; error?: string },
    finishedAt: number,
    media?: MediaProbe,
  ): HistoryEntry {
    const req = job.request
    return {
      id: randomUUID(),
      jobId: job.id,
      canvasId: job.canvasId,
      nodeId: job.nodeId,
      actionId: action.id,
      title: action.title,
      kind: this.kindOf(action),
      status: result.ok ? 'done' : 'error',
      // 还没有人工审核流程：一律 passed（前端的评级下拉因此不是死控件）
      rating: 'passed',
      ...(result.urls && result.urls.length > 0 ? { urls: result.urls } : {}),
      ...(result.text ? { text: result.text } : {}),
      // 生成参数与参考素材：详情弹窗据此还原"当时到底用了什么"
      ...(req?.prompts && req.prompts.length > 0 ? { prompts: req.prompts } : {}),
      ...(req?.values && Object.keys(req.values).length > 0 ? { values: req.values } : {}),
      ...(req?.resources && req.resources.length > 0 ? { resources: req.resources } : {}),
      ...(media && Object.keys(media).length > 0 ? { media } : {}),
      createdAt: job.createdAt,
      finishedAt,
      ...(result.error ? { error: result.error } : {}),
    }
  }
}
