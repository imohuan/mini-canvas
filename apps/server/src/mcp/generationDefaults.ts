export type GenerationKind = 'image' | 'video' | 'audio' | 'text'

export interface GenerationDefaultsView {
  byType: Partial<Record<GenerationKind, { actionId?: string; values: Record<string, unknown> }>>
  byAction: Record<string, { values: Record<string, unknown> }>
}

/**
 * 解析一次生成该用的用户默认值。
 *
 * 类型默认绑定一个具体模型；AI 选了别的模型时只保留该动作自己的默认值，
 * 不能把另一个模型的参数串过去。
 */
export function resolveGenerationDefaults(
  defaults: GenerationDefaultsView,
  actionId?: string,
  kind?: GenerationKind,
): { actionId?: string; values: Record<string, unknown> } {
  const typed = kind ? defaults.byType[kind] : undefined
  return {
    ...(typed?.actionId ? { actionId: typed.actionId } : {}),
    values: {
      ...(typed && (!actionId || typed.actionId === actionId) ? typed.values : {}),
      ...(actionId ? defaults.byAction[actionId]?.values ?? {} : {}),
    },
  }
}
