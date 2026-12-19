/**
 * agentChatProvider —— 把 Agent 的单轮对话接进任务系统（内置 provider）。
 *
 * 用户口径 2026-11-09：底栏点发送 = 提交任务给后台；后台调模型、边生成边写节点，
 * 前端跟随画布 revision 更新 —— 不再是前端直连对话接口。
 *
 * ## 为什么是「submit 立即返回 taskId + poll 拍往返」
 *
 * 第一版把整段生成塞进 submit 里跑完再返回，结果节点一直停在 0%：
 * TaskManager 只在 poll 那一拍写进度帧，长跑型 submit 期间**一帧都不写**（用户实测）。
 * 所以改成标准的异步 provider：submit 起一个后台生成循环、立刻返回 taskId；
 * poll 每拍把「累计文本 + 进度 + 阶段文案」交回 TaskManager，由它统一写节点。
 * 这样卡片有真实进度、输入框也能边生成边长字。
 */
import type { ActionDef, JobInput, Provider, ProviderPollResult } from '../providers/types.js'

/** Agent 能力（server.ts 注入；Agent 关闭时整个 provider 不注册） */
export interface AgentChatDeps {
  config: {
    resolveModel(provider?: string, modelId?: string): Promise<{
      configured: boolean
      modelId?: string
      apiKey?: string
      baseUrl?: string
      clientType?: string
      contextWindow?: number
      provider?: string
    }>
  }
  loadSdk: () => Promise<unknown>
  onError?: (message: string, err?: unknown) => void
  /**
   * 文本流增量回调：每收到一段上游 delta 就报一次（按 40ms 节流）。
   * 宿主据此立即广播 task-stream —— 不再等 500ms/1000ms 的轮询，
   * 否则响应很快的中转站会在下一次轮询前就完成，前端只看得到「最后一次性出现」。
   */
  onStream?: (providerTaskId: string, text: string, stats: { chars?: number; tokens?: number }) => void
}

export const AGENT_CHAT_ACTION_ID = 'agent:chat'

/**
 * AI 按钮（翻译 / 提示词优化）的后台动作 id。
 *
 * 用户口径 2026-12-18：点完 AI 按钮就把任务交给后台 —— 之后不管前端 UI 怎么变
 *（拖拽节点、底栏被卸载、刷新页面），节点内容都照常变，前端只负责显示。
 *
 * 旧实现把流跑在底栏组件里，组件一卸载就 abort（表现为「拖一下节点就变成取消」）。
 * 与 `agent:chat` 共用同一个生成循环，差别只有三处：
 *   · 结果写**下单指定的字段**（输入框绑 barPrompt 就写 barPrompt，绑正文就写 text）；
 *   · 提交那一帧不清原文（改写失败时不能把用户写的东西弄丢）；
 *   · 运行中标 `soft`（内容照常可看、可拖，只在右上角挂一个小胶囊）。
 */
export const AGENT_REWRITE_ACTION_ID = 'agent:rewrite'

/**
 * AI 改写允许写入的节点字段（白名单）。
 *
 * 只有这两个：`barPrompt`（图片 / 视频节点的输入、文本节点的对话提问）与 `text`（普通文本正文）。
 * 不在名单里的字段名一律拒单 —— 一个手滑的名字不该把 `runState` 这类系统字段写坏。
 */
export const AGENT_REWRITE_TARGET_FIELDS = ['barPrompt', 'text'] as const

/** SDK 的最小面（真实现是 @prismshadow/penguin-core；单测注入假的） */
interface SdkLike {
  GenerativeModel: new (cfg: Record<string, unknown>) => {
    streamGenerate(p: { newMessages: unknown[]; signal?: AbortSignal }): AsyncGenerator<
      unknown,
      { status: string; errorMessage?: string },
      void
    >
  }
  userText(t: string): unknown
  imageUrlMessage(u: string): unknown
}

/** 从一帧里拿增量文本（与 plugin-agent chatCompletion.deltaOfMessage 同一契约） */
function deltaOf(msg: unknown): string {
  const p = (msg as { payload?: { type?: string; event_type?: string; text?: unknown } })?.payload
  if (!p || p.type !== 'partial_text' || p.event_type !== 'delta') return ''
  return typeof p.text === 'string' ? p.text : ''
}

/** 收尾帧的完整正文（有就以它为准） */
function finalOf(msg: unknown): string | undefined {
  const p = (msg as { payload?: { type?: string; text?: unknown } })?.payload
  if (!p || p.type !== 'text') return undefined
  return typeof p.text === 'string' ? p.text : undefined
}

/** 提示词段 → 纯文本（tag 段的值是资源 id，文本素材已在 resources 里，这里只拼 prompt 段） */
function promptsText(prompts: JobInput['prompts']): string {
  return (prompts ?? []).map((p) => p.value).join('\n\n')
}

/** 文本素材直接拼进正文；图片素材转成图片消息（SDK 认 data URL / 同源地址） */
function resourcesOf(resources: JobInput['resources']): { texts: string[]; images: string[] } {
  const texts: string[] = []
  const images: string[] = []
  for (const r of resources ?? []) {
    if (r.kind === 'image' && typeof r.url === 'string' && r.url) images.push(r.url)
    else if (typeof r.value === 'string' && r.value) texts.push(r.value)
  }
  return { texts, images }
}

/** 一次生成在后台的状态（轮询读它） */
interface LiveRun {
  status: 'running' | 'done' | 'error'
  text: string
  progress: number
  message?: string
  error?: string
  /**
   * 已产出的量（用户 2026-11-10：加载态要看得到「现在输出了多少」）。
   * chars = 字数；tokens ≈ 中文 1 字 0.6 token、英文 4 字符 1 token 粗估。
   * 只用于显示，不参与业务判断，也不进历史。
   */
  stats?: { chars: number; tokens: number }
}

/**
 * 粗略估一下「已输出多少」（用户 2026-11-10：加载态要看得到产出量）。
 *
 * 上游流只吐文本、不报 token 数，所以按经验值折算：
 *   中日韩字符：1 字 ≈ 1.5 token
 *   其他字符：4 字符 ≈ 1 token
 * 只用于显示，不写历史、不参与计费。
 */
function estimateStats(text: string): { chars: number; tokens: number } {
  const all = [...text]
  let cjk = 0
  for (const ch of all) {
    const code = ch.codePointAt(0) ?? 0
    if ((code >= 0x3400 && code <= 0x9fff) || (code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af)) cjk += 1
  }
  const other = Math.max(0, all.length - cjk)
  return { chars: all.length, tokens: Math.round(cjk * 1.5 + other / 4) }
}

/** 动作声明（模型与渠道由前端下单时放进 values 透传） */
const BASE_ACTION: ActionDef = {
  id: AGENT_CHAT_ACTION_ID,
  title: 'Agent 对话',
  description: '文本节点直接问模型：任务化执行，边生成边写进节点',
  nodeTypes: ['text'],
  needsPrompt: true,
  /** 文本生成大多十几秒：1s 拍一次，进度与流式文本都快 */
  pollIntervalMs: 1_000,
  pollTimeoutMs: 300_000,
  /** 对话的进度口径是「已收 token 数」，不是百分比；首帧先显示 0tokens */
  progressDisplay: { suffix: 'tokens', startValue: 0 },
}

export function createAgentChatProvider(deps: AgentChatDeps): Provider {
  /** provider 自己的任务号 → 后台生成状态 */
  const runs = new Map<string, LiveRun>()
  /**
   * 任务号 → 中断手柄。
   *
   * 取消时**必须真的掐断上游生成流**（用户 2026-11-10：「文本的取消没有效果」）。
   * 只把状态标成 error 的话，SDK 那边的 streamGenerate 还在继续吐字、继续花额度；
   * 这里存一个 AbortController，cancel 时 abort，生成循环里的 signal 立刻生效。
   */
  const aborts = new Map<string, AbortController>()

  /**
   * 这条动作**自己的**执行方式（用户 2026-11-10：执行逻辑跟着 action 走）。
   *
   * 挂在 ACTION 上而不是 provider 上：一个 provider 可能有很多动作，各自能不能取消、
   * 怎么投递、怎么续查都不一样；写在动作上，前端才敢只给「真能取消」的节点画按钮。
   */
  const ACTION: ActionDef = {
    ...BASE_ACTION,
    /** 投递：解析模型 → 起后台生成循环 → 立刻返回任务号 */
    submit: async ({ input }) => submitAction(input ?? { canvasId: '', nodeId: '', actionId: AGENT_CHAT_ACTION_ID }),
    /** 拍一次：累计正文 / 进度 / 展示字段 */
    poll: async (taskId) => pollAction(taskId),
    /**
     * 取消：标记收敛 + **真掐断上游生成流**。
     *
     * 以前这里只标状态不 abort：TaskManager 优先调动作级 cancel，于是对话任务的取消
     * 不会掐断上游（SDK 还在吐字、还在花额度）。两条动作现在走同一份实现。
     */
    cancel: async (taskId) => cancelAction(taskId),
    /** 刷新后接着查：任务还在 runs 里就继续；服务重启过则明确报错，不留永远转圈 */
    resume: async (taskId) => pollAction(taskId),
  }

  /**
   * AI 按钮（翻译 / 提示词优化）的后台动作（用户 2026-12-18）。
   *
   * 与对话同一条生成链路，只改「结果写哪、开头清不清、运行中长什么样」。
   * `internal`：不出现在任何清单里 —— 用户看到的按钮由底栏自己画，
   * 不该因为后台多了条动作就在模型下拉里凭空多出一项。
   */
  const REWRITE_ACTION: ActionDef = {
    ...BASE_ACTION,
    id: AGENT_REWRITE_ACTION_ID,
    title: 'AI 改写',
    description: '底栏 AI 按钮（翻译 / 提示词优化）：任务化执行，边生成边写进输入框所在字段',
    internal: true,
    /** 改写要贴着输入框走：按拍刷新（500ms），接近逐字 */
    pollIntervalMs: 500,
    /**
     * 整体超时 90 秒（与前端老实现的 `AI_TIMEOUT_MS` 同口径）。
     * 超时由 TaskManager 收敛成失败 —— 不让它变成「按钮一直转圈、只能刷新页面」。
     */
    pollTimeoutMs: 90_000,
    textOutput: {
      field: 'barPrompt',
      fromValues: { key: 'aiTargetField', allowed: [...AGENT_REWRITE_TARGET_FIELDS] },
      /** 写正文时顺手删掉旧的富文本快照（否则底栏重挂载会按旧快照恢复，把结果盖回去） */
      unset: ['barPromptDoc'],
      /** 开头不清原文：模型没吐字 / 中途失败时，节点上必须还是用户写的东西 */
      keepOnStart: true,
    },
    /** 运行中内容照常可看、可拖，只在右上角挂一个小胶囊（底栏被隐藏时也看得见后台在跑） */
    softWhileRunning: true,
    submit: async ({ input }) => submitAction(input ?? { canvasId: '', nodeId: '', actionId: AGENT_REWRITE_ACTION_ID }),
    poll: async (taskId) => pollAction(taskId),
    cancel: async (taskId) => cancelAction(taskId),
    resume: async (taskId) => pollAction(taskId),
  }

  return {
    id: 'agent-chat',
    title: 'Agent 对话',
    description: '内置平台：文本节点直接问 Agent 的默认模型',
    actions: [ACTION, REWRITE_ACTION],

    /**
     * 平台级兜底：动作没自带执行函数时用这份（老写法 / 别的宿主仍然能跑）。
     * 现在是 action 上挂了 submit/poll/cancel/resume，实际走的也是这几个同名函数 ——
     * 一份实现两处引用，不会出现「两套逻辑各写一遍」的漂移。
     */
    submit: async (_action, input) => submitAction(input),
    poll: async (taskId) => pollAction(taskId),
    cancel: async (taskId) => cancelAction(taskId),
  }

  /** 起一次生成：立刻返回 taskId，真正跑在后台（poll 读状态） */
  async function submitAction(input: JobInput) {
    const v = (input.values ?? {}) as Record<string, unknown>
    const modelId = typeof v.agentModel === 'string' ? v.agentModel : ''
    const providerId = typeof v.agentProvider === 'string' && v.agentProvider ? v.agentProvider : undefined
    let resolved
    try {
      resolved = await deps.config.resolveModel(providerId, modelId || undefined)
    } catch (err) {
      return { error: '解析模型失败：' + (err instanceof Error ? err.message : String(err)) }
    }
    if (!resolved.configured) {
      return { error: '模型未配好凭据（' + (resolved.provider ?? providerId ?? '?') + ' / ' + (resolved.modelId ?? modelId) + '）。去「设置 → Agent → 模型」里配好再试。' }
    }

    const taskId = nextTaskId()
    // 起手就报 5%：「提交成功、正在连接」，避免第一拍之前一直停在 0%。
    runs.set(taskId, { status: 'running', text: '', progress: 5, message: '正在连接模型…' })
    const ctrl = new AbortController()
    aborts.set(taskId, ctrl)
    // 改写类动作带重试轮数（原来在前端做的退避重试，搬到后台来）
    const retryRaw = v.aiRetries
    const retryRounds = typeof retryRaw === 'number' && retryRaw >= 1 ? Math.floor(retryRaw) : 1
    // 后台跑：不 await（submit 要立刻返回）；异常收进 states，poll 会报成 error
    void runGeneration(taskId, resolved, input, ctrl.signal, { retryRounds }).catch((err) => {
      deps.onError?.('[agent-chat] 生成循环异常', err)
      const cur = runs.get(taskId)
      if (cur && cur.status === 'running') {
        cur.status = 'error'
        cur.error = err instanceof Error ? err.message : String(err)
      }
    }).finally(() => aborts.delete(taskId))
    return { taskId }
  }

  /** 拍一次：累计文本 + 进度 + 阶段文案；done 时带上最终正文 */
  async function pollAction(taskId: string): Promise<ProviderPollResult> {
    const st = runs.get(taskId)
    if (!st) return { status: 'error', error: '任务在后台已不存在（可能服务重启过）' }
    if (st.status === 'done') return { status: 'done', text: st.text }
    if (st.status === 'error') return { status: 'error', error: st.error ?? '对话失败' }
    return {
      status: 'running',
      progress: st.progress,
      ...(st.message ? { message: st.message } : {}),
      /** 流式预览：TaskManager 把它写进 node.data.text（整段覆盖） */
      ...(st.text ? { partialText: st.text } : {}),
      /** 已产出量 → 节点 runState.stats（加载层显示「已输出 N 字 / ≈M tokens」） */
      ...(st.stats ? { stats: st.stats } : {}),
      /**
       * 加载 UI 的大数字 + 单位 + 滚动小尾巴（用户 2026-11-10：这些由**后台**给，
       * 前端只管画）。还没吐字时给 0，界面立刻是 `0tokens` 而不是 `21%`。
       */
      value: st.stats?.tokens ?? 0,
      suffix: 'tokens',
      ...(st.text ? { tail: st.text } : {}),
    }
  }

  /** 取消：标记收敛，生成循环下一拍看见就停（不删记录 —— 取消后还要能读到「已取消」） */
  async function cancelAction(taskId: string): Promise<void> {
    const st = runs.get(taskId)
    if (!st) return
    if (st.status === 'running') {
      st.status = 'error'
      st.error = '已取消'
    }
    // 真掐断上游生成流：只改状态的话 SDK 还在吐字、还在花钱
    aborts.get(taskId)?.abort()
  }

  /**
   * 驱动 SDK 流，把「累计正文 / 进度 / 阶段」写进 runs[taskId]。
   *
   * `opts.retryRounds`（缺省 1 = 不重试）：改写类任务把它设在 3，与前端老实现同口径。
   * **只重还没吐出任何字**的失败 —— 已经吐过字再重跑，节点上会留下半段正文接着再写一遍，
   * 看起来像正文被重复了两次。
   *
   * 重试与否由**这一轮自己的结论**决定（`runOneAttempt` 返回值），不是读 `st.status`：
   * 每一轮结束都会把状态收敛成 done / error，读状态永远判不出「该不该再来一轮」。
   */
  /**
   * 退避等待。
   *
   * 用**函数声明**而不是 const 箭头函数：生成循环在 submit 里被调用，而这里的定义顺序
   * 在它之后 —— const 箭头函数此时还没初始化，会报
   * `Cannot access 'sleepMs' before initialization`（实测踩到：任务直接收敛成失败）。
   */
  function sleepMs(ms: number): Promise<void> {
    return new Promise<void>((r) => setTimeout(r, ms))
  }

  async function runGeneration(
    taskId: string,
    resolved: Awaited<ReturnType<AgentChatDeps['config']['resolveModel']>>,
    input: JobInput,
    signal: AbortSignal,
    opts?: { retryRounds?: number },
  ): Promise<void> {
    const rounds = Math.max(1, Math.floor(opts?.retryRounds ?? 1))
    let lastError = ''
    for (let attempt = 1; ; attempt++) {
      const outcome = await runOneAttempt(taskId, resolved, input, signal)
      const st = runs.get(taskId)
      if (!st) return
      // 被取消 / 成功 / 这轮已判死且不允许重试：收工
      if (outcome !== 'retry' || st.status !== 'running') return
      if (st.text !== '') return // 已经吐过字：重试会覆盖已写出的正文
      lastError = st.error ?? lastError
      if (attempt >= rounds) {
        // 轮次用尽还没成功：收敛成失败（不留一个永远 running 的任务）
        st.status = 'error'
        st.error = lastError || '连续重试 ' + rounds + ' 次都没成功'
        return
      }
      st.message = '上一次没成功，正在重试…'
      await sleepMs(Math.min(REWRITE_RETRY_MAX_MS, REWRITE_RETRY_BASE_MS * 2 ** (attempt - 1)))
      // 退避期间被取消：不要再起一条新流（那会白花额度）
      if (signal.aborted) return
      const cur = runs.get(taskId)
      if (!cur || cur.status !== 'running') return
    }
  }

  /**
   * 跑一轮生成（起一条上游流、收完它）。
   *
   * 返回这一轮的结论：
   * · `done` —— 成功，已写终态；
   * · `stop` —— 被取消 / 已判失败且不该重试，已写终态；
   * · `retry` —— 这轮**一个字都没产出**就失败、且还允许再来一轮（终态**没写**，
   *   由 runGeneration 决定是重试还是收敛成失败）。
   */
  async function runOneAttempt(
    taskId: string,
    resolved: Awaited<ReturnType<AgentChatDeps['config']['resolveModel']>>,
    input: JobInput,
    signal: AbortSignal,
  ): Promise<'done' | 'stop' | 'retry'> {
    const user = promptsText(input.prompts)
    const { texts, images } = resourcesOf(input.resources)
    const fullPrompt = [user, ...texts].filter(Boolean).join('\n\n')

    const sdk = (await deps.loadSdk()) as SdkLike
    const llm = new sdk.GenerativeModel({
      modelId: resolved.modelId ?? ACTION.id,
      ...(resolved.apiKey ? { apiKey: resolved.apiKey } : {}),
      ...(resolved.baseUrl ? { baseUrl: resolved.baseUrl } : {}),
      // 协议一定要带上：别名模型（如 deepseek-auto）SDK 猜不出协议会直接抛
      ...(resolved.clientType ? { clientType: resolved.clientType } : {}),
      ...(resolved.contextWindow ? { contextWindow: resolved.contextWindow } : {}),
      tools: [],
      thinkingLevel: 'none',
      requestTimeoutMs: 300_000,
    })
    const messages: unknown[] = []
    if (fullPrompt !== '') messages.push(sdk.userText(fullPrompt))
    for (const img of images) messages.push(sdk.imageUrlMessage(img))
    if (messages.length === 0) messages.push(sdk.userText(''))

    // 每轮一个新的上游流 + 新的取消手柄：取消时 abort 的是**当前**这一轮（不掐断的话
    // 上游还在吐字、还在花额度 —— 用户 2026-11-10 的口径）
    const ctrl = new AbortController()
    aborts.set(taskId, ctrl)
    const gen = llm.streamGenerate({ newMessages: messages, signal: ctrl.signal })
    let acc = ''
    const startedAt = Date.now()
    let lastStreamAt = 0

    /**
     * 等首包期间也要让界面动起来（用户 2026-11-10：不能从 5% 一步跳到完成）。
     * 模型第一段文字常常要 1~3 秒，这段时间进度按时间慢慢爬，
     * 否则卡片像卡死；一旦开始吐字就改用「按时间 + 已生成」的规则。
     */
    const waitingTimer = setInterval(() => {
      const st = runs.get(taskId)
      if (!st || st.status !== 'running') return
      if (st.text !== '') return // 已经开始吐字，交给下面的逻辑
      const elapsed = Date.now() - startedAt
      st.progress = Math.min(30, 5 + Math.floor(elapsed / 300))
      st.message = '等待模型响应…'
    }, 300)
    let status = 'completed'
    let errorMessage: string | undefined
    /** 这一轮是不是「还没产出任何字就失败」（只有这种才值得重来） */
    let produced = false
    /** 这一轮起流 / 读取时抛出的异常（上游断流、SDK 报错）；没产出过字就值得重试 */
    let thrown: unknown
    try {
    for (;;) {
      /**
       * 收到取消就退出：TaskManager 的信号、provider 自己的手柄、**状态被标成 error** 三者都认。
       *
       * 为什么还要看状态：`cancelAction` 会先标状态再 abort；上游那一帧可能正卡在
       * `gen.next()` 里（async 生成器不会因为 signal 立刻返回），这时 signal 还没来得及被
       * 读到 —— 看状态能让这一拍立刻收工，不再往节点写东西。
       */
      const before = runs.get(taskId)
      if (signal.aborted || ctrl.signal.aborted || !before || before.status === 'error') return 'stop'
      const step = await gen.next()
      const st = runs.get(taskId)
      if (!st || st.status === 'error') return 'stop' // 被取消了：不再写（finally 会清定时器）
      if (step.done) {
        status = step.value?.status ?? 'completed'
        errorMessage = step.value?.errorMessage
        break
      }
      const d = deltaOf(step.value)
      if (d) {
        produced = true
        acc += d
        st.text = acc
        st.message = '生成中…'
        st.stats = estimateStats(acc)
        const now = Date.now()
        if (deps.onStream && now - lastStreamAt >= 40) {
          lastStreamAt = now
          deps.onStream(taskId, acc, st.stats)
        }
        // 文本模型没有真实百分比（上游只吐字，不报进度）。这里用**时间**推：
        //   · 0~3s 慢慢从 5 → 30（先让卡片看起来"动起来"）
        //   · 之后每秒再 +2，封顶 95（剩下的留给终态）
        // 纯按字数算会很难看：中文一句话才二三十字，长回复能卡在 10% 好几分钟（实测）。
        const elapsed = Date.now() - startedAt
        const byTime = elapsed < 3000 ? 5 + Math.floor((elapsed / 3000) * 25) : 30 + Math.floor((elapsed - 3000) / 1000) * 2
        st.progress = Math.min(95, Math.max(st.progress, byTime))
      }
      const fin = finalOf(step.value)
      if (fin !== undefined) {
        if (fin !== '') produced = true
        acc = fin
        st.text = acc
      }
    }
    } catch (err) {
      thrown = err
    } finally {
      // 生成循环无论怎么退出（成功 / 失败 / 被取消）都清掉「等首包」定时器
      clearInterval(waitingTimer)
    }
    const st = runs.get(taskId)
    if (!st || st.status === 'error') return 'stop'
    if (thrown !== undefined) {
      if (!produced && st.text === '') {
        // 先把原因记下（状态保持 running：runGeneration 决定重试还是收敛）
        st.error = thrown instanceof Error ? thrown.message : String(thrown)
        return 'retry'
      }
      st.status = 'error'
      st.error = thrown instanceof Error ? thrown.message : String(thrown)
      return 'stop'
    }
    if (status !== 'completed') {
      // 允许重试的失败：一个字都没产出
      if (!produced && st.text === '') {
        st.error = errorMessage || '对话失败'
        return 'retry'
      }
      st.status = 'error'
      st.error = errorMessage || '对话失败'
      return 'stop'
    }
    st.status = 'done'
    st.text = acc
    st.progress = 100
    st.message = '已完成'
    // 终态也带上总量：用户想知道这次一共收了多少 token（过程信息，不进历史）
    st.stats = estimateStats(acc)
    return 'done'
  }
}

/** provider 内部任务号（单进程够用；只用来做 Map 键） */
let seq = 0
function nextTaskId(): string {
  seq += 1
  return 'agentchat-' + Date.now().toString(36) + '-' + seq.toString(36)
}

/** AI 改写的重试退避：从 400ms 起，指数增长，封顶 4s（与前端老实现同一口径） */
const REWRITE_RETRY_BASE_MS = 400
const REWRITE_RETRY_MAX_MS = 4_000
