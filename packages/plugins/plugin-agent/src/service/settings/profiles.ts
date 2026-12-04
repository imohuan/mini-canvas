import type { AgentServiceContext, AgentServiceDeps } from '../context.js'
import type { AgentProfileRow } from '../types.js'

/**
 * 多 Agent 配置：设置页顶部切换「看哪一套」、以及画布默认用哪一套。
 *
 * 口径（用户 2026-12-04）：
 * - 模型表与标题模型是**项目共享**；
 * - 技能 / MCP / 提示词 / 审批规则按 Agent 单独；
 * - 画布可以指定一套，没指定就跟全局默认。
 */
export function createProfileDomain(ctx: AgentServiceContext, deps: AgentServiceDeps) {
  const { state, api } = ctx
  async function loadProfiles(): Promise<void> {
    const canvasId = ctx.canvasId()
    try {
      const r = await api.profiles(canvasId)
      state.profiles = (Array.isArray(r.profiles) ? r.profiles : []) as AgentProfileRow[]
      state.activeProfileId = typeof r.activeId === 'string' ? r.activeId : ''
      state.canvasProfileId = typeof r.canvasBinding === 'string' ? r.canvasBinding : ''
      state.canvasIdForProfiles = canvasId
    } catch {
      // 宿主没装配多配置端口时不显示切换器，不算错误
      state.profiles = []
    }
  }

  /** 新建一套配置（用 SDK 的初始化，目录里会有完整的 agent_state） */
  async function createProfile(agentId: string): Promise<void> {
    const r = await api.createProfile(agentId)
    state.profiles = (Array.isArray(r.profiles) ? r.profiles : []) as AgentProfileRow[]
    await openProfile(agentId)
  }

  /**
   * 切换到某一套配置。
   *
   * 为什么要先结束当前对话：技能、MCP、系统提示词、审批规则都跟着 Agent 走；
   * 换了一个 Agent 还沿用上一条会话，就是「界面显示 A 的配置、模型却按 B 的提示词说话」。
   * 旧会话不删，历史里切回去还能接着聊。
   */
  async function openProfile(agentId: string): Promise<void> {
    const port = state.profiles.find((p) => p.id === agentId)
    if (!port) return
    /**
     * 两次调用各管一件事：
     * 1. open 只在**这台后台进程**里切「正在编辑哪一套」（不写盘、不影响画布）；
     * 2. 画布绑定决定**聊天用哪一套**（用户口径：画布用哪套配置要单独选）。
     * 单写第一项会让「设置里切了、聊天还用旧的」；单写第二项又会让「我只是看看别的配置」
     * 把画布偷偷改掉 —— 所以这里只切编辑面，画布绑定由用户点画布那一栏决定。
     */
    await api.openProfile(agentId)
    state.activeProfileId = agentId
    await deps.newSession()
    await deps.refresh()
  }

  /** 把当前画布绑定到某一套配置（空 = 跟随全局默认） */
  async function bindCanvas(agentId: string): Promise<void> {
    const canvasId = ctx.canvasId()
    await api.bindCanvasProfile(canvasId, agentId || null)
    state.canvasProfileId = agentId
    await loadProfiles()
  }

  return { loadProfiles, createProfile, openProfile, bindCanvas }
}
