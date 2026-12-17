/**
 * provider 原始 HTTP 记录（用户 2026-12-02）。
 *
 * 锁住三件事：
 * 1. 任务上下文里的 fetch 会被记下来（方法 / URL / 状态码 / 请求体 / 响应体）；
 * 2. Authorization 与 x-api-key 一定打码，data URL 只留摘要（不能把几十 MB 写进文件）；
 * 3. 没有任务上下文时（宿主自己的请求）什么都不记。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createProviderCallLog,
  installFetchRecorder,
  runWithProviderCalls,
  shrinkBody,
} from '../providers/requestLog'

const temps: string[] = []
afterEach(async () => {
  // 后台记录写盘可能还在路上（流式那条用例尤其明显），直接 rm 会撞 ENOTEMPTY
  for (const dir of temps.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plume-provider-calls-'))
  temps.push(dir)
  return dir
}

describe('provider 原始调用记录', () => {
  it('任务上下文里的 fetch 会落到 <dir>/<jobId>.json，头里的密钥打码', async () => {
    const dir = await tempDir()
    const log = createProviderCallLog(dir)
    const globalAny = globalThis as unknown as { fetch: typeof fetch }
    const original = globalAny.fetch
    globalAny.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, data: [{ url: 'https://img.test/a.png' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch
    // 先换成假 fetch，再装审计器：审计器包的必须是「最后生效的那一个」
    const restore = installFetchRecorder()
    try {
      const record = log.newRecord({
        jobId: 'job-1',
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: 'token01:image-gpt-image-2.6',
        providerId: 'token01',
        title: 'GPT Image 2.6',
        input: { values: { size: '2K' } },
      })
      await runWithProviderCalls(log, record, async () => {
        await fetch('https://token01.net/v1/images/generations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer sk-abcdefghijklmn' },
          body: JSON.stringify({ model: 'gpt-image-2.6', prompt: '猫' }),
        })
      })
      await log.finish(record, 'done')

      // 写的动作在同一串 promise 链上，读要排在它后面（真实调用方也会 await finish）
      await new Promise((r) => setTimeout(r, 20))
      const saved = await log.read('job-1')
      expect(saved?.status).toBe('done')
      expect(saved?.calls).toHaveLength(1)
      const call = saved!.calls[0]
      expect(call.method).toBe('POST')
      expect(call.url).toContain('/v1/images/generations')
      expect(call.status).toBe(200)
      expect(call.requestHeaders?.authorization).toContain('已打码')
      expect(call.requestHeaders?.authorization).not.toContain('abcdefghijklmn')
      expect(call.requestBody).toContain('"prompt":"猫"')
      expect(call.responseBody).toContain('img.test')

      const list = await log.list()
      expect(list).toHaveLength(1)
      expect(list[0]).toMatchObject({ jobId: 'job-1', callCount: 1, hosts: ['token01.net'], status: 'done' })
    } finally {
      globalAny.fetch = original
      restore()
    }
  })

  it('没有任务上下文时（宿主自己的请求）不记录', async () => {
    const dir = await tempDir()
    const log = createProviderCallLog(dir)
    const globalAny = globalThis as unknown as { fetch: typeof fetch }
    const original = globalAny.fetch
    globalAny.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch
    const restore = installFetchRecorder()
    try {
      const record = log.newRecord({
        jobId: 'job-2',
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: 'a',
        providerId: 'p',
      })
      await fetch('https://example.test/outside')
      expect(record.calls).toHaveLength(0)
      expect(await log.read('job-2')).toBeUndefined()
    } finally {
      globalAny.fetch = original
      restore()
    }
  })

  it('网络异常也留一条（带 error），便于看出卡在哪一步', async () => {
    const dir = await tempDir()
    const log = createProviderCallLog(dir)
    const globalAny = globalThis as unknown as { fetch: typeof fetch }
    const original = globalAny.fetch
    globalAny.fetch = (async () => {
      throw new Error('fetch failed')
    }) as typeof fetch
    const restore = installFetchRecorder()
    try {
      const record = log.newRecord({
        jobId: 'job-3',
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: 'a',
        providerId: 'p',
      })
      await expect(
        runWithProviderCalls(log, record, async () => fetch('https://token01.net/v1/video/generations')),
      ).rejects.toThrow('fetch failed')
      await log.finish(record, 'error', '连不上中转站')
      const saved = await log.read('job-3')
      expect(saved?.calls[0].error).toContain('fetch failed')
      expect(saved?.error).toBe('连不上中转站')
    } finally {
      globalAny.fetch = original
      restore()
    }
  })

  /**
   * 流式响应**必须边到边给**（用户 2026-12-18 实测的 bug）。
   *
   * 现象：AI 按钮点了「完全没反应」，输入框里看不到一个字一个字累加。
   * 根因：审计版 fetch 原来对**每个**响应都 `await res.clone().text()` 之后才返回，
   * 对 SSE 来说这一等就是整条流跑完 —— 调用方连响应头都拿不到。
   *
   * 这条测试锁住：装上审计器之后，第一帧必须在流结束**之前**就能读到。
   */
  it('SSE 流式响应：第一帧在流结束之前就能读到（不能憋到结束）', async () => {
    const dir = await tempDir()
    const log = createProviderCallLog(dir)
    const globalAny = globalThis as unknown as { fetch: typeof fetch }
    const original = globalAny.fetch

    /** 慢流：每 200ms 吐一帧，共 5 帧（约 1 秒） */
    const encoder = new TextEncoder()
    const slowStream = (): Response =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            for (let i = 0; i < 5; i++) {
              await new Promise((r) => setTimeout(r, 200))
              controller.enqueue(encoder.encode('data: 第' + i + '帧\n\n'))
            }
            controller.close()
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
      )

    globalAny.fetch = (async () => slowStream()) as typeof fetch
    const restore = installFetchRecorder()
    try {
      const record = log.newRecord({
        jobId: 'job-stream',
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: 'agent:chat',
        providerId: 'agent-chat',
      })
      const started = Date.now()
      const res = await runWithProviderCalls(log, record, async () => fetch('https://llm.test/v1/chat/completions'))
      // 响应本身必须立刻到手（响应头阶段不被拖住）
      expect(res.headers.get('content-type')).toContain('event-stream')
      const reader = res.body!.getReader()
      const first = await reader.read()
      const firstAt = Date.now() - started
      expect(new TextDecoder().decode(first.value)).toContain('第0帧')
      /** 整条流要 1 秒；第一帧必须在远早于它的时候到（留足余量：< 700ms） */
      expect(firstAt).toBeLessThan(700)

      // 流读完后，日志里照样留得下内容（记录不能因为改成后台读就丢）
      for (;;) {
        const step = await reader.read()
        if (step.done) break
      }
      await log.finish(record, 'done')
      await new Promise((r) => setTimeout(r, 50))
      const saved = await log.read('job-stream')
      expect(saved?.calls[0].responseBody).toContain('第0帧')
      expect(saved?.calls[0].responseBody).toContain('第4帧')
    } finally {
      globalAny.fetch = original
      restore()
    }
  })
})

describe('shrinkBody', () => {
  it('data URL 压成摘要，普通文字原样保留', () => {
    const big = 'data:image/png;base64,' + 'A'.repeat(4000)
    const { body } = shrinkBody(JSON.stringify({ prompt: '一只猫', image: big }))
    expect(body).toContain('一只猫')
    expect(body).toContain('已省略')
    expect(body.length).toBeLessThan(1000)
  })

  it('超长体截断并标注原始长度', () => {
    const { body, truncated } = shrinkBody('x'.repeat(3000), 500)
    expect(truncated).toBe(true)
    expect(body).toContain('已截断')
  })

  /*
   * 用户 2026-12-03 实测：带两张参考图（其中一张 8.5MB）的图片编辑任务直接报
   * `Maximum call stack size exceeded`，请求根本没发出去。
   * 根因是旧实现用带量词分支的正则去 replace 十几 MB 的字符串，V8 回溯爆栈。
   * 这里锁住「大体积也要能压、而且压得干净」。
   */
  it('十几 MB 的请求体也能压缩（不爆栈）', () => {
    const big = 'data:image/png;base64,' + 'Q'.repeat(11_000_000)
    const text = JSON.stringify({ model: 'x', prompt: '画一只猫', image: [big, big] })
    expect(text.length).toBeGreaterThan(20_000_000)
    const { body, truncated } = shrinkBody(text)
    expect(truncated).toBe(false)
    expect(body.length).toBeLessThan(2000)
    expect(body).toContain('画一只猫')
    expect(body).toContain('已省略')
  })
})

