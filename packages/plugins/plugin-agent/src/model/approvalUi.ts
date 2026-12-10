/**
 * 审批卡的纯数据层：把 MCP inputSchema / 生成动作字段归一成 ToolParamDef，
 * 并在用户改值后合并回原始工具参数。
 */
import type { ToolParamDef } from '@plume-canvas/kernel'

export interface ApprovalForm {
  fields: ToolParamDef[]
  /** 顶层复杂字段（object / array / 认不出的 type） */
  complexKeys: string[]
  /** 有复杂字段时，UI 应退回 JSON 编辑器 */
  unsupported: boolean
}

function plainObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function parseArgs(text: string): Record<string, unknown> {
  try {
    return plainObject(JSON.parse(text || '{}')) ?? {}
  } catch {
    return {}
  }
}

function optionsOf(raw: unknown): ToolParamDef['options'] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out = raw
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const row = item as Record<string, unknown>
      const value = row.value ?? row.id ?? row.key ?? row.label
      if (value === undefined || value === null) return undefined
      return {
        label: String(row.label ?? row.name ?? value),
        value: String(value),
      }
    })
    .filter((item): item is { label: string; value: string } => Boolean(item))
  return out.length ? out : undefined
}

function enumOptions(raw: unknown): ToolParamDef['options'] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out = raw
    .filter((value): value is string | number => typeof value === 'string' || typeof value === 'number')
    .map((value) => ({ label: String(value), value: String(value) }))
  return out.length ? out : undefined
}

function numberOf(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
}

function fieldFromProperty(key: string, raw: unknown): ToolParamDef | null {
  const p = plainObject(raw)
  if (!p) return null
  const type = String(p.type ?? '')
  const title = typeof p.title === 'string' ? p.title : typeof p.label === 'string' ? p.label : key
  const description = typeof p.description === 'string' ? p.description : undefined
  const def = typeof p.default === 'string' || typeof p.default === 'number' || typeof p.default === 'boolean'
    ? p.default
    : undefined
  const placeholder = typeof p.placeholder === 'string' ? p.placeholder : undefined
  const unit = typeof p.unit === 'string' ? p.unit : undefined

  if (type === 'string') {
    const options = enumOptions(p.enum)
    return {
      key,
      label: title,
      ...(description ? { description } : {}),
      ...(options ? { type: 'select' as const, options } : { type: 'string' as const, ...(placeholder ? { placeholder } : {}) }),
      ...(def !== undefined ? { default: def } : {}),
    }
  }
  if (type === 'number' || type === 'integer') {
    const min = numberOf(p.minimum ?? p.min)
    const max = numberOf(p.maximum ?? p.max)
    const step = numberOf(p.multipleOf ?? p.step)
    return {
      key,
      label: title,
      ...(description ? { description } : {}),
      type: 'number',
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(step !== undefined ? { step } : {}),
      ...(unit ? { unit } : {}),
      ...(def !== undefined ? { default: def } : {}),
    }
  }
  if (type === 'boolean') {
    return {
      key,
      label: title,
      ...(description ? { description } : {}),
      type: 'boolean',
      ...(def !== undefined ? { default: def } : {}),
    }
  }
  return null
}

/** MCP inputSchema → 审批卡字段；复杂顶层字段会让 unsupported=true。 */
export function schemaToFields(schema: unknown): ApprovalForm {
  const root = plainObject(schema)
  const properties = plainObject(root?.properties)
  if (!properties) return { fields: [], complexKeys: [], unsupported: true }
  const fields: ToolParamDef[] = []
  const complexKeys: string[] = []
  for (const [key, prop] of Object.entries(properties)) {
    const field = fieldFromProperty(key, prop)
    if (field) fields.push(field)
    else complexKeys.push(key)
  }
  return { fields, complexKeys, unsupported: complexKeys.length > 0 }
}

/**
 * ask 工具声明的字段 → ToolParamDef（审批卡/面板据此渲染）。
 *
 * ask 的字段类型由 AI 自由声明（text / textarea / number / color / select /
 * multiselect / checkbox / date / slider / radio），和面板认识的词表不同，
 * 这里做一次归一：能直接对应的照搬，不能对应的落到最接近的基础控件。
 */
export function askFieldsToParams(fields: Array<Record<string, unknown>>): ToolParamDef[] {
  const out: ToolParamDef[] = []
  for (const raw of fields) {
    const key = typeof raw.key === 'string' && raw.key ? raw.key : ''
    if (!key) continue
    const label = typeof raw.label === 'string' && raw.label ? raw.label : key
    const rawType = typeof raw.type === 'string' ? raw.type : 'text'

    const param: ToolParamDef = { key, label }
    if (typeof raw.description === 'string' && raw.description) param.description = raw.description

    switch (rawType) {
      case 'select':
        param.type = 'select'
        break
      case 'radio':
        // 单选按钮用按钮网格呈现（一排可点的档位）
        param.type = 'grid'
        break
      case 'multiselect':
        // 多选走复选列表（专属控件），值是数组
        param.kind = 'multiselect'
        param.type = 'string'
        break
      case 'checkbox':
        param.type = 'boolean'
        break
      case 'slider':
        // 有 min/max 时面板自动画滑块，否则退化成数字框
        param.type = 'number'
        // 滑块必须有范围；声明没给时补一个默认区间，保证画出来是滑块而不是数字框
        if (typeof raw.min !== 'number') param.min = 0
        if (typeof raw.max !== 'number') param.max = 100
        break
      case 'number':
        param.type = 'number'
        break
      case 'date':
        param.type = 'string'
        param.placeholder = 'YYYY-MM-DD'
        break
      case 'textarea':
      case 'color':
      default:
        param.type = 'string'
        break
    }

    if (Array.isArray(raw.options)) {
      param.options = raw.options
        .map((o) => (typeof o === 'string' ? { label: o, value: o } : o))
        .filter(
          (o): o is { label: string; value: string } =>
            !!o && typeof o.label === 'string' && typeof o.value === 'string',
        )
    }
    const def = raw.default
    if (typeof def === 'string' || typeof def === 'number' || typeof def === 'boolean' || Array.isArray(def)) {
      param.default = def
    }
    if (typeof raw.min === 'number') param.min = raw.min
    if (typeof raw.max === 'number') param.max = raw.max
    if (typeof raw.step === 'number') param.step = raw.step
    if (typeof raw.placeholder === 'string' && raw.placeholder && !param.placeholder) param.placeholder = raw.placeholder
    out.push(param)
  }
  return out
}

/** provider 的 ActionParam → ToolParamDef（两套词表很接近，只做必要归一）。 */
export function actionToFields(action: unknown): ToolParamDef[] {
  const def = plainObject(action)
  const list = Array.isArray(def?.fields) ? def.fields : []
  const out: ToolParamDef[] = []
  for (const raw of list) {
    const p = plainObject(raw)
    if (!p || typeof p.key !== 'string' || !p.key) continue
    const typeRaw = String(p.type ?? 'string')
    const type = typeRaw === 'text' ? 'string' : typeRaw
    if (type !== 'select' && type !== 'grid' && type !== 'string' && type !== 'number' && type !== 'boolean') continue
    const options = optionsOf(p.options)
    const min = numberOf(p.min)
    const max = numberOf(p.max)
    const step = numberOf(p.step)
    const defValue = typeof p.default === 'string' || typeof p.default === 'number' || typeof p.default === 'boolean'
      ? p.default
      : undefined
    out.push({
      key: p.key,
      ...(typeof p.kind === 'string' && p.kind ? { kind: p.kind } : {}),
      ...(typeof p.label === 'string' && p.label ? { label: p.label } : {}),
      ...(typeof p.description === 'string' && p.description ? { description: p.description } : {}),
      type,
      ...(options ? { options } : {}),
      ...(defValue !== undefined ? { default: defValue } : {}),
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(step !== undefined ? { step } : {}),
      ...(numberOf(p.columns) !== undefined ? { columns: numberOf(p.columns) } : {}),
      ...(typeof p.unit === 'string' && p.unit ? { unit: p.unit } : {}),
      ...(typeof p.placeholder === 'string' && p.placeholder ? { placeholder: p.placeholder } : {}),
    })
  }
  return out
}

/**
 * 把字段编辑结果合并回原始 arguments。
 *
 * 如果原参数里已经有一层 `values`（生成类工具常见），同名字段写进 `values`，
 * 其余字段留在顶层；没有 `values` 时全部按顶层处理。
 */
export function mergeApprovalFields(argumentsText: string, values: Record<string, unknown>): string {
  const args = parseArgs(argumentsText)
  const nested = plainObject(args.values)
  if (!nested) {
    Object.assign(args, values)
    return JSON.stringify(args)
  }
  const nextNested = { ...nested }
  const top: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    if (Object.prototype.hasOwnProperty.call(nested, key)) nextNested[key] = value
    else top[key] = value
  }
  args.values = nextNested
  Object.assign(args, top)
  return JSON.stringify(args)
}

/** 生成确认卡：模型（actionId）、提示词、参数三者一起回写。 */
export function generationEditArgs(
  argumentsText: string,
  edit: {
    actionId: string
    prompt: string
    values: Record<string, unknown>
    /**
     * 审批卡里临时上传的参考素材（不改画布，只影响这次请求）；
     * 由 MCP 端并进入边收集到的 resources。
     */
    referenceResources?: Array<{ kind: string; name?: string; url?: string; value?: string }>
    /** 审批卡里删掉的入边节点：只影响本次请求，画布与连线都不动 */
    excludeReferenceNodeIds?: string[]
  },
): string {
  const args = parseArgs(argumentsText)
  args.actionId = edit.actionId
  args.prompt = edit.prompt
  args.values = { ...edit.values }
  if (edit.referenceResources?.length) args.referenceResources = edit.referenceResources
  else delete args.referenceResources
  if (edit.excludeReferenceNodeIds?.length) args.excludedReferenceNodeIds = edit.excludeReferenceNodeIds
  else delete args.excludedReferenceNodeIds
  return JSON.stringify(args)
}
