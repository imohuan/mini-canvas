/**
 * AI 改写的**重试与取消**（provider 级单测，用假 SDK —— 测试模型不会失败，验不了重试）。
 *
 * 用户口径 2026-12-18：AI 按钮的执行搬到后台，原来在前端的 90 秒超时与
 * `bottomBarAiRetries` 退避重试必须一起搬过来，否则两边各算各的。
 *
 * 这里钉三件事（都曾经是坏的）：
 * 1. 失败且**一个字都没产出**时真的重试（第一版重试循环是死代码：每轮结束状态
 *    必然收敛成 done / error，读状态永远判不出「该不该再来一轮」）；
 * 2. 已经吐过字的失败**不重试**（重跑会把节点上的半段正文覆盖掉）；
 * 3. 取消**真掐断上游**（两条动作都要掐；对话动作以前只标状态不 abort）。
 */
import { describe, it, expect } from 'vitest'
import { createAgentChatProvider, AGENT_REWRITE_ACTION_ID, AGENT_CHAT_ACTION_ID } from '../tasks/agentChatProvider.js'
import type { JobInput } from '../providers/types.js'

/** 一帧「增量正文」（与真 SDK 的 partial_text delta 同一形状） */
function deltaFrame(text: string): unknown {
  return { type: 'model_msg', payload: { type: 'partial_text', role: 'assistant', event_type: 'delta', text } }
}

/** 收尾帧：status 不是 completed = 失败 */
function doneFrame(status: string, errorMessage?: string): { status: string; errorMessage?: string } {
  return { status, ...(errorMessage ? { errorMessage } : {}) }
}

interface FakeSdkOptions {
  /** 每一轮的行为（按调用顺序取；用完就重复最后一条） */
  rounds: Array<{
    frames?: unknown[]
    throwOnStart?: boolean
    final?: { status: string; errorMessage?: string }
    /** 每片之间等多久（毫秒）—— 让「中途取消」有窗口可落 */
    gapMs?: number
  }>
}

/** 假 SDK：每起一条流就按脚本演一轮，并记录「这一轮有没有被掐断」 */
function makeFakeSdk(opts: FakeSdkOptions) {
  const state = { calls: 0, aborted: [] as boolean[] }
  const sdk = {
    GenerativeModel: class {
      constructor(_cfg: Record<string, unknown>) {}
      async *streamGenerate(p: { newMessages: unknown[]; signal?: AbortSignal }) {
        const round = opts.rounds[Math.min(state.calls, opts.rounds.length - 1)]!
        state.calls += 1
        state.aborted.push(false)
        const idx = state.aborted.length - 1
        if (p.signal?.aborted) {
          state.aborted[idx] = true
          return { status: 'aborted' }
        }
        if (round.throwOnStart) throw new Error('上游连接断了')
        for (const f of round.frames ?? []) {
          if (p.signal?.aborted) {
            state.aborted[idx] = true
            return { status: 'aborted' }
          }
          if (round.gapMs) await new Promise((res) => setTimeout(res, round.gapMs))
          if (p.signal?.aborted) {
            state.aborted[idx] = true
            return { status: 'aborted' }
          }
          yield f
        }
        return round.final ?? { status: 'completed' }
      }
    },
    userText: (t: string) => ({ role: 'user', text: t }),
    imageUrlMessage: (u: string) => ({ role: 'user', image: u }),
  }
  return { sdk, state }
}

function makeProvider(opts: FakeSdkOptions & { onStream?: (id: string, text: string) => void }) {
  const { sdk, state } = makeFakeSdk(opts)
  const provider = createAgentChatProvider({
    config: {
      resolveModel: async () => ({ configured: true, modelId: 'fake', provider: 'fake' }),
    },
    loadSdk: async () => sdk,
    ...(opts.onStream ? { onStream: (id: string, text: string) => opts.onStream!(id, text) } : {}),
  })
  return { provider, state }
}

const input = (actionId: string, values?: Record<string, unknown>): JobInput => ({
  canvasId: 'c1',
  nodeId: 'n1',
  actionId,
  prompts: [{ type: 'prompt', value: '改写一下' }],
  ...(values ? { values } : {}),
})

/** 带 3 轮重试的改写入参（与前端下单时带的 aiRetries 同一口径） */
const retryInput = () => input(AGENT_REWRITE_ACTION_ID, { aiRetries: 3 })

/** 等任务收敛（provider 的生成循环是异步跑的） */
async function waitSettled(
  poll: (taskId: string) => Promise<{ status: string; error?: string; text?: string }>,
  taskId: string,
): Promise<{ status: string; error?: string; text?: string }> {
  for (let i = 0; i < 200; i++) {
    const r = await poll(taskId)
    if (r.status !== 'running') return r
    await new Promise((res) => setTimeout(res, 10))
  }
  throw new Error('等待任务收敛超时')
}

describe('AI 改写：重试（用户 2026-12-18）', () => {
  it('一个字都没产出就失败 → 真的会重试，第二轮成功', async () => {
    const { provider, state } = makeProvider({
      rounds: [
        { final: doneFrame('failed', '上游抖了一下') },
        { frames: [deltaFrame('改好的')], final: doneFrame('completed') },
      ],
    })
    const action = provider.actions.find((a) => a.id === AGENT_REWRITE_ACTION_ID)!
    const submitted = await action.submit!({ action, input: retryInput() }, undefined)
    expect('taskId' in submitted).toBe(true)
    const taskId = (submitted as { taskId: string }).taskId

    const settled = await waitSettled((id) => action.poll!(id, { action }), taskId)
    expect(settled.status).toBe('done')
    expect(settled.text).toBe('改好的')
    // ★ 第一版这里是 1（重试循环是死代码）
    expect(state.calls).toBe(2)
  }, 20_000)

  it('起流就抛异常 → 也重试（异常这条路以前直接冒泡成失败）', async () => {
    const { provider, state } = makeProvider({
      rounds: [{ throwOnStart: true }, { frames: [deltaFrame('成了')], final: doneFrame('completed') }],
    })
    const action = provider.actions.find((a) => a.id === AGENT_REWRITE_ACTION_ID)!
    const submitted = await action.submit!({ action, input: retryInput() }, undefined)
    const taskId = (submitted as { taskId: string }).taskId
    const settled = await waitSettled((id) => action.poll!(id, { action }), taskId)
    expect(settled.status).toBe('done')
    expect(state.calls).toBe(2)
  }, 20_000)

  it('已经吐过字才失败 → 不重试（重跑会覆盖已写出的正文）', async () => {
    const { provider, state } = makeProvider({
      rounds: [{ frames: [deltaFrame('半段')], final: doneFrame('failed', '中途断了') }],
    })
    const action = provider.actions.find((a) => a.id === AGENT_REWRITE_ACTION_ID)!
    const submitted = await action.submit!({ action, input: retryInput() }, undefined)
    const taskId = (submitted as { taskId: string }).taskId
    const settled = await waitSettled((id) => action.poll!(id, { action }), taskId)
    expect(settled.status).toBe('error')
    expect(state.calls).toBe(1)
  }, 20_000)

  it('轮次用尽 → 收敛成失败，不留一个永远 running 的任务', async () => {
    const { provider, state } = makeProvider({
      rounds: [{ final: doneFrame('failed', '一直挂') }],
    })
    const action = provider.actions.find((a) => a.id === AGENT_REWRITE_ACTION_ID)!
    const submitted = await action.submit!({ action, input: retryInput() }, undefined)
    const taskId = (submitted as { taskId: string }).taskId
    const settled = await waitSettled((id) => action.poll!(id, { action }), taskId)
    expect(settled.status).toBe('error')
    expect(state.calls).toBe(3)
  }, 20_000)

  it('不带 aiRetries 时只跑一轮（老行为不变）', async () => {
    const { provider, state } = makeProvider({
      rounds: [{ final: doneFrame('failed', '挂了') }],
    })
    const action = provider.actions.find((a) => a.id === AGENT_REWRITE_ACTION_ID)!
    const submitted = await action.submit!({ action, input: input(AGENT_REWRITE_ACTION_ID) }, undefined)
    const taskId = (submitted as { taskId: string }).taskId
    const settled = await waitSettled((id) => action.poll!(id, { action }), taskId)
    expect(settled.status).toBe('error')
    expect(state.calls).toBe(1)
  }, 20_000)
})

describe('取消：真掐断上游（两条动作都一样）', () => {
  for (const actionId of [AGENT_REWRITE_ACTION_ID, AGENT_CHAT_ACTION_ID]) {
    it(actionId + '：取消后任务立刻收敛成「已取消」，上游那一轮被 abort', async () => {
      const { provider, state } = makeProvider({
        rounds: [{ frames: [deltaFrame('一'), deltaFrame('二'), deltaFrame('三')], gapMs: 60, final: doneFrame('completed') }],
      })
      const action = provider.actions.find((a) => a.id === actionId)!
      const submitted = await action.submit!({ action }, undefined)
      const taskId = (submitted as { taskId: string }).taskId
      // 让它先吐一会儿（每片之间 60ms，取消要落在流还没跑完的时候）
      await new Promise((res) => setTimeout(res, 40))
      await action.cancel!(taskId, { action })
      // 立刻收敛成「已取消」（不等上游那一帧回来）
      const settled = await waitSettled((id) => action.poll!(id, { action }), taskId)
      expect(settled.status).toBe('error')
      expect(settled.error ?? '').toContain('取消')
      /**
       * 上游那一轮确实收到了 abort。
       *
       * 说明：async 生成器正卡在 `gen.next()` 里时 abort 不会**立刻**让它返回
       *（要等这一片吐完），所以这里等一小会儿再断言 —— 断言的是「abort 传到了」，
       * 不是「立刻返回」。
       */
      await new Promise((res) => setTimeout(res, 200))
      expect(state.aborted.some((v) => v)).toBe(true)
    }, 20_000)
  }
})

describe('文本流增量回调（onStream）', () => {
  it('每段上游 delta 到达就回调一次（不再等 500ms 轮询），累计文本逐步变长', async () => {
    const seen: string[] = []
    const { provider } = makeProvider({
      rounds: [
        {
          frames: [deltaFrame('一'), deltaFrame('二'), deltaFrame('三'), deltaFrame('四')],
          gapMs: 60,
          final: doneFrame('completed'),
        },
      ],
      onStream: (_id, text) => seen.push(text),
    })
    const action = provider.actions.find((a) => a.id === AGENT_REWRITE_ACTION_ID)!
    const submitted = await action.submit!({ action, input: retryInput() }, undefined)
    expect('taskId' in submitted).toBe(true)
    if (!('taskId' in submitted)) return
    const settled = await waitSettled((id) => action.poll!(id, { action }), submitted.taskId)
    expect(settled.status).toBe('done')
    expect(seen.length).toBeGreaterThanOrEqual(3)
    expect(seen[seen.length - 1]).toBe('一二三四')
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i].length).toBeGreaterThan(seen[i - 1].length)
    }
  })
})
