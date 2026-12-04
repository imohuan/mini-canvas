/**
 * Agent 配置档 —— 同一个 Project 下可以有多个 Agent 目录。
 *
 * 为什么要单独一层：SDK 的数据布局本来就是
 *   `<root>/<projectId>/agents/<agentId>/agent_state/...`
 * 技能、MCP、AGENTS.md、system_config 都跟着 agentId 走。宿主过去把
 * agentId 写死成 `canvas-agent`，于是设置页只能改同一套。
 *
 * 这里只做三件事，不碰 SDK 内部：
 * 1. 记住「全局默认用哪个 Agent」；
 * 2. 记住「某张画布用哪个 Agent」（没有绑定就回落全局默认）；
 * 3. 扫目录列出已有 Agent 配置，按需初始化新配置。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { loadAgentState } from '@prismshadow/penguin-core'
import type { AgentKvPort } from '../ports.js'
import { AGENT_ID, AGENT_PROJECT_ID, agentRoot, isSafeCanvasId } from './agentPaths.js'

/** 全局默认 Agent 的 KV key（type=config） */
export const AGENT_ACTIVE_KEY = 'agent-active-profile'
/** 画布 → Agent 绑定（type=config；值 Record<canvasId, agentId>） */
export const AGENT_CANVAS_BINDINGS_KEY = 'agent-canvas-profiles'

/** Agent id 白名单：与 SDK 的 agentId 规则一致（字母数字下划线连字符） */
export function isSafeAgentId(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(id)
}

export interface AgentProfileView {
  id: string
  /** 目录名（与 id 同值；保留字段让界面以后能显示自定义名） */
  name: string
  /** agent_state 是否已初始化 */
  initialized: boolean
  /** 是否内置的默认配置 */
  builtin: boolean
}

interface ProfileState {
  activeId: string
  bindings: Record<string, string>
}

/**
 * 进程内的配置档选择器。
 *
 * 为什么要有内存缓存：GoalRuntime 等同步路径需要「这张画布用哪个 Agent」；
 * 每次都读 KV 会把同步签名变成异步。KV 仍是真身，启动时灌一次，修改时同步改缓存。
 */
export class AgentProfileSelection {
  private state: ProfileState = { activeId: AGENT_ID, bindings: {} }
  private loaded = false

  constructor(
    private readonly dataRoot: string,
    private readonly kv: AgentKvPort,
  ) {}

  /** 读一次 KV（幂等；失败回落默认值，不阻塞启动） */
  async load(): Promise<void> {
    if (this.loaded) return
    try {
      const active = await this.kv.get<{ agentId?: string }>('config', AGENT_ACTIVE_KEY)
      const bound = await this.kv.get<Record<string, string>>('config', AGENT_CANVAS_BINDINGS_KEY)
      const aid = typeof active?.agentId === 'string' && isSafeAgentId(active.agentId) ? active.agentId : AGENT_ID
      const bindings: Record<string, string> = {}
      if (bound && typeof bound === 'object') {
        for (const [canvasId, agentId] of Object.entries(bound)) {
          if (!isSafeCanvasId(canvasId)) continue
          if (typeof agentId !== 'string' || !isSafeAgentId(agentId)) continue
          bindings[canvasId] = agentId
        }
      }
      this.state = { activeId: aid, bindings }
    } catch {
      /* 读不到就用默认，不拦启动 */
    }
    this.loaded = true
  }

  /** 全局默认 Agent id */
  get activeId(): string {
    return this.state.activeId
  }

  /** 某张画布实际用的 Agent id；没绑定 = 全局默认 */
  agentIdForCanvas(canvasId?: string): string {
    if (canvasId && isSafeCanvasId(canvasId)) {
      const bound = this.state.bindings[canvasId]
      if (bound && isSafeAgentId(bound)) return bound
    }
    return this.state.activeId
  }

  /** 列出已有配置（只扫当前 Project 的 agents 目录） */
  async list(): Promise<AgentProfileView[]> {
    const dir = path.join(agentRoot(this.dataRoot), AGENT_PROJECT_ID, 'agents')
    let entries: Array<import('node:fs').Dirent>
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return []
    }
    const out: AgentProfileView[] = []
    for (const e of entries) {
      if (!e.isDirectory() || !isSafeAgentId(e.name)) continue
      const stateFile = path.join(dir, e.name, 'agent_state', 'system_config.yaml')
      const initialized = await fs
        .stat(stateFile)
        .then((s) => s.isFile())
        .catch(() => false)
      out.push({ id: e.name, name: e.name, initialized, builtin: e.name === AGENT_ID })
    }
    return out.sort((a, b) => {
      if (a.builtin !== b.builtin) return a.builtin ? -1 : 1
      return a.id.localeCompare(b.id)
    })
  }

  /** 新建一个配置（目录 + 最小 agent_state）；已存在则直接返回 */
  async create(agentId: string): Promise<AgentProfileView> {
    if (!isSafeAgentId(agentId)) throw new Error('Agent 配置名只能用字母、数字、下划线和连字符')
    await loadAgentState({
      root: agentRoot(this.dataRoot),
      projectId: AGENT_PROJECT_ID,
      agentId,
      init: {},
    })
    const list = await this.list()
    return list.find((p) => p.id === agentId) ?? { id: agentId, name: agentId, initialized: true, builtin: false }
  }

  /** 设全局默认配置 */
  async setActive(agentId: string): Promise<void> {
    if (!isSafeAgentId(agentId)) throw new Error('Agent 配置名不合法')
    await this.load()
    this.state.activeId = agentId
    await this.kv.set('config', AGENT_ACTIVE_KEY, { agentId })
  }

  /** 绑定画布（agentId 为空 = 解除绑定，回落全局默认） */
  async bindCanvas(canvasId: string, agentId: string | null): Promise<void> {
    if (!isSafeCanvasId(canvasId)) throw new Error('画布 id 不合法')
    await this.load()
    if (!agentId) delete this.state.bindings[canvasId]
    else {
      if (!isSafeAgentId(agentId)) throw new Error('Agent 配置名不合法')
      this.state.bindings[canvasId] = agentId
    }
    await this.kv.set('config', AGENT_CANVAS_BINDINGS_KEY, { ...this.state.bindings })
  }

  /** 画布绑定的原始值（空串 = 跟随全局默认；给界面显示） */
  bindingOf(canvasId: string): string {
    return this.state.bindings[canvasId] ?? ''
  }
}

/** 宿主给 Agent 后台的配置档端口（结构比类小，测试可以喂假实现） */
export interface AgentProfilePort {
  /** 列出已有配置 */
  list(): Promise<AgentProfileView[]>
  /** 新建配置（已存在则直接返回） */
  create(agentId: string): Promise<AgentProfileView>
  /** 读当前全局默认 */
  activeId(): Promise<string>
  /** 设全局默认 */
  setActive(agentId: string): Promise<void>
  /** 某张画布实际用哪个配置 */
  resolveForCanvas(canvasId?: string): Promise<string>
  /** 读画布绑定（空串 = 跟随全局默认） */
  bindingOf(canvasId: string): Promise<string>
  /** 改画布绑定（null = 解除） */
  bindCanvas(canvasId: string, agentId: string | null): Promise<void>
}
