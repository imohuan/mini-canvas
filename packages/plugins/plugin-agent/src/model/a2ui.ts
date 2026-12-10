/**
 * A2UI 工具的共享规格：保存前归一化，运行时按工具名查找。
 */
import type { ToolParamDef } from '@plume-canvas/kernel'
import { schemaToFields } from './approvalUi.js'

export interface A2UIToolSpec {
  version: 1
  toolName: string
  kind: 'component' | 'html'
  title?: string
  description?: string
  fields?: ToolParamDef[]
  /** component 模式遇到复杂 schema 时，允许退回 JSON 编辑 */
  fallbackJson?: boolean
  html?: string
  submitLabel?: string
  cancelLabel?: string
  /** 生成 HTML 时用的模型；下次编辑同一工具时恢复。 */
  generator?: { provider: string; modelId: string }
  schemaHash: string
  runtimeVersion?: string
  updatedAt?: number
}

/** 渲染运行时的版本号；改了 iframe 运行时/参数组件的兼容协议就 +1。 */
export const A2UI_RUNTIME_VERSION = '1'

/**
 * 内置动态 A2UI：`generation_create` 不在设置页里保存，字段来自 `/api/actions`。
 * 运行时见到它就按「生成模型」卡渲染，设置页只展示一行不可编辑的内置项。
 */
export const BUILTIN_GENERATION_TOOL = 'generation_create'

function plainObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = stable((value as Record<string, unknown>)[key])
  }
  return out
}

/** 稳定 JSON 哈希：对象键顺序变化不会触发重新生成。 */
export function schemaHash(schema: unknown): string {
  let text = ''
  try {
    text = JSON.stringify(stable(schema ?? {}))
  } catch {
    text = String(schema)
  }
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0') + '-' + text.length.toString(16)
}

function paramDefs(raw: unknown): ToolParamDef[] {
  if (!Array.isArray(raw)) return []
  const out: ToolParamDef[] = []
  for (const item of raw) {
    const p = plainObject(item)
    if (!p || typeof p.key !== 'string' || !p.key) continue
    out.push({ ...(p as unknown as ToolParamDef), key: p.key })
  }
  return out
}

/** 读盘 / 网络来的数据统一过这里；非法项返回 null。 */
export function normalizeA2UIToolSpec(raw: unknown): A2UIToolSpec | null {
  const obj = plainObject(raw)
  if (!obj) return null
  const toolName = typeof obj.toolName === 'string' ? obj.toolName.trim() : ''
  const kind = obj.kind === 'html' ? 'html' : obj.kind === 'component' ? 'component' : ''
  if (!toolName || !kind) return null
  const html = typeof obj.html === 'string' ? obj.html : ''
  if (kind === 'html' && !html.trim()) return null
  const fields = paramDefs(obj.fields)
  if (kind === 'component' && !fields.length && obj.fallbackJson !== true) return null
  const generator = plainObject(obj.generator)
  const generatorProvider = typeof generator?.provider === 'string' ? generator.provider.trim() : ''
  const generatorModel = typeof generator?.modelId === 'string' ? generator.modelId.trim() : ''
  return {
    version: 1,
    toolName,
    kind,
    ...(typeof obj.title === 'string' && obj.title.trim() ? { title: obj.title.trim() } : {}),
    ...(typeof obj.description === 'string' && obj.description.trim()
      ? { description: obj.description.trim() }
      : {}),
    ...(kind === 'component' ? { fields: fields.length ? fields : undefined, fallbackJson: obj.fallbackJson === true || !fields.length } : {}),
    ...(kind === 'html' ? { html } : {}),
    ...(typeof obj.submitLabel === 'string' && obj.submitLabel.trim() ? { submitLabel: obj.submitLabel.trim() } : {}),
    ...(typeof obj.cancelLabel === 'string' && obj.cancelLabel.trim() ? { cancelLabel: obj.cancelLabel.trim() } : {}),
    ...(generatorProvider && generatorModel
      ? { generator: { provider: generatorProvider, modelId: generatorModel } }
      : {}),
    schemaHash: typeof obj.schemaHash === 'string' && obj.schemaHash ? obj.schemaHash : schemaHash({}),
    ...(typeof obj.runtimeVersion === 'string' && obj.runtimeVersion ? { runtimeVersion: obj.runtimeVersion } : {}),
    ...(typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? { updatedAt: obj.updatedAt } : {}),
  }
}

/** 从 MCP inputSchema 生成 component 规格（失败时保留 JSON 兜底）。 */
export function buildComponentSpec(
  toolName: string,
  schema: unknown,
  title?: string,
): A2UIToolSpec {
  const form = schemaToFields(schema)
  return {
    version: 1,
    toolName,
    kind: 'component',
    ...(title ? { title } : {}),
    fields: form.fields,
    fallbackJson: form.unsupported || !form.fields.length,
    schemaHash: schemaHash(schema),
    runtimeVersion: A2UI_RUNTIME_VERSION,
    updatedAt: Date.now(),
  }
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 把模型给的「中文文案」套到 schema 生成的字段上（用户口径 2026-12-10）。
 *
 * 为什么不直接用模型返回的字段：模型可能改 key、漏字段、把 option 的 value 翻译掉 ——
 * 那些都是**工具契约**，改了值就回写不回去。所以结构一律以 `buildComponentSpec`
 * 的结果为准，模型只被允许改给人看的文字：
 * - `fields[].label` / `fields[].description`
 * - `options[].label`（value 原样）
 * - 顶层 `title` / `description`（只在调用方没给标题时才用模型的）
 *
 * 模型没提到、或者给的是空串的字段，保持原样 —— 不丢东西，也不会退回空标题。
 * 模型一个字段都没对上 → 返回 null，让路由明确报错，而不是悄悄给一份英文界面。
 */
export function localizeComponentSpec(
  base: A2UIToolSpec,
  raw: unknown,
): A2UIToolSpec | null {
  const obj = plainObject(raw)
  if (!obj) return null
  const translated = new Map<string, Record<string, unknown>>()
  for (const item of Array.isArray(obj.fields) ? obj.fields : []) {
    const p = plainObject(item)
    if (p && typeof p.key === 'string' && p.key) translated.set(p.key, p)
  }
  if (!translated.size) return null

  const fields: ToolParamDef[] = []
  let applied = 0
  for (const field of base.fields ?? []) {
    const hit = translated.get(field.key)
    if (!hit) {
      fields.push(field)
      continue
    }
    const next: ToolParamDef = { ...field }
    const label = textOf(hit.label)
    if (label) {
      next.label = label
      applied++
    }
    const description = textOf(hit.description)
    if (description) next.description = description
    if (field.options?.length && Array.isArray(hit.options)) {
      const labels = new Map<string, string>()
      for (const option of hit.options) {
        const p = plainObject(option)
        if (!p || typeof p.value !== 'string') continue
        const text = textOf(p.label)
        if (text) labels.set(p.value, text)
      }
      if (labels.size) {
        next.options = field.options.map((option) =>
          labels.has(option.value) ? { ...option, label: labels.get(option.value)! } : option,
        )
        applied++
      }
    }
    fields.push(next)
  }
  if (!applied) return null

  const title = textOf(obj.title)
  const description = textOf(obj.description)
  return {
    ...base,
    // 调用方自己给了标题就以它为准；模型的中文标题只在没有标题时补上
    ...(!base.title && title ? { title } : {}),
    ...(description ? { description } : {}),
    fields,
  }
}

/** 保存的界面是否还对得上当前工具 schema。 */
export function specMatchesSchema(spec: A2UIToolSpec, schema: unknown): boolean {
  return spec.runtimeVersion === A2UI_RUNTIME_VERSION && spec.schemaHash === schemaHash(schema)
}
