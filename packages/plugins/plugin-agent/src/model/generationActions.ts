/**
 * 生成动作的读取与卡片选择条目转换。
 *
 * 只走后台已有的 `/api/actions` 和 `/api/actions/labels`，不在前端猜 provider 字段。
 */
import { withAdminToken } from '@plume-canvas/plugin-sdk'
import { BUILTIN_GENERATION_TOOL, type A2UIToolSpec } from './a2ui.js'
import { actionToFields } from './approvalUi.js'
import {
  emptyGenerationDefaults,
  normalizeGenerationDefaults,
  type GenerationDefaults,
  type GenerationKind,
} from './generationDefaults.js'

export interface GenerationActionView {
  id: string
  title: string
  description?: string
  group?: string
  providerIcon?: string
  fields: Array<Record<string, unknown>>
  hasSelectLabel?: boolean
  hasSendLabel?: boolean
  nodeTypes?: string[]
}

export interface ActionChoiceItem {
  id: string
  title: string
  subtitle?: string
  group?: string
  desc?: string
  note?: string
  svg?: string
}

function plainObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function choiceItemsFromActions(actions: GenerationActionView[]): ActionChoiceItem[] {
  return actions.map((action) => {
    const count = action.fields.length
    return {
      id: action.id,
      title: action.title,
      ...(action.group ? { subtitle: action.group } : {}),
      ...(action.group ? { group: action.group } : {}),
      ...(action.description ? { desc: action.description } : {}),
      note: count ? `${count} 个参数` : '无额外参数',
      ...(action.providerIcon ? { svg: action.providerIcon } : {}),
    }
  })
}

export function actionById(actions: GenerationActionView[], id: string): GenerationActionView | undefined {
  return actions.find((action) => action.id === id)
}

export function defaultValuesOfAction(action: GenerationActionView): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const field of action.fields) {
    const key = typeof field.key === 'string' ? field.key : ''
    if (!key) continue
    const value = field.default
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      values[key] = value
    }
  }
  return values
}

/**
 * 某个类型（图片 / 视频 / 音频 / 文本）能选的动作。
 *
 * 动作没声明 `nodeTypes` = 哪一类节点都能用；声明了就只服务那几类。
 * 生成默认面板与内置预览都按这个口径列模型，避免「类型切换」和「模型列表」
 * 各说一套（用户口径 2026-12-10：两处信息重复，看不懂）。
 */
export function actionsForKind(
  actions: GenerationActionView[],
  kind: GenerationKind,
): GenerationActionView[] {
  return actions.filter((action) => !action.nodeTypes?.length || action.nodeTypes.includes(kind))
}

/**
 * 内置生成模型（`generation_create`）的 A2UI 预览规格。
 *
 * 关键：**预览哪个模型由调用方给**（用户口径 2026-12-10）。
 * 以前固定取 `actions[0]`，设置页只能表达「清单里的第一个模型」，
 * 换一个模型就不是这个界面了 —— 标题、描述、参数全都对不上。
 */
export function builtinGenerationSpec(action: GenerationActionView | undefined): A2UIToolSpec {
  const fields = action ? actionToFields(action) : []
  return {
    version: 1,
    kind: 'component',
    toolName: BUILTIN_GENERATION_TOOL,
    title: action?.title ?? '生成模型（内置）',
    description: action?.description ?? '没有读到生成动作清单：后台没起，或还没有配置任何生成模型。',
    fields,
    fallbackJson: !action,
    schemaHash: 'builtin-generation',
  }
}

function parseActions(body: unknown): GenerationActionView[] {
  const root = plainObject(body)
  const rows = Array.isArray(root?.actions) ? root.actions : []
  const out: GenerationActionView[] = []
  for (const raw of rows) {
    const row = plainObject(raw)
    if (!row || typeof row.id !== 'string' || !row.id) continue
    out.push({
      id: row.id,
      title: typeof row.title === 'string' && row.title ? row.title : row.id,
      ...(typeof row.description === 'string' && row.description ? { description: row.description } : {}),
      ...(typeof row.group === 'string' && row.group ? { group: row.group } : {}),
      ...(typeof row.providerIcon === 'string' && row.providerIcon ? { providerIcon: row.providerIcon } : {}),
      fields: Array.isArray(row.fields)
        ? row.fields.filter((field): field is Record<string, unknown> => Boolean(plainObject(field)))
        : [],
      ...(row.hasSelectLabel === true ? { hasSelectLabel: true } : {}),
      ...(row.hasSendLabel === true ? { hasSendLabel: true } : {}),
      ...(Array.isArray(row.nodeTypes)
        ? { nodeTypes: row.nodeTypes.filter((v): v is string => typeof v === 'string') }
        : {}),
    })
  }
  return out
}

export async function loadGenerationActions(
  baseUrl = '',
  fetchImpl: typeof fetch | undefined = typeof fetch === 'undefined' ? undefined : fetch,
): Promise<GenerationActionView[]> {
  if (!fetchImpl) return []
  try {
    const base = baseUrl.replace(/\/+$/, '')
    const res = await fetchImpl(base + '/api/actions', {
      headers: withAdminToken({ accept: 'application/json' }),
    })
    if (!res.ok) return []
    return parseActions(await res.json())
  } catch {
    return []
  }
}

export interface GenerationLabel {
  selectLabel?: string
  sendLabel?: string
}

export async function loadGenerationLabels(
  input: {
    actionId: string
    values: Record<string, unknown>
    promptText?: string
  },
  baseUrl = '',
  fetchImpl: typeof fetch | undefined = typeof fetch === 'undefined' ? undefined : fetch,
): Promise<GenerationLabel> {
  if (!fetchImpl) return {}
  try {
    const base = baseUrl.replace(/\/+$/, '')
    const res = await fetchImpl(base + '/api/actions/labels', {
      method: 'POST',
      headers: withAdminToken({ 'content-type': 'application/json', accept: 'application/json' }),
      body: JSON.stringify({
        items: [
          {
            actionId: input.actionId,
            values: input.values,
            ...(input.promptText ? { promptText: input.promptText } : {}),
          },
        ],
      }),
    })
    if (!res.ok) return {}
    const body = plainObject(await res.json())
    const rows = Array.isArray(body?.items) ? body.items : []
    const row = rows.map(plainObject).find((item) => item?.actionId === input.actionId)
    if (!row) return {}
    return {
      ...(typeof row.selectLabel === 'string' && row.selectLabel ? { selectLabel: row.selectLabel } : {}),
      ...(typeof row.sendLabel === 'string' && row.sendLabel ? { sendLabel: row.sendLabel } : {}),
    }
  } catch {
    return {}
  }
}

export async function loadGenerationDefaults(
  baseUrl = '',
  fetchImpl: typeof fetch | undefined = typeof fetch === 'undefined' ? undefined : fetch,
): Promise<GenerationDefaults> {
  if (!fetchImpl) return emptyGenerationDefaults()
  try {
    const base = baseUrl.replace(/\/+$/, '')
    const res = await fetchImpl(base + '/api/agent/generation-defaults', {
      headers: withAdminToken({ accept: 'application/json' }),
    })
    if (!res.ok) return emptyGenerationDefaults()
    const body = plainObject(await res.json())
    return normalizeGenerationDefaults(body?.defaults)
  } catch {
    return emptyGenerationDefaults()
  }
}

/** 读目标节点的类型，用来在 AI 省略 actionId 时找到该类型的默认模型。 */
export async function loadCanvasNodeKind(
  canvasId: string,
  nodeId: string,
  baseUrl = '',
  fetchImpl: typeof fetch | undefined = typeof fetch === 'undefined' ? undefined : fetch,
): Promise<GenerationKind | undefined> {
  if (!fetchImpl || !canvasId || !nodeId) return undefined
  try {
    const base = baseUrl.replace(/\/+$/, '')
    const res = await fetchImpl(base + '/api/canvases/' + encodeURIComponent(canvasId), {
      headers: withAdminToken({ accept: 'application/json' }),
    })
    if (!res.ok) return undefined
    const body = plainObject(await res.json())
    const nodes = Array.isArray(body?.nodes) ? body.nodes : []
    const node = nodes.find((item) => plainObject(item)?.id === nodeId)
    const type = plainObject(node)?.type
    return type === 'image' || type === 'video' || type === 'audio' || type === 'text' ? type : undefined
  } catch {
    return undefined
  }
}
