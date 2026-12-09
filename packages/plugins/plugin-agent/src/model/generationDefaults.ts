/** 图片 / 视频 / 音频 / 文本的默认生成模型与参数。 */

export type GenerationKind = 'image' | 'video' | 'audio' | 'text'

export interface GenerationTypeDefault {
  actionId?: string
  values: Record<string, unknown>
}

export interface GenerationDefaults {
  version: 1
  byType: Partial<Record<GenerationKind, GenerationTypeDefault>>
  byAction: Record<string, { values: Record<string, unknown> }>
}

const KINDS: GenerationKind[] = ['image', 'video', 'audio', 'text']

function plainObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function emptyGenerationDefaults(): GenerationDefaults {
  return { version: 1, byType: {}, byAction: {} }
}

export function normalizeGenerationDefaults(raw: unknown): GenerationDefaults {
  const root = plainObject(raw)
  const byTypeRaw = plainObject(root.byType)
  const byActionRaw = plainObject(root.byAction)
  const byType: Partial<Record<GenerationKind, GenerationTypeDefault>> = {}
  for (const kind of KINDS) {
    const item = plainObject(byTypeRaw[kind])
    if (!Object.keys(item).length) continue
    byType[kind] = {
      ...(typeof item.actionId === 'string' && item.actionId.trim() ? { actionId: item.actionId.trim() } : {}),
      values: { ...plainObject(item.values) },
    }
  }
  const byAction: Record<string, { values: Record<string, unknown> }> = {}
  for (const [actionId, item] of Object.entries(byActionRaw)) {
    if (!actionId) continue
    byAction[actionId] = { values: { ...plainObject(plainObject(item).values) } }
  }
  return { version: 1, byType, byAction }
}

export function valuesForAction(
  defaults: GenerationDefaults,
  kind?: GenerationKind,
  actionId?: string,
): Record<string, unknown> {
  const typed = kind ? defaults.byType[kind] : undefined
  return {
    ...(typed && (!actionId || typed.actionId === actionId) ? typed.values : {}),
    ...(actionId ? defaults.byAction[actionId]?.values ?? {} : {}),
  }
}

/** AI 没明确给模型时，按节点类型取用户存的默认动作。 */
export function defaultActionFor(defaults: GenerationDefaults, kind?: GenerationKind): string | undefined {
  return kind ? defaults.byType[kind]?.actionId : undefined
}

/**
 * 生成参数的合并顺序：
 * 用户默认 < 节点已存 barValues < AI 明确给的值。
 * provider 自己的字段 default 在前端 action 初始化时已经铺底。
 */
export function mergeGenerationValues(
  defaults: GenerationDefaults,
  kind: GenerationKind | undefined,
  actionId: string | undefined,
  nodeValues: Record<string, unknown> | undefined,
  aiValues: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return {
    ...valuesForAction(defaults, kind, actionId),
    ...(nodeValues ?? {}),
    ...(aiValues ?? {}),
  }
}
