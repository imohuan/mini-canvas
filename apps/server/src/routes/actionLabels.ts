/**
 * 动作文案（下拉标题 / 发送按钮文案）—— 让 provider 决定「显示什么字」。
 *
 * 契约：
 *   POST /api/actions/labels
 *     { items: [{ actionId, values, labels, summary, resources }] }
 *     → { ok, items: [{ actionId, selectLabel?, sendLabel? }] }
 *
 * 为什么要绕一趟后台：provider 写的是**函数**，函数过不了 JSON。
 * 前端只需要最终那段文字，于是由后台执行动作声明上的 selectLabel / sendLabel，
 * 把结果当字符串下发。provider 里怎么算（查价格表、读配置、发请求）前端都不用管。
 *
 * 安全与语义：
 * - 只读：不建任务、不写文件、不扣费；
 * - 未声明对应函数的动作直接跳过（前端回落默认摘要 / 只显示图标）；
 * - 单个动作抛错只让那一项为空，不影响其它项（底栏一屏可能问好几条）。
 */
import { Hono } from 'hono'
import type { ProviderRegistry } from '../providers/registry.js'
import type { ActionTextInput } from '../providers/types.js'
import type { ResourceProbe, ResourceProbeResult } from '../providers/resourceProbe.js'

/** 一次请求最多问多少条：底栏只会问当前动作，留一点余量给多选场景 */
const MAX_ITEMS = 24

export interface ActionLabelItem {
  actionId: string
  values?: Record<string, unknown>
  labels?: Record<string, string>
  summary?: string
  /** 用户当前输入的文字（按字数计价的音频模型要它） */
  promptText?: string
  resources?: { image?: number; video?: number; audio?: number; text?: number }
  /** 素材地址：后台据此读字节、量尺寸（token 计价要用） */
  resourceItems?: Array<{ kind?: unknown; url?: unknown }>
  /** 已量好的素材尺寸（Agent 工具复用；给了就不再探测） */
  resourceDetails?: ResourceProbeResult[]
}

export interface ActionLabelResult {
  actionId: string
  selectLabel?: string
  sendLabel?: string
}

function plainObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function countOf(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0
}

/** 把一次请求归一成 provider 认的入参（脏数据一律兜底成空，不抛） */
function toInput(item: ActionLabelItem, details?: ResourceProbeResult[]): ActionTextInput {
  const res = plainObject(item.resources)
  const labels: Record<string, string> = {}
  for (const [k, v] of Object.entries(plainObject(item.labels))) {
    if (typeof v === 'string') labels[k] = v
  }
  return {
    actionId: String(item.actionId ?? ''),
    values: plainObject(item.values),
    labels,
    summary: typeof item.summary === 'string' ? item.summary : '',
    ...(typeof item.promptText === 'string' && item.promptText.trim() !== '' ? { promptText: item.promptText } : {}),
    resources: {
      image: countOf(res.image),
      video: countOf(res.video),
      audio: countOf(res.audio),
      text: countOf(res.text),
    },
    ...(details && details.length > 0
      ? {
          resourceDetails: details.map((d) => ({
            kind: d.kind,
            ...(d.width !== undefined ? { width: d.width } : {}),
            ...(d.height !== undefined ? { height: d.height } : {}),
            ...(d.durationMs !== undefined ? { durationMs: d.durationMs } : {}),
            ...(d.bytes !== undefined ? { bytes: d.bytes } : {}),
          })),
        }
      : {}),
  }
}

/** 结果只收字符串；其它类型当成「没有」 */
function textOf(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined
}

/**
 * 算一条动作的展示文案（下拉标题 + 发送按钮价格）。
 *
 * 抽成纯函数是因为现在有两个调用方（用户 2026-12-03）：
 * 1. 底栏的 `POST /api/actions/labels`；
 * 2. Agent 的 MCP 工具 `generation_quote`（让 AI 在生成前说清楚档位和花费）。
 * 两处必须**同一套算法** —— 各写一份迟早会对不上账单。
 */
export function computeActionLabels(
  actionId: string,
  action: { selectLabel?: (i: ActionTextInput) => string; sendLabel?: (i: ActionTextInput) => string },
  input: ActionTextInput,
): ActionLabelResult {
  const row: ActionLabelResult = { actionId }
  if (typeof action.selectLabel === 'function') {
    try {
      row.selectLabel = textOf(action.selectLabel(input))
    } catch (err) {
      console.warn('[actions/labels] selectLabel 失败 ' + actionId + '：' + (err instanceof Error ? err.message : String(err)))
    }
  }
  if (typeof action.sendLabel === 'function') {
    try {
      row.sendLabel = textOf(action.sendLabel(input))
    } catch (err) {
      console.warn('[actions/labels] sendLabel 失败 ' + actionId + '：' + (err instanceof Error ? err.message : String(err)))
    }
  }
  return row
}

/** 把前端/Agent 给的「粗略入参」变成 provider 认的 ActionTextInput（脏数据兜底成空） */
export function actionTextInputOf(
  item: ActionLabelItem,
  details?: ResourceProbeResult[],
): ActionTextInput {
  return toInput(item, details)
}

export function actionLabelsRoutes(
  registry: ProviderRegistry,
  /** 可选：把素材地址变成实测尺寸（宿主注入；没有就只按条数算） */
  probe?: ResourceProbe,
): Hono {
  const app = new Hono()

  app.post('/api/actions/labels', async (c) => {
    let body: { items?: unknown }
    try {
      body = (await c.req.json()) as { items?: unknown }
    } catch {
      return c.json({ ok: false, error: '请求体不是合法 JSON' }, 400)
    }
    const raw = Array.isArray(body.items) ? body.items : []
    const items: ActionLabelItem[] = raw
      .filter((x): x is ActionLabelItem => Boolean(x) && typeof x === 'object')
      .slice(0, MAX_ITEMS)

    const out: ActionLabelResult[] = []
    for (const item of items) {
      const actionId = String(item.actionId ?? '')
      const action = actionId ? registry.getAction(actionId) : undefined
      if (!action) continue
      /*
       * 素材探测（用户 2026-12-02）：token 计价要看输入素材的大小。
       * 这里只读本服务自己的字节（外部地址交给 probe 内部拒绝），读不到就不带尺寸，
       * provider 自己决定按条数算还是跳过。并发探测，单条失败不影响其它素材。
       */
      let details: ResourceProbeResult[] | undefined = Array.isArray(item.resourceDetails)
        ? item.resourceDetails
        : undefined
      if (!details && probe && Array.isArray(item.resourceItems)) {
        const list = item.resourceItems
          .filter((r): r is { kind: string; url: string } =>
            Boolean(r) && typeof r === 'object' && typeof (r as { kind?: unknown }).kind === 'string'
            && typeof (r as { url?: unknown }).url === 'string' && (r as { url: string }).url.trim() !== '',
          )
          .slice(0, 24)
        if (list.length > 0) {
          const probed = await Promise.all(
            list.map(async (r) => {
              try {
                return await probe(r.url, r.kind)
              } catch {
                return undefined
              }
            }),
          )
          const ok = probed.filter((x): x is ResourceProbeResult => Boolean(x))
          if (ok.length > 0) details = ok
        }
      }
      const row = computeActionLabels(actionId, action, toInput(item, details))
      if (row.selectLabel !== undefined || row.sendLabel !== undefined) out.push(row)
    }
    return c.json({ ok: true, items: out })
  })

  return app
}
