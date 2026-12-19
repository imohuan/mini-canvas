import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import type { CanvasRenderContext } from '@plume-canvas/canvas-render'
import type { BarAction } from '../barTypes'
import {
  loadAiActions,
  loadAiModels,
  resolveAgentBaseUrl,
  normalizeAiActions,
  normalizeAiModelConfig,
  resolveAiActionModel,
  renderTemplate,
  AI_ACTIONS_CHANGED_EVENT,
  AI_MODELS_CHANGED_EVENT,
  emptyAiModelConfig,
  DEFAULT_RETRY_ROUNDS,
  type AiActionsChangedPayload,
  type AiModelsChangedPayload,
  type AiModelConfig,
  DEFAULT_AI_ICON,
  type AiActionConfig,
} from '../aiActions'
import { readAgentModels } from './modelPickerBridge'
import type { NotifyContract } from '@plume-canvas/plugin-sdk'
import { AI_REWRITE_ACTION_ID, submitAiRewriteJob } from './aiRewriteSubmit'
import { isRewritePreviewEvent, type TaskStreamPreviewEvent } from './taskStreamPreview'
import { aiTargetFieldOf } from '../promptPersist'

interface AiDeps {
  ctx: CanvasRenderContext['ctx']
  props: { id: string; data: Record<string, unknown> }
  nodeType: Ref<string | undefined>
  currentAction: ComputedRef<BarAction | undefined>
  promptBinding: ComputedRef<'none' | 'text'>
  /** 对话模式（文本节点 agent:chat）：输入框 = 你的问题，节点正文 = 模型答案 */
  conversation?: ComputedRef<boolean>
  prompt: Ref<string>
  /** 目标画布 id（下单要显式给，多画布下不能靠 URL 猜） */
  canvasId: string
}

/**
 * AI 按钮清单与执行。
 *
 * 用户口径 2026-12-18：点完 AI 按钮就把任务交给后台，**前端不再自己跑流**。
 * 旧实现把流跑在底栏组件里，组件一卸载（拖拽节点时节点壳会把上下两条栏整个拆掉）
 * 就 abort，表现为「拖一下节点，输出就变成取消状态」。
 * 现在执行在后台：
 * · 结果由后台按拍写进节点（输入框绑定的字段）；
 * · 底栏只读节点数据跟着显示（拖拽 / 卸载 / 刷新都不影响后台任务）；
 * · 失败由后台写进节点的 runState，节点直接变红并显示原因。
 */
export function useBottomBarAiActions(deps: AiDeps) {
  const aiActions = ref<AiActionConfig[]>([])
  /** 每个按钮用哪颗模型（用户 2026-11-20）：空配置 = 全部走后台默认 */
  const aiModels = ref<AiModelConfig>(emptyAiModelConfig())
  /**
   * 上一条失败提示。**只用于无障碍播报与测试观察** ——
   * 用户 2026-11-20 口径：失败弹全局 notify，不在底栏里排一行小字。
   */
  const aiError = ref('')
  let aiLoadSeq = 0
  /**
   * 这次点的是哪颗按钮（只用于转圈，**不参与**「有没有在跑」的判断）。
   *
   * 「在跑」从节点的 runState 读（拖拽时底栏会被卸载，本地状态跟着就没了，
   * 而后台任务还在跑）；但「转圈落在哪颗」只有点下去那一刻才知道，
   * 所以这里只记这一处。
   */
  const aiActiveId = ref<string | null>(null)
  /**
   * 下单请求是不是还在路上（本地标记，只活到后台第一帧 runState 到达为止）。
   *
   * 为什么单独要一个：下单请求飞行期间节点还是 idle，只看 runState 的话连点两下会发两单
   *（后台 409 会挡下，但用户会看到一条「已有任务在跑」的错误提示）。
   */
  const aiSubmitting = ref(false)

  /**
   * 本节点的 AI 改写任务是不是在后台跑。
   *
   * **读节点的 runState，不读本地状态**：底栏在拖拽时会被卸载，本地状态跟着就没了，
   * 而后台任务还在跑 —— 只有节点数据才是单一事实源。
   */
  const aiRunningId = computed<string | null>(() => {
    const rs = deps.props.data?.runState as { status?: unknown; actionId?: unknown } | undefined
    return rs?.status === 'running' && rs?.actionId === AI_REWRITE_ACTION_ID ? AI_REWRITE_ACTION_ID : null
  })
  /** 跑完了就把「刚点过的那颗」撤掉（转圈跟着停）。 */
  watch(aiRunningId, (running) => {
    // 任务跑起来 / 跑完了：「在途」都由 runState 接管了，撤掉本地标记
    aiSubmitting.value = false
    aiActiveId.value = null
    if (running) return
    aiPreviewText.value = null
  })
  /** 运行中：输入框锁住，不让人一边改一边让后台重写。 */
  const aiEditorLocked = computed(() => aiRunningId.value !== null)
  /**
   * 阶段：idle = 没在跑；starting = 在跑但还没吐字；streaming = 已经在吐字。
   *
   * 判据用后台写的 `runState.stats.chars`（已经产出多少字），**不能**看输入框是不是空：
   * 改写开始时原文还留着（不清空），靠空不空判断会把整个等待阶段当成「已经在吐字」。
   */
  const aiPhase = computed<'idle' | 'starting' | 'streaming'>(() => {
    const rs = deps.props.data?.runState as { status?: unknown; stats?: { chars?: unknown } } | undefined
    if (rs?.status !== 'running') return 'idle'
    const chars = rs.stats?.chars
    return typeof chars === 'number' && chars > 0 ? 'streaming' : 'starting'
  })

  /**
   * 后台流式预览（只在前端显示，不落盘）。
   *
   * 服务端每拍推一段「目前累计到哪」的文本；底栏直接把它交给输入框。
   * 节点正文和历史都等任务完成后由后台一次性写入。
   */
  const aiPreviewText = ref<string | null>(null)
  let stopPreview: (() => void) | null = null
  onMounted(() => {
    const base = resolveAgentBaseUrl(deps.ctx).replace(/\/+$/, '')
    let path = '/api/kv/events'
    if (base) {
      try {
        const target = new URL(base + '/api/kv/events', location.href)
        path = target.origin === location.origin ? target.pathname : target.href
      } catch {
        path = base + '/api/kv/events'
      }
    }
    const onEvent = (event: TaskStreamPreviewEvent) => {
      if (
        !isRewritePreviewEvent(event, {
          canvasId: deps.canvasId,
          nodeId: deps.props.id,
          actionId: AI_REWRITE_ACTION_ID,
        })
      ) return
      aiPreviewText.value = event.text as string
    }
    /** 复用宿主共享 SSE（全应用只开一条）；没有宿主时退回自己的连接。 */
    const shared = (globalThis as unknown as {
      __plumeKvEvents?: { subscribe?: (p: string, cb: (e: never) => void) => () => void }
    }).__plumeKvEvents
    if (typeof shared?.subscribe === 'function') {
      stopPreview = shared.subscribe(path, onEvent as (e: never) => void)
      return
    }
    if (typeof EventSource === 'undefined') return
    const source = new EventSource(path)
    source.onmessage = (ev: MessageEvent<string>) => {
      try {
        onEvent(JSON.parse(ev.data) as Parameters<typeof onEvent>[0])
      } catch {
        /* 坏帧忽略；EventSource 自己会重连 */
      }
    }
    stopPreview = () => source.close()
  })

  /**
   * 这次 AI 结果该写进节点的哪个字段（与后台白名单同一套口径）。
   *
   * · 对话模式（文本节点）→ 输入框存的是**你的问题**，落 `barPrompt`
   *   （`data.text` 是模型答案，绝不能碰）；
   * · 输入框绑正文（promptBinding 'text'）→ 落 `text`；
   * · 其余（图片 / 视频节点等）→ 落 `barPrompt`。
   */
  function aiTargetField(): 'barPrompt' | 'text' {
    return aiTargetFieldOf(deps.promptBinding.value, { conversation: deps.conversation?.value === true })
  }

  async function reloadAiActions(): Promise<void> {
    const seq = ++aiLoadSeq
    const base = resolveAgentBaseUrl(deps.ctx)
    try {
      const list = await loadAiActions({ baseUrl: base })
      if (seq === aiLoadSeq) aiActions.value = list
    } catch {
      if (seq === aiLoadSeq) aiActions.value = []
    }
  }
  reloadAiActions()

  async function reloadAiModels(): Promise<void> {
    const base = resolveAgentBaseUrl(deps.ctx)
    try {
      aiModels.value = normalizeAiModelConfig(await loadAiModels({ baseUrl: base }))
    } catch {
      aiModels.value = emptyAiModelConfig()
    }
  }
  void reloadAiModels()
  const offAiActions = deps.ctx.on('ctx:plugin-installed', () => void reloadAiActions())

  const offAiModelsChanged = deps.ctx.on(AI_MODELS_CHANGED_EVENT, (payload?: AiModelsChangedPayload) => {
    if (payload?.models) {
      aiModels.value = normalizeAiModelConfig(payload.models)
      return
    }
    void reloadAiModels()
  })

  const offAiActionsChanged = deps.ctx.on(AI_ACTIONS_CHANGED_EVENT, (payload?: AiActionsChangedPayload) => {
    if (Array.isArray(payload?.actions)) {
      aiLoadSeq += 1
      aiActions.value = normalizeAiActions(payload.actions)
      return
    }
    void reloadAiActions()
  })

  const aiButtons = computed(() => aiActions.value.filter((a) => a.enabled).map((a) => ({ ...a, icon: a.icon || DEFAULT_AI_ICON })))

  /**
   * 这颗模型现在还能用吗（用户 2026-11-20：单按钮模型失效 → 回落通用模型）。
   *
   * 「能用」= Agent 的模型清单里有它，并且配了密钥。清单拿不到（Agent 没装 / 还在拉）时
   * 不判死：否则一开画布就把用户配好的模型全当成失效。
   */
  function modelUsable(choice: { provider: string; modelId: string }): boolean {
    const models = readAgentModels(deps.ctx).models
    if (!models.length) return true
    const hit = models.find((m) => m.provider === choice.provider && m.modelId === choice.modelId)
    return Boolean(hit?.hasKey)
  }

  /** 某个按钮这次该用哪颗模型（单按钮 → 通用 → null = 后台默认） */
  function modelFor(actionId: string) {
    return resolveAiActionModel(actionId, aiModels.value, modelUsable)
  }

  /**
   * 点一次 AI 按钮：渲染模板 → 下单给后台。
   *
   * 提交失败要**看得见**（用户 2026-12-12：点了没反应，失败时也不弹任何东西）：
   * 全局通知优先，拿不到就退到画布浮字（跟随鼠标），再不行才落回底栏错误行。
   * 提交成功后任务在后台跑，进度与终态由后台写进节点，这里不再本地持有任何流状态。
   */
  async function runAiAction(action: AiActionConfig): Promise<void> {
    /**
     * 连点保护：节点上已经在跑（读 runState）**或**下单请求还在路上（本地标记）都拦。
     */
    if (aiRunningId.value || aiSubmitting.value) return
    const source = deps.prompt.value
    if (!source.trim()) return
    const base = resolveAgentBaseUrl(deps.ctx)
    const retriesRaw = deps.ctx.tryGet<{ get(key: string): string | number | boolean }>('settings')?.get('bottomBarAiRetries')
    const retryRounds = typeof retriesRaw === 'number' && retriesRaw >= 1 ? Math.floor(retriesRaw) : DEFAULT_RETRY_ROUNDS
    const model = modelFor(action.id)
    aiError.value = ''
    aiActiveId.value = action.id
    aiSubmitting.value = true
    const r = await submitAiRewriteJob({
      baseUrl: base,
      nodeId: deps.props.id,
      canvasId: deps.canvasId,
      prompt: renderTemplate(action.template, {
        prompt: source,
        nodeType: deps.nodeType.value ?? '',
        action: deps.currentAction.value?.title ?? '',
        nodeId: deps.props.id,
      }),
      targetField: aiTargetField(),
      ...(model ? { model } : {}),
      retryRounds,
    })
    if (!r.ok) {
      aiError.value = r.error
      // 下单没成：不该继续转圈（那只是「在跑」的显示，现在没在跑）
      aiActiveId.value = null
      aiSubmitting.value = false
      const notify = deps.ctx.tryGet<NotifyContract>('notify')
      if (notify) {
        notify.error(r.error)
      } else {
        deps.ctx
          .tryGet<{ notify(m: string, opts?: { source?: string; followPointer?: boolean; durationMs?: number }): unknown }>('canvas')
          ?.notify(r.error, { source: 'bottom-bar', followPointer: true, durationMs: 6000 })
      }
      // sr-only 播报只留一会儿：读屏念完后清掉，别让旧错误一直挂在 DOM 里
      setTimeout(() => { if (aiError.value === r.error) aiError.value = '' }, 4000)
      return
    }
    /**
     * 兜底：任务建成后台第一帧 runState 很快就到，到达时 watch 会撤掉这个标记。
     * 万一那一帧丢了（节点被删、通道断了），别让「在途」永远卡着把按钮禁用掉。
     */
    setTimeout(() => { aiSubmitting.value = false }, 5_000)
  }

  onBeforeUnmount(() => {
    /**
    * 这里**不 abort 任何东西**：任务已经在后台跑了，卸载只意味着「这条底栏暂时不看」。
    * 旧实现在这里 abort，正是「拖一下节点就变成取消」的根因。
    */
    offAiActions.dispose()
    offAiModelsChanged.dispose()
    offAiActionsChanged.dispose()
    stopPreview?.()
    stopPreview = null
  })

  return {
    aiActions,
    aiModels,
    aiRunningId,
    aiActiveId,
    aiPhase,
    aiPreviewText,
    aiEditorLocked,
    aiError,
    aiButtons,
    runAiAction,
  }
}
