/**
 * aiRewriteSubmit —— 底栏「AI 按钮」（翻译 / 提示词优化）下单给后台。
 *
 * 用户口径 2026-12-18：点完 AI 按钮就把任务交给后台 —— 之后不管前端 UI 怎么变
 *（拖拽节点、底栏被卸载、刷新页面），节点内容都照常变，前端只负责显示。
 *
 * 旧实现把流跑在底栏组件里，组件一卸载就 abort（表现为「拖一下节点就变成取消」）。
 * 现在是标准的下单接口：POST /api/jobs，动作 `agent:rewrite`，结果由后台写进节点。
 *
 * 与 agentJobSubmit 的写法一致：不依赖任何其它插件（底栏不能反向 import），
 * 令牌走 canvas-base 的 withAdminToken（同一份 localStorage）。
 */
import { withAdminToken } from '@plume-canvas/plugin-sdk'

/** 后台的 AI 改写动作 id（与 apps/server 的 AGENT_REWRITE_ACTION_ID 同一份契约） */
export const AI_REWRITE_ACTION_ID = 'agent:rewrite'

/** AI 结果能写进节点的字段（白名单，与后台的 AGENT_REWRITE_TARGET_FIELDS 一致） */
export const AI_REWRITE_TARGET_FIELDS = ['barPrompt', 'text'] as const
export type AiRewriteTargetField = (typeof AI_REWRITE_TARGET_FIELDS)[number]

export interface AiRewriteJobInput {
  baseUrl: string
  nodeId: string
  /** 目标画布 id（多画布下必须显式给，否则会写进 default） */
  canvasId: string
  /** 渲染好的提示词（模板变量已在前端展开） */
  prompt: string
  /** AI 结果写进节点的哪个字段（barPrompt = 输入框；text = 文本正文） */
  targetField: AiRewriteTargetField
  /** 这次用哪颗模型（空 = 后台默认） */
  model?: { provider: string; modelId: string } | null
  /** 重试轮数（含第一次；缺省 3，与后台同一口径） */
  retryRounds?: number
  signal?: AbortSignal
  /** 测试注入的 fetch（缺省用全局 fetch） */
  fetchImpl?: typeof fetch
}

/** 下单结果：jobId（后台跑）或一句人话错误 */
export type AiRewriteSubmitResult = { ok: true; jobId: string } | { ok: false; error: string }

/**
 * 提交一次 AI 改写。
 *
 * 409 = 该节点已有任务在跑（连点保护），当成失败但文案友好。
 */
export async function submitAiRewriteJob(opts: AiRewriteJobInput): Promise<AiRewriteSubmitResult> {
  const base = opts.baseUrl.replace(/\/+$/, '')
  try {
    const f = opts.fetchImpl ?? (typeof fetch === 'undefined' ? undefined : fetch)
    if (!f) return { ok: false, error: '当前环境没有可用的 fetch' }
    const res = await f(base + '/api/jobs', {
      method: 'POST',
      headers: withAdminToken({ 'content-type': 'application/json' }),
      credentials: 'include',
      body: JSON.stringify({
        canvasId: opts.canvasId,
        nodeId: opts.nodeId,
        actionId: AI_REWRITE_ACTION_ID,
        prompts: [{ type: 'prompt', value: opts.prompt }],
        values: {
          // 结果写哪个字段由前端定（只有前端知道这次输入框绑的是哪个字段）
          aiTargetField: opts.targetField,
          ...(opts.model ? { agentModel: opts.model.modelId, agentProvider: opts.model.provider } : {}),
          ...(typeof opts.retryRounds === 'number' ? { aiRetries: opts.retryRounds } : {}),
        },
      }),
      ...(opts.signal ? { signal: opts.signal } : {}),
    })
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; jobId?: string; error?: string }
    if (!res.ok || !body.jobId) {
      const busy = res.status === 409
      return { ok: false, error: busy ? '该节点已有任务在跑，等它完成或取消后再点' : (body.error ?? '提交任务失败（HTTP ' + res.status + '）') }
    }
    return { ok: true, jobId: body.jobId }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return { ok: false, error: '已取消' }
    return { ok: false, error: err instanceof Error ? err.message : '提交任务失败' }
  }
}
