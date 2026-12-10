/** A2UI 工具：读取 / 保存 / 删除 / 生成。 */
import type { AgentServiceContext } from '../context.js'
import type { A2UIToolSpec } from '../../model/a2ui.js'
import { emptyGenerationDefaults, type GenerationDefaults } from '../../model/generationDefaults.js'

export function createA2UIDomain(ctx: AgentServiceContext) {
  const { state, api, setError } = ctx

  async function load(): Promise<void> {
    try {
      const r = await api.a2uiTools()
      state.a2uiTools = Array.isArray(r.specs) ? r.specs : []
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function save(spec: A2UIToolSpec): Promise<void> {
    try {
      const r = await api.saveA2UITool(spec)
      state.a2uiTools = Array.isArray(r.specs) ? r.specs : []
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      throw err
    }
  }

  async function remove(toolName: string): Promise<void> {
    try {
      const r = await api.removeA2UITool(toolName)
      state.a2uiTools = Array.isArray(r.specs) ? r.specs : []
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      throw err
    }
  }

  async function generate(body: {
    toolName: string
    schema?: Record<string, unknown>
    mode: 'component' | 'html'
    title?: string
    provider?: string
    modelId?: string
    instruction?: string
    /** 不勾「HTML 整页」时，是否让模型把界面文案翻成中文 */
    localize?: boolean
  }): Promise<A2UIToolSpec> {
    const r = await api.generateA2UITool(body)
    if (!r.spec) throw new Error('后台没有返回 A2UI 规格')
    return r.spec
  }

  async function loadDefaults(): Promise<void> {
    try {
      const r = await api.generationDefaults()
      state.generationDefaults = r.defaults ?? emptyGenerationDefaults()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function saveDefaults(defaults: GenerationDefaults): Promise<void> {
    try {
      const r = await api.saveGenerationDefaults(defaults)
      state.generationDefaults = r.defaults ?? emptyGenerationDefaults()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      throw err
    }
  }

  return { load, save, remove, generate, loadDefaults, saveDefaults }
}
