/**
 * Agent 后台的**中立端口**（宿主能力注入面）。
 *
 * 为什么需要这一层：Agent 后台是插件自己的代码，但它要用到几项**只属于宿主**的能力 ——
 * 数据目录在哪、画布目录怎么拼、小数据 KV 怎么读写、插件注册场里的提示词小节 / 中间件。
 * 直接 import cloud-server 的内部模块，等于让插件反向依赖宿主（还会被 data: URL 的单文件
 * 加载器拒绝）。所以这些能力一律**由宿主注入**，插件只认这里的接口。
 *
 * 约定：
 * - 端口只描述「要什么」，不描述「谁实现」；
 * - 任何一项都不允许插件自己 new 一份宿主实现；
 * - 端口缺失时宁可报错，也不要悄悄退化（退化出来的行为最难查）。
 */

/** 一项 KV 小数据（与宿主 /api/kv 的 (type,key) 两级同形）。 */
export interface AgentKvPort {
  get<T = unknown>(type: string, key: string): Promise<T | undefined>
  set(type: string, key: string, value: unknown): Promise<void>
}

/** Agent 系统提示词小节的「读形态」（宿主注册场里的条目视图）。 */
export interface AgentPromptSectionView {
  id: string
  title: string
  source: string
  order: number
  text: string
}

/** 一次 Agent 轮次的可变入参（形状对齐 runtime.StartRunInput 的公开面）。 */
export interface AgentTurnEnvelope {
  canvasId: string
  input: {
    canvasId: string
    sessionId?: string
    text: string
    images?: string[]
    prefs?: unknown
  }
  abortSignal?: AbortSignal
}

/** 中间件链的返回：blocked 为真表示不再往下走（不进模型）。 */
export interface AgentTurnOutcome {
  blocked?: true
  response?: unknown
}

/** 宿主提供给 Agent 后台的全部能力。 */
export interface AgentHostPorts {
  /** 数据根（与 cloud-server 的 dataDir 同一个） */
  dataDir: string
  /** 画布目录（宿主负责 id 校验；插件不自己拼路径） */
  canvasDirOf: (canvasId: string) => string
  /** 宿主 KV（与 /api/kv 同一份 settings.json） */
  kv: AgentKvPort
  /** 插件注册场里的提示词小节（每次建会话现读，不能快照） */
  promptSections: () => AgentPromptSectionView[]
  /** 跑一遍插件的 pre-turn 中间件链 */
  runMiddleware: (turn: AgentTurnEnvelope) => Promise<AgentTurnOutcome>
  /** 一键导入技能的候选目录（缺省用宿主默认） */
  skillSources?: string[]
  /** 启动时选中的 Agent 配置 id（缺省 = 内置 canvas-agent） */
  agentId?: string
  /** 列出 / 新建 / 切换 Agent 配置（宿主注入；不注入 = 只有一个配置，界面不显示切换器） */
  agentProfiles?: import('./agent/profiles.js').AgentProfilePort
  /** 某张画布实际绑定哪个 Agent（缺省 = 全局默认） */
  resolveCanvasAgent?: (canvasId: string) => string
  /** 画布的 Agent 绑定变了（宿主据此刷新运行环境目录情报） */
  onCanvasAgentChange?: (canvasId: string) => void
  /** vendor 资产目录（goal hook 的仓库内来源）；不给就回落到 SDK 那份 */
  vendorPluginsDir?: string
  /** 诊断日志 */
  log?: (message: string, extra?: unknown) => void
  /**
   * 共享技能库（用户口径 2026-12-04）。
   *
   * 宿主提供：列技能 / 读 SKILL.md / 按引用安装 / 真实目录。
   * 不提供 = 只有老的「按目录导入」，不会崩。
   */
  skillLibrary?: AgentSkillLibraryPort
  /**
   * 技能启动任务（插件注册 + Agent 内置种子）。
   *
   * 不提供 = 不登记启动任务，技能照旧可手动导入。
   */
  skillBootstrap?: AgentSkillBootstrapPort
}

/** 技能库端口（形状与宿主实现一致；插件只按它取用） */
export interface AgentSkillLibraryPort {
  root: string
  list(): Promise<
    Array<{
      key: string
      title?: string
      description?: string
      state: string
      dir?: string
      source?: string
      error?: string
      installedAt?: number
    }>
  >
  /** 全部状态：已装 + 失败记录 + 清单里还没装的 key */
  status(): Promise<
    Array<{
      key: string
      title?: string
      description?: string
      state: string
      dir?: string
      source?: string
      error?: string
      installedAt?: number
      linkedToAgent?: boolean
    }>
  >
  read(key: string): Promise<string | undefined>
  ensure(
    ref: unknown,
    opts?: { force?: boolean; link?: boolean },
  ): Promise<{ key: string; state: string; dir?: string; error?: string; linkedToAgent?: boolean }>
  dirOf(key: string): string
}

/** 技能启动任务端口 */
export interface AgentSkillBootstrapPort {
  /** 内置种子：只在第一次写（用户删掉后不回来） */
  seed(
    tasks: Array<{ id: string; ref: unknown; optional?: boolean; order?: number }>,
  ): Promise<void>
}
