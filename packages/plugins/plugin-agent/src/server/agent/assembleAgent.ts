/**
 * assembleAgent —— 把一个数据根装配成可用的 Agent 服务组（Runtime / Hub / 队列 / 目标 / 配置）。
 *
 * 为什么单独成文件：`createCloudServer` 里原来这 160 行直接写在装配函数体内，
 * 而 `agent: false` 的开关只跳过了两条路由 —— 对象照样构造、SDK 照样预热、
 * goal hook 照样写盘。把装配收成一个「开关为真才调用」的工厂后：
 * - 关闭时一个 Agent 对象都不存在；
 * - 将来把后台归属移进 plugin-agent 时，搬的是这一个文件，不动宿主。
 */
import { AgentConfigService } from './config.js'
import { AgentSessionStore } from './sessionStore.js'
import { SessionHub } from './sessionHub.js'
import { AgentRuntime } from './runtime.js'
import { QueueScheduler } from './queueScheduler.js'
import { GoalRuntime, goalHooksDir } from './goalRuntime.js'
import { AGENT_ID, AGENT_PROJECT_ID, agentRoot, sessionScratchpadPath } from './agentPaths.js'
import { findTraceAcrossAgents, listAgentIds } from './traceFork.js'
import { ensureGoalInstalled } from './goal.js'
import { PYTHON_UTF8_ENV, utf8SpawnConfiner } from './commandEncoding.js'
import type { AgentHostPorts } from '../ports.js'
import { setVendorPluginsDir } from './vendorPlugins.js'
import { createSkillsHost, type SkillsHost } from '../skills/host.js'
import type { ApprovalPolicy } from './approval.js'
import { baseToolName } from './approval.js'
import { A2UIStore } from './a2uiStore.js'
import { GenerationDefaultsStore } from './generationDefaultsStore.js'
import { BUILTIN_GENERATION_TOOL, type A2UIToolSpec } from '../../model/a2ui.js'

/** 内置生成工具的 A2UI 卡规格；字段在运行时按 /api/actions 动态生成。 */
function buildGenerationUiSpec(): A2UIToolSpec {
  return {
    version: 1,
    toolName: BUILTIN_GENERATION_TOOL,
    kind: 'component',
    title: '生成模型（内置）',
    description: '字段来自生成动作清单，运行时动态渲染。',
    schemaHash: 'builtin-generation',
    runtimeVersion: '1',
  }
}

export interface AgentServices {
  config: AgentConfigService
  /** 技能清单、安装器、启动任务和它自己的 HTTP 路由 */
  skills: SkillsHost
  sessions: AgentSessionStore
  hub: SessionHub
  runtime: AgentRuntime
  queue: QueueScheduler
  goal: GoalRuntime
  /** A2UI 工具规格（按当前 Agent 配置） */
  a2ui: A2UIStore
  /** 生成默认参数（按当前 Agent 配置） */
  generationDefaults: GenerationDefaultsStore
  /** 单轮对话按需加载 SDK 的入口（懒加载，没配模型时启动照常成功） */
  loadSdk: () => Promise<typeof import('@prismshadow/penguin-core')>
  /** 停：回收运行时与事件通道（宿主 stop 调） */
  dispose: () => Promise<void> | void
}

export interface AssembleAgentOptions {
  /**
   * 宿主注入的能力（数据根 / KV / 提示词小节 / 中间件 / 日志）。
   *
   * 为什么整包注入而不是各拆一个参数：这些能力**同源**（都来自这一次装配的宿主），
   * 拆散后调用方容易只传一半，缺的那一项又只会在某条冷门路径上炸。
   */
  ports: AgentHostPorts
}

/** 构造一整套 Agent 服务；调用方负责在开关为真时才调用它。 */
export async function assembleAgentServices(opts: AssembleAgentOptions): Promise<AgentServices> {
  const ports = opts.ports
  const dataDir = ports.dataDir
  const log = ports.log ?? ((m: string, extra?: unknown) => console.log('[agent] ' + m, extra ?? ''))
  /**
   * SDK 0.2.21 起数据根布局是 `<root>/projects/<projectId>/...`，老数据在 `<root>/<projectId>/...`。
   * 必须在这里先迁移：后面任何按新路径的写入（goal hook / 技能 / 配置）都会和旧目录撞车，
   * 而 SDK 的迁移遇到「新旧同时存在」会拒绝执行。
   */
  const layoutSdk = await import('@prismshadow/penguin-core')
  try {
    await layoutSdk.ensureDataRootLayout(agentRoot(dataDir))
  } catch (err) {
    // 迁移失败不能继续：继续按新路径写会和旧目录并存，SDK 的迁移会拒绝执行。
    // 这里补一条可读日志后再抛，让宿主明确看到「Agent 起不来是因为数据迁移」。
    log('数据根布局迁移失败：' + (err instanceof Error ? err.message : String(err)))
    throw err
  }
  // goal hook 的仓库内来源：由宿主（或单文件产物启动器）在装配前告知。
  if (ports.vendorPluginsDir) setVendorPluginsDir(ports.vendorPluginsDir)
  const config = new AgentConfigService(dataDir, { kv: ports.kv, skillSources: ports.skillSources })
  const a2ui = new A2UIStore(ports.kv, () => config.getAgentId())
  const generationDefaults = new GenerationDefaultsStore(ports.kv, () => config.getAgentId())
  /**
   * 技能库归 Agent 插件自己。
   *
   * 宿主只给数据根、KV 和 Provider 只读清单；清单刷新、安装器、启动任务、
   * HTTP 接口都由这里创建。这样改技能功能只需要更新 plugin-agent。
   */
  const skills = createSkillsHost({
    dataDir,
    kv: ports.kv,
    providers: ports.skillProviders ?? (() => []),
    ...(ports.skillRegistryUrl !== undefined ? { registryUrl: ports.skillRegistryUrl } : {}),
    ...(ports.skillsOffline ? { offline: true } : {}),
    linkToAgent: async (key, agentId) => {
      if (!agentId) {
        await config.linkSharedSkill(key)
        return
      }
      const ids = ports.agentProfiles
        ? (await ports.agentProfiles.list()).map((p) => p.id)
        : [config.getAgentId()]
      if (!ids.includes(agentId)) throw new Error('Agent 配置不存在：' + agentId)
      await config.linkSharedSkillForAgent(key, agentId)
    },
    log: (message, extra) => log('[skills] ' + message, extra),
  })
  config.setSkillLibrary(skills.port)
  /**
   * 启动时把「Agent 自带的两条种子技能」注册成启动任务（用户口径 2026-12-04）。
   *
   * 为什么走启动任务而不是直接装：装技能是宿主的活，Agent 只负责「说要什么」；
   * 这样用户在设置页能看到这两条任务、能删、能重试。
   * 只在第一次写（seeded 标记由宿主维护），用户删掉后不会每次回来。
   */
  // 必须等登记落盘：agentReady 一 resolve，宿主就立刻跑技能 bootstrap；
  // 以前这里用 void，首次启动偶尔读到空数组，技能要等下一次重启才装。
  await skills.bootstrapPort
    .seed([
      { id: 'agent/builtin/seedance-2.0', ref: { key: 'seedance-2.0' }, optional: true, order: 100 },
      { id: 'agent/builtin/awesome-seedance', ref: { key: 'awesome-seedance' }, optional: true, order: 110 },
    ])
    .catch((err) => log('内置技能种子登记失败（不影响启动）：' + String(err)))
  // 启动时先落到选中的 Agent（多 Agent 时由宿主给出；缺省 = 内置 canvas-agent）
  if (ports.agentId) config.setAgentId(ports.agentId)
  const sessions = new AgentSessionStore(dataDir)
  /**
   * 多 Agent：同一套服务组里按 agentId 复用 SDK 实例。
   *
   * 为什么按需建而不是启动时全建：Agent 目录可能很多；且 SDK 实例是轻量的，
   * 只在「某条会话真的要用这个配置」时建一次，之后复用（createAgent 内部缓存自己的状态）。
   */
  const agents = new Map<string, Promise<import('@prismshadow/penguin-core').Agent>>()
  const agentFor = async (agentId?: string) => {
    const id = agentId || ports.agentId || AGENT_ID
    const hit = agents.get(id)
    if (hit) return hit
    const p = (async () => {
      const sdk = await loadSdk()
      // 让 Agent 跑的所有命令都用 UTF-8（Windows 默认控制台代码页是 GBK，见 commandEncoding.ts）。
      // controlEnv / confineSpawn 是 getter，子 Agent（run_subagent）会原样继承同一份策略。
      return sdk.createAgent({
        root: agentRoot(dataDir),
        projectId: AGENT_PROJECT_ID,
        agentId: id,
        controlEnv: () => PYTHON_UTF8_ENV,
        confineSpawn: () => utf8SpawnConfiner(),
      })
    })()
    agents.set(id, p)
    // 建失败别把错误永久钉在这个 id 上（用户可能刚修好目录权限）
    void p.catch(() => agents.delete(id))
    return p
  }
  let sdkPromise: Promise<typeof import('@prismshadow/penguin-core')> | undefined
  const loadSdk = (): Promise<typeof import('@prismshadow/penguin-core')> =>
    (sdkPromise ??= import('@prismshadow/penguin-core'))
  /** 同步引用：makeUserMessage 是同步签名，SDK 一旦加载就填进来 */
  let sdkRef: typeof import('@prismshadow/penguin-core') | undefined
  void loadSdk().then((sdk) => { sdkRef = sdk }).catch(() => undefined)

  // 「后台对话」的事件通道（设计 §3.2）：每会话一条常驻流，队列在空闲时自动起轮也靠它广播。
  const hub = new SessionHub({ log: (m, extra) => log('[hub] ' + m, extra) })
  /**
   * 先声明、后赋值：runtime 的 onRunFinished 要引用它，而它的 deps 又要 runtime 的派生面。
   * 用「延迟取值函数」而不是直接在回调里引用 `let`：实际执行时它早已赋值，
   * 但静态检查看不到这个时序，会报“使用在赋值前”。
   */
  let queueRef: QueueScheduler | undefined
  const queueLater = (): QueueScheduler => {
    if (!queueRef) throw new Error('[agent] 队列调度器尚未装配完成')
    return queueRef
  }
  let goalRef: GoalRuntime | undefined
  const goalLater = (): GoalRuntime => {
    if (!goalRef) throw new Error('[agent] 目标运行时尚未装配完成')
    return goalRef
  }
  const initialPolicy = await ports.kv
    .get<ApprovalPolicy>('config', 'agent-policy')
    .catch(() => undefined)
  const runtime = new AgentRuntime({
    root: dataDir,
    initialPolicy,
    resolveA2UI: (toolName) =>
      baseToolName(toolName) === BUILTIN_GENERATION_TOOL
        ? Promise.resolve(buildGenerationUiSpec())
        : a2ui.find(toolName),
    savePolicy: (policy) => {
      void ports.kv
        .set('config', 'agent-policy', policy)
        .catch((err) =>
          console.warn('[agent] 审批策略落盘失败', err instanceof Error ? err.message : String(err)),
        )
    },
    store: sessions,
    hub,
    agent: (agentId?: string) => agentFor(agentId),
    defaultAgentId: () => config.getAgentId(),
    agentIdForCanvas: (canvasId: string) => ports.resolveCanvasAgent?.(canvasId),
    /** 每次建会话现读：插件可热装热卸，运行期地址 / 端口也在变，快照会把旧值冻进提示词。 */
    promptSections: () => ports.promptSections().map((s) => ({ title: s.title, text: s.text })),
    makeUserMessage: (text, images) => {
      const sdk = sdkRef
      if (!sdk) throw new Error('SDK 尚未就绪：请先配置模型后重试')
      const messages: unknown[] = [sdk.userText(text)]
      for (const url of images ?? []) messages.push(sdk.imageUrlMessage(url))
      return messages
    },
    // 宿主注入的用户消息（目标协议文本）：必须走 sender:'harness' ——
    // SDK 的 goal stop hook 靠这个戳划轮次边界，缺了它记账会退化成「整份 trace = 一轮」。
    makeHarnessMessage: (text) => {
      const sdk = sdkRef
      if (!sdk) throw new Error('SDK 尚未就绪：请先配置模型后重试')
      return sdk.userText(text, 'harness')
    },
    filterMcp: (names) => config.subsetMcp(names),
    readSkill: (name) => config.readSkillFile(name),
    withSystemPrompt: (text) => config.withSystemPrompt(text),
    generateTitle: (plainFirstText) => config.generateSessionTitle(plainFirstText),
    onGoalRound: (canvasId, sessionId) => {
      void goalLater()
        .read(canvasId, sessionId)
        .then((g) => { if (g) hub.append(canvasId, sessionId, { type: 'goal_state', goal: g }) })
        .catch(() => undefined)
    },
    goalStateOf: async (canvasId, sessionId) =>
      (await goalLater().isPaused(canvasId, sessionId))
        ? null
        : goalLater().read(canvasId, sessionId),
    finishGoalForBudget: (canvasId, sessionId, tokensUsed) =>
      goalLater().markBudgetLimited(canvasId, sessionId, tokensUsed),
    onRunFinished: (canvasId, sessionId) => {
      void goalLater()
        .enforcePauseIfNeeded(canvasId, sessionId)
        .catch((err) => console.warn('[agent-goal] 守住暂停失败', err instanceof Error ? err.message : String(err)))
        .finally(() => {
          hub.append(canvasId, sessionId, { type: 'round_done' })
          void goalLater()
            .read(canvasId, sessionId)
            .then((g) => { if (g) hub.append(canvasId, sessionId, { type: 'goal_state', goal: g }) })
            .catch(() => undefined)
          queueLater().onRunFinished(canvasId, sessionId)
        })
    },
    log,
  })
  const queue = new QueueScheduler({
    store: sessions,
    runtime,
    hub,
    startRun: (input) => runtime.startRun(input.canvasId, input),
    startGoal: (canvasId, sessionId, objective, budget) => goalLater().beginGoal(canvasId, sessionId, objective, budget),
    // 队列里的消息也要过 pre-turn 中间件：与 HTTP 的 /messages 同一套。
    preTurn: (turn) => ports.runMiddleware(turn),
    log: (message, extra) => log('[queue] ' + message, extra),
  })
  queueRef = queue
  const goal = new GoalRuntime({
    // 这三个回调按**会话自己的 Agent** 取；找不到记录就回落当前配置。
    scratchpadOf: (canvasId, sessionId) =>
      sessionScratchpadPath(agentRoot(dataDir), sessionId, sessions.cachedAgentId(canvasId, sessionId) ?? config.getAgentId()),
    /**
     * goal hook 的脚本目录。
     *
     * 已知限制：GoalRuntime 只收一个 hooksDir（不是按会话回调），所以这里取「当前配置」。
     * 只有「恢复一个在**别套配置**里暂停的目标」这一种情况会看错目录；
     * 找下一轮文本失败时 GoalRuntime 有兜底文本（目标照样继续），不会静默卡死。
     * 启动目标的会话用的是当前选中/绑定的配置，那条路径是对的。
     */
    hooksDir: goalHooksDir(agentRoot(dataDir), AGENT_PROJECT_ID, config.getAgentId()),
    latestTraceOf: async (sessionId) => {
      // 会话可能属于别的 Agent（切过配置 / 绑定过画布）：按目录里现有的 Agent 全扫一遍
      // traceFork 收的是**数据根**（内部自己拼 agent/projects/...），不是 SDK 根。
      const ids = await listAgentIds(dataDir)
      return findTraceAcrossAgents(dataDir, ids.length ? ids : [config.getAgentId()], sessionId)
    },
    startRun: async (canvasId, sessionId, text, harnessText) => {
      const r = await runtime.startRun(canvasId, {
        canvasId,
        sessionId,
        text,
        ...(harnessText ? { harnessText } : {}),
      })
      return { started: r.started }
    },
    isRunning: (canvasId, sessionId) => runtime.isRunning(canvasId, sessionId),
    runUserPromptHook: (canvasId, sessionId, name, prompt, extras) =>
      runtime.runUserPromptHook(canvasId, sessionId, name, prompt, extras),
    emit: (canvasId, sessionId, ev) => hub.append(canvasId, sessionId, ev),
    setPausedFlag: (canvasId, sessionId, paused) => sessions.setGoalPaused(canvasId, sessionId, paused),
    isPausedFlag: async (canvasId, sessionId) => (await sessions.get(canvasId, sessionId))?.goalPaused === true,
    log: (message, extra) => log('[goal] ' + message, extra),
  })
  goalRef = goal

  // 目标（goal）插件的 hook 包：恒幂等、永不抛错，必须在 start 前 await 完成写入。
  // goal hook 只装到启动时选中的那个 Agent（别的配置第一次被选中时由 /profiles 切换补装）
  await ensureGoalInstalled(agentRoot(dataDir), AGENT_PROJECT_ID, config.getAgentId())

  return {
    config,
    a2ui,
    generationDefaults,
    skills,
    sessions,
    hub,
    runtime,
    queue,
    goal,
    loadSdk,
    dispose: async () => {
      runtime.disposeAll()
      hub.disposeAll()
      /**
       * 等「启动那两条」写盘落定（test 模型 / 画布 MCP 走 configLock）。
       *
       * 为什么必须等：测试的 afterEach 是 stop 后立刻整目录 rm —— 而配置写是
       * 「读整份 → 改 → 写回」，Windows 上先把旧文件换名、再写新文件；
       * rm 撞在这一小段中间就是 ENOTEMPTY / ENOENT（真机实测）。
       * 服务真实关闭没有这个时序问题（进程都要退出了），这一步只为测试收尾干净。
       */
      await new Promise((r) => setTimeout(r, 50))
    },
  }
}
