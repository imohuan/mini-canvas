/**
 * toolActions —— 把 ctx.tools 里的工具映射成底栏动作（纯函数，实现在本插件内）。
 *
 * 别的插件不要 import 本文件：走 `ctx.get('nodeBar').publishTools(ctx, opts)`，
 * 条目会落在调用方自己的 scope 上，卸载自动摘除。
 */
import type { PluginScope, ToolDef, ToolOutcome, ToolResourceKind } from '@plume-canvas/kernel'
import { barToolToAction, type BarAction, type PublishToolActionsOptions } from '@plume-canvas/canvas-data'

export { barToolToAction as toolToAction }
export type { PublishToolActionsOptions }

/** 动作表所在的注册场（键前缀 actions/ 与 appliers/ 区分两类条目） */
export const BAR_FIELD = 'node/bar'

export function publishToolActions(ctx: PluginScope, opts: PublishToolActionsOptions): () => void {
  const kindFor = opts.kindOf ?? ((type: string) => type as ToolResourceKind)
  /**
   * 只记**本发布器自己加进去的条目**（key → 落场句柄）。
   *
   * 不能扫整个注册场里的 `actions/tool:*` 去删：同一个插件里两个 publishTools
   * （或别的插件/宿主放的条目）共用同一个场，扫描会把别人的动作一起摘掉。
   */
  const owned = new Map<string, { id: string; dispose(): void }>()

  const sync = (): void => {
    const kind = kindFor(opts.types[0] ?? '')
    if (!kind) return
    const tools = ctx.get<{
      list(f?: { produces?: ToolResourceKind }): ToolDef[]
      invoke(name: string, input: unknown): Promise<unknown>
    } | undefined>('tools')
    if (!tools) return
    const wanted = new Map(tools.list({ produces: kind }).map((t) => ['actions/tool:' + t.name, t] as const))
    const field = ctx.registryOf<BarAction>(BAR_FIELD)

    for (const [key, tool] of wanted) {
      const action = barToolToAction(tool, opts, (input) =>
        tools.invoke(tool.name, { prompts: input.prompts, values: input.values, resources: input.resources }),
      )
      // 同 source 同 id 的 add 会替换自己那一层（并返回新的撤销句柄）
      owned.set(key, field.add(key, action, { id: action.id }))
    }
    // 只摘本发布器自己加过、这次不再需要的条目
    for (const [key, handle] of [...owned]) {
      if (wanted.has(key)) continue
      try {
        handle.dispose()
      } catch {
        /* 句柄可能已随插件作用域回收：忽略 */
      }
      owned.delete(key)
    }
  }

  sync()
  ctx.on('ctx:plugin-installed', sync)
  ctx.on('ctx:plugin-uninstalled', sync)
  return sync
}
