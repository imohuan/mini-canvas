import { computed, onBeforeUnmount, ref, type ComputedRef, type Ref } from 'vue'
import type { CanvasRenderContext } from '@plume-canvas/canvas-render'
import type { BarAction } from '../barTypes'
import {
  loadAiActions,
  loadAiModels,
  requestAiText,
  resolveAgentBaseUrl,
  normalizeAiActions,
  normalizeAiModelConfig,
  resolveAiActionModel,
  AI_ACTIONS_CHANGED_EVENT,
  AI_MODELS_CHANGED_EVENT,
  emptyAiModelConfig,
  type AiActionsChangedPayload,
  type AiModelsChangedPayload,
  type AiModelConfig,
  DEFAULT_AI_ICON,
  type AiActionConfig,
} from '../aiActions'
import { aiPromptDataPatch } from '../promptPersist'
import type { BottomBarEditorHandle } from './types'
import { readAgentModels } from './modelPickerBridge'
import type { NotifyContract } from '@plume-canvas/plugin-sdk'

/**
 * AI 请求的整体超时（用户 2026-12-12：点了 AI 按钮「没有任何效果」）。
 *
 * 原来的实现没有超时：上游挂住（网关不响应 / 连接被中间设备吃掉）时 promise 永远不结束，
 * 按钮就一直转圈、输入框一直锁死 —— 用户只能刷新页面。
 * 取 90 秒：正常的长文本生成能过，挂了也不会让界面卡到需要刷新。
 */
const AI_TIMEOUT_MS = 90_000

interface AiDeps {
  ctx: CanvasRenderContext['ctx']
  props: { id: string; data: Record<string, unknown> }
  nodeType: Ref<string | undefined>
  currentAction: ComputedRef<BarAction | undefined>
  promptBinding: ComputedRef<'none' | 'text'>
  /** 对话模式（文本节点 agent:chat）：输入框 = 你的问题，节点正文 = 模型答案 */
  conversation?: ComputedRef<boolean>
  prompt: Ref<string>
  promptDoc: Ref<unknown>
  showEditor: ComputedRef<boolean>
  editorComponentRef: Ref<BottomBarEditorHandle | null>
}

/** AI 按钮清单、流式写入与批量落盘。 */
export function useBottomBarAiActions(deps: AiDeps) {
  const aiActions = ref<AiActionConfig[]>([])
  /** 每个按钮用哪颗模型（用户 2026-11-20）：空配置 = 全部走后台默认 */
  const aiModels = ref<AiModelConfig>(emptyAiModelConfig())
  const aiRunningId = ref<string | null>(null)
  const aiPhase = ref<'idle' | 'starting' | 'streaming'>('idle')
  const aiEditorLocked = ref(false)
  /**
   * 上一条失败提示。**只用于无障碍播报与测试观察** ——
   * 用户 2026-11-20 口径：失败弹全局 notify，不在底栏里排一行小字。
   */
  const aiError = ref('')
  let aiAbort: AbortController | null = null
  let aiFlushTimer: ReturnType<typeof setTimeout> | null = null
  let aiFlushPending = false
  let aiLoadSeq = 0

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

  function onAiDelta(fullText: string): void {
    deps.prompt.value = fullText
    deps.promptDoc.value = undefined
    scheduleAiFlush()
  }

  function scheduleAiFlush(): void {
    aiFlushPending = true
    if (aiFlushTimer) return
    aiFlushTimer = setTimeout(() => {
      aiFlushTimer = null
      if (!aiFlushPending) return
      aiFlushPending = false
      flushAiPrompt()
    }, 500)
  }

  /**
   * 把 AI 结果写回节点（纯文本 + 清掉旧的富文本快照）。
   *
   * 用户 2026-11-16：「AI 结果写进输入框了，但重新点开节点就没了」。
   * 根因：这里只写纯文本，`barPromptDoc` 还留着改写前那份富文本快照；
   * 底栏重挂载时编辑器优先按快照恢复，旧内容把 AI 结果盖回去。
   * 详见 aiPromptDataPatch 的说明。
   */
  function flushAiPrompt(): void {
    try {
      const doc = deps.ctx.get<{
        updateNode(id: string, patch: { data: Record<string, unknown>; dataUnset?: string[] }): void
      }>('doc')
      doc.updateNode(
        deps.props.id,
        aiPromptDataPatch(deps.promptBinding.value, deps.prompt.value, {
          conversation: deps.conversation?.value === true,
        }),
      )
    } catch {
      /* 节点已不在等情况：忽略（下一拍还会再写） */
    }
  }

  async function runAiAction(action: AiActionConfig): Promise<void> {
    if (aiRunningId.value) return
    const source = deps.prompt.value
    if (!source.trim()) return
    const base = resolveAgentBaseUrl(deps.ctx)
    const retriesRaw = deps.ctx.tryGet<{ get(key: string): string | number | boolean }>('settings')?.get('bottomBarAiRetries')
    const retryRounds = typeof retriesRaw === 'number' && retriesRaw >= 1 ? Math.floor(retriesRaw) : undefined
    const model = modelFor(action.id)
    aiRunningId.value = action.id
    aiError.value = ''
    aiAbort = new AbortController()
    /**
     * 超时闸：到点就 abort，requestAiText 会按「已取消」收场。
     * 用户点「取消」也会 abort —— 所以要把两种原因分开记，
     * 否则超时会被当成「用户自己取消了」，连提示都不弹。
     */
    let timedOut = false
    const timeoutTimer = setTimeout(() => {
      timedOut = true
      aiAbort?.abort()
    }, AI_TIMEOUT_MS)
    aiPhase.value = 'starting'
    aiEditorLocked.value = true
    deps.editorComponentRef.value?.setEditable?.(false)
    let cleared = false
    let full = ''
    try {
      const res = await requestAiText({
        template: action.template,
        vars: {
          prompt: source,
          nodeType: deps.nodeType.value ?? '',
          action: deps.currentAction.value?.title ?? '',
          nodeId: deps.props.id,
        },
        baseUrl: base,
        ...(model ? { model } : {}),
        ...(retryRounds === undefined ? {} : { retryRounds }),
        signal: aiAbort.signal,
        onDelta: (delta) => {
          if (!cleared) {
            cleared = true
            aiPhase.value = 'streaming'
            deps.prompt.value = ''
            deps.promptDoc.value = undefined
            full = ''
          }
          full += delta
          onAiDelta(full)
        },
      })
      if (res.ok) {
        if (!cleared) {
          cleared = true
          aiPhase.value = 'streaming'
          deps.prompt.value = ''
          deps.promptDoc.value = undefined
          full = ''
        }
        onAiDelta(full)
        flushAiPrompt()
      } else {
        if (!cleared) {
          deps.prompt.value = source
          deps.promptDoc.value = undefined
        }
        flushAiPrompt()
        const message = timedOut ? 'AI 响应超时（超过 ' + Math.round(AI_TIMEOUT_MS / 1000) + ' 秒），已自动停止' : res.error || 'AI 请求失败'
        aiError.value = message
        /**
         * 失败必须**看得见**（用户 2026-12-12：点了没反应，失败时也不弹任何东西）。
         *
         * 原来只有 `tryGet('notify')?.error(...)` 一条路，而 notify 由主题插件提供 ——
         * 主题组件没装/没装载时 `?.` 直接把失败**静默吞掉**，用户什么都看不到。
         * 这里两条路都走：全局通知优先，拿不到就退到画布浮字（跟随鼠标），
         * 再不行才落回底栏自己的错误行。哪条路都保证屏幕上有反馈。
         */
        const notify = deps.ctx.tryGet<NotifyContract>('notify')
        if (notify) {
          notify.error(message)
        } else {
          deps.ctx
            .tryGet<{ notify(m: string, opts?: { source?: string; followPointer?: boolean; durationMs?: number }): unknown }>('canvas')
            ?.notify(message, { source: 'bottom-bar', followPointer: true, durationMs: 6000 })
        }
        // sr-only 播报只留一会儿：读屏念完后清掉，别让旧错误一直挂在 DOM 里
        setTimeout(() => { if (aiError.value === message) aiError.value = '' }, 4000)
      }
    } finally {
      clearTimeout(timeoutTimer)
      aiRunningId.value = null
      aiAbort = null
      aiPhase.value = 'idle'
      aiEditorLocked.value = false
      deps.editorComponentRef.value?.setEditable?.(true)
      if (aiFlushTimer) { clearTimeout(aiFlushTimer); aiFlushTimer = null }
      aiFlushPending = false
    }
  }

  function cancelAi(): void {
    aiAbort?.abort()
  }

  onBeforeUnmount(() => {
    if (aiFlushTimer) { clearTimeout(aiFlushTimer); aiFlushTimer = null }
    if (aiFlushPending) { aiFlushPending = false; flushAiPrompt() }
    aiAbort?.abort()
    offAiActions.dispose()
    offAiModelsChanged.dispose()
    offAiActionsChanged.dispose()
  })

  return {
    aiActions,
    aiModels,
    aiRunningId,
    aiPhase,
    aiEditorLocked,
    aiError,
    aiButtons,
    runAiAction,
    cancelAi,
  }
}
