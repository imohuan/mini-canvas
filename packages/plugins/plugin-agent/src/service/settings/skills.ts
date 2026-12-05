import type { AgentServiceContext, AgentServiceDeps } from '../context.js'
import type { AgentServiceState } from '../types.js'

/** 技能：候选扫描 / 导入 / 删除 / 上游模型清单 */
export function createSkillDomain(ctx: AgentServiceContext, deps: AgentServiceDeps) {
  const { state, api } = ctx
  const { setError } = ctx

  async function importSkill(dir: string): Promise<void> {
    await api.importSkill(dir)
    await deps.refresh()
  }

  async function loadSkillCandidates(): Promise<void> {
    try {
      const r = await api.skillSources()
      state.skillCandidates = (Array.isArray(r.candidates) ? r.candidates : []) as AgentServiceState['skillCandidates']
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * 问上游要模型清单（GET {baseUrl}/models）。
   *
   * 用户手里是自建网关，模型 ID 有一串，让他手打容易错 —— 拉回来做成下拉。
   * 失败不抛（可能还没配密钥）：把错误原样交给界面显示。
   */
  async function loadUpstreamModels(
    body: { provider?: string; modelId?: string; baseUrl?: string; apiKey?: string } = {},
  ): Promise<{ ok: boolean; models: string[]; error?: string }> {
    try {
      const r = await api.upstreamModels(body)
      const models = (Array.isArray(r.models) ? r.models : []).map(String)
      state.upstreamModels = models
      if (!r.ok && typeof r.error === 'string') setError(r.error)
      return { ok: r.ok === true, models, ...(typeof r.error === 'string' ? { error: r.error } : {}) }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      return { ok: false, models: [], error: message }
    }
  }
  async function removeSkill(name: string): Promise<void> {
    await api.removeSkill(name)
    await deps.refresh()
    await loadSkillCandidates()
  }

  /** 共享技能库清单（技能页「挂给当前 Agent」用） */
  async function loadSharedSkills(): Promise<void> {
    try {
      const r = await api.sharedSkills()
      state.sharedSkills = (Array.isArray(r.skills) ? r.skills : []) as AgentServiceState['sharedSkills']
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /** 把一个共享技能挂到当前 Agent（后端建立目录链接） */
  async function linkSkill(name: string): Promise<void> {
    const r = await api.linkSkill(name)
    state.skills = (Array.isArray(r.skills) ? r.skills : []) as AgentServiceState['skills']
    await loadSharedSkills()
  }

  /** 删除共享库技能（所有 Agent 的目录链接会被后端一并清掉） */
  async function removeSharedSkill(name: string): Promise<void> {
    await api.removeSharedSkill(name)
    await deps.refresh()
    await loadSharedSkills()
  }

  /** 技能清单状态（来源 / 上次检查 / 是否缓存） */
  async function loadSkillRegistry(): Promise<void> {
    try {
      const r = await api.skillRegistry()
      state.skillRegistry = {
        url: String(r.url ?? ''),
        checkedAt: typeof r.checkedAt === 'number' ? r.checkedAt : null,
        fromCache: r.fromCache === true,
        ...(typeof r.error === 'string' ? { error: r.error } : {}),
        count: typeof r.count === 'number' ? r.count : 0,
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /** 手动刷新远程清单 */
  async function refreshSkillRegistry(): Promise<void> {
    try {
      await api.refreshSkillRegistry()
      await loadSkillRegistry()
      await loadSkillStatus()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /** 保存远程清单 URL（空串 = 只用内置技能） */
  async function saveSkillRegistryUrl(url: string): Promise<void> {
    try {
      await api.saveSkillRegistryUrl(url)
      await loadSkillRegistry()
      await loadSkillStatus()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      throw err
    }
  }

  /** 全部技能状态（已装 + 清单里没装的） */
  async function loadSkillStatus(): Promise<void> {
    try {
      const r = await api.skillStatus()
      state.skillStatus = (Array.isArray(r.skills) ? r.skills : []) as AgentServiceState['skillStatus']
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /** 按 key / ref 安装一个技能 */
  async function installSkillRef(body: { key?: string; ref?: unknown; force?: boolean }): Promise<void> {
    await api.installSkillByRef(body)
    await loadSkillStatus()
    await loadSharedSkills()
  }

  /** 启动任务列表 */
  async function loadSkillBootstrap(): Promise<void> {
    try {
      const r = await api.skillBootstrapTasks()
      state.skillBootstrap = (Array.isArray(r.tasks) ? r.tasks : []) as AgentServiceState['skillBootstrap']
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /** 删一条启动任务 */
  async function removeSkillBootstrap(id: string, owner?: string): Promise<void> {
    await api.removeSkillBootstrapTask(id, owner)
    await loadSkillBootstrap()
  }

  /** 重跑一条启动任务（装完会挂到当前 Agent） */
  async function runSkillBootstrap(id: string, owner: string): Promise<void> {
    await api.runSkillBootstrapTask(id, owner)
    await Promise.all([loadSkillBootstrap(), loadSkillStatus(), loadSharedSkills()])
    // 任务成功后会在 Agent 目录建立目录链接；重新拉一次会话配置，
    // 让当前 Agent 的“已安装技能”立即出现，不用切页或刷新浏览器。
    await deps.refresh()
  }

  /** Provider 引用的技能 */
  async function loadSkillRefs(): Promise<void> {
    try {
      const r = await api.skillRefs()
      state.skillRefs = (Array.isArray(r.refs) ? r.refs : []) as AgentServiceState['skillRefs']
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return {
    importSkill,
    loadSkillCandidates,
    loadUpstreamModels,
    removeSkill,
    loadSharedSkills,
    linkSkill,
    removeSharedSkill,
    loadSkillRegistry,
    refreshSkillRegistry,
    saveSkillRegistryUrl,
    loadSkillStatus,
    installSkillRef,
    loadSkillBootstrap,
    runSkillBootstrap,
    removeSkillBootstrap,
    loadSkillRefs,
  }
}



