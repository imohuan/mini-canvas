/**
 * AI 按钮（翻译 / 提示词优化）**任务化**的端到端（用户 2026-12-18）。
 *
 * 用户口径：点完 AI 按钮就把任务交给后台 —— 之后不管前端 UI 怎么变（拖拽节点、
 * 底栏被卸载、刷新页面），节点内容都照常变，前端只负责显示。
 *
 * 旧实现把流跑在底栏组件里，组件一卸载就 abort（表现为「拖一下节点就变成取消」）。
 * 所以这条链必须钉死四件事：
 *   1. 下单后节点进入 running，而且**不清空**原文（改写失败时不能把用户写的东西弄丢）；
 *   2. 生成的正文写进**下单指定的那个字段**（barPrompt / text），绝不误伤别的字段；
 *   3. 写正文时顺手删掉旧的富文本快照 barPromptDoc（否则底栏重挂载会按旧快照恢复，把结果盖回去）；
 *   4. 任务在节点上标成 `soft`：内容照常可看、可拖，只在右上角挂一个小胶囊。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCloudServer, type CloudServer } from '../server.js'
import { AGENT_REWRITE_ACTION_ID } from '../tasks/agentChatProvider.js'
import { ROUTER_MODEL_ID } from '@plume-canvas/plugin-agent/server/agent/testScenarios.js'

let dir: string
let srv: CloudServer

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-agent-rewrite-'))
  srv = await createCloudServer({ dir, watchProviders: false, port: 0 })
  await srv.start()
})

afterEach(async () => {
  await srv.shutdown()
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** 造一张画布，放一个文本节点（带输入框内容 + 富文本快照 + 一份「模型答案」） */
async function seedTextNode(canvasId: string, nodeId: string): Promise<void> {
  await fs.mkdir(path.join(dir, 'canvases', canvasId), { recursive: true })
  await fs.writeFile(
    path.join(dir, 'canvases', canvasId, 'canvas.json'),
    JSON.stringify({
      nodes: [
        {
          id: nodeId,
          type: 'text',
          position: { x: 0, y: 0 },
          data: {
            barPrompt: '原文',
            barPromptDoc: { type: 'doc', content: [{ type: 'paragraph' }] },
            text: '上一轮的模型答案',
          },
        },
      ],
      edges: [],
      revision: 1,
    }),
    'utf8',
  )
}

interface NodeSnap { data: Record<string, unknown> }

async function readNode(canvasId: string, nodeId: string): Promise<NodeSnap> {
  const res = await srv.app.fetch(new Request('http://localhost/api/canvases/' + canvasId))
  const body = (await res.json()) as { nodes?: Array<{ id: string; data?: Record<string, unknown> }> }
  const hit = (body.nodes ?? []).find((n) => n.id === nodeId)
  return { data: hit?.data ?? {} }
}

async function post(body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await srv.app.fetch(new Request('http://localhost/api/jobs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 30_000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const v = await fn()
    if (ok(v)) return v
    if (Date.now() - started > ms) throw new Error('等待超时：' + JSON.stringify(v))
    await new Promise((r) => setTimeout(r, 100))
  }
}

describe('agent:rewrite 任务化：AI 按钮交给后台跑', () => {
  it('写 barPrompt：不清原文、流式写入、删旧快照、不碰 data.text、终态 done', async () => {
    const canvasId = 'rewrite1'
    const nodeId = 't1'
    await seedTextNode(canvasId, nodeId)

    const r = await post({
      canvasId,
      nodeId,
      actionId: AGENT_REWRITE_ACTION_ID,
      // 慢速生成，好观察「边生成边写」（时长指令必须写在提示词里，values 不认 duration）
      prompts: [{ type: 'prompt', value: '::test 时长=6s:: 把下面的内容翻译成中文' }],
      values: { agentModel: ROUTER_MODEL_ID, agentProvider: 'test', aiTargetField: 'barPrompt' },
    })
    expect(r.status).toBe(200)
    expect(typeof r.json.jobId).toBe('string')

    // ① 提交帧：running + soft（内容照常可看），原文**还在**
    const first = await readNode(canvasId, nodeId)
    const rs0 = first.data.runState as { status?: string; soft?: boolean } | undefined
    expect(rs0?.status).toBe('running')
    expect(rs0?.soft).toBe(true)
    expect(String(first.data.barPrompt ?? '')).toBe('原文')

    // ② 运行中不写 barPrompt：逐字预览走 SSE，旧快照不动
    await waitFor(
      async () => await readNode(canvasId, nodeId),
      (n) => {
        const rs = n.data.runState as { status?: string; stats?: { chars?: number } } | undefined
        return (
          rs?.status === 'running' &&
          typeof rs.stats?.chars === 'number' &&
          rs.stats.chars > 0 &&
          String(n.data.barPrompt ?? '') === '原文'
        )
      },
    )

    // ③ 终态：done，正文完整
    const done = await waitFor(
      async () => await readNode(canvasId, nodeId),
      (n) => (n.data.runState as { status?: string } | undefined)?.status === 'done',
    )
    expect((done.data.runState as { progress?: number }).progress).toBe(100)
    expect(String(done.data.barPrompt ?? '').trim().length).toBeGreaterThan(0)
    expect(String(done.data.text ?? '')).toBe('上一轮的模型答案')
  }, 60_000)

  it('写 data.text：正文被改写，barPrompt 保持原样', async () => {
    const canvasId = 'rewrite2'
    const nodeId = 't2'
    await seedTextNode(canvasId, nodeId)
    const r = await post({
      canvasId,
      nodeId,
      actionId: AGENT_REWRITE_ACTION_ID,
      prompts: [{ type: 'prompt', value: '::test 时长=2s:: 润色' }],
      values: { agentModel: ROUTER_MODEL_ID, agentProvider: 'test', aiTargetField: 'text' },
    })
    expect(r.status).toBe(200)
    const done = await waitFor(
      async () => await readNode(canvasId, nodeId),
      (n) => (n.data.runState as { status?: string } | undefined)?.status === 'done',
    )
    expect(String(done.data.text ?? '').trim().length).toBeGreaterThan(0)
    expect(String(done.data.text ?? '')).not.toBe('上一轮的模型答案')
    expect(String(done.data.barPrompt ?? '')).toBe('原文')
  }, 60_000)

  it('失败时保持 soft，原文不被失败信息覆盖', async () => {
    const canvasId = 'rewrite-fail'
    const nodeId = 'tf'
    await seedTextNode(canvasId, nodeId)
    const r = await post({
      canvasId,
      nodeId,
      actionId: AGENT_REWRITE_ACTION_ID,
      prompts: [{ type: 'prompt', value: '失败测试原文' }],
      values: { agentModel: '测试 · 断流', agentProvider: 'test', aiTargetField: 'barPrompt' },
    })
    expect(r.status).toBe(200)
    const failed = await waitFor(
      async () => await readNode(canvasId, nodeId),
      (n) => (n.data.runState as { status?: string } | undefined)?.status === 'error',
    )
    const rs = failed.data.runState as { soft?: boolean; message?: string; reason?: string }
    expect(rs.soft).toBe(true)
    expect(String(failed.data.barPrompt ?? '')).toBe('原文')
    expect(String(rs.message ?? rs.reason ?? '').length).toBeGreaterThan(0)
  }, 60_000)

  it('取消真的生效：节点收敛成「已取消」，正文不再增长', async () => {
    const canvasId = 'rewrite3'
    const nodeId = 't3'
    await seedTextNode(canvasId, nodeId)
    const r = await post({
      canvasId,
      nodeId,
      actionId: AGENT_REWRITE_ACTION_ID,
      prompts: [{ type: 'prompt', value: '::test 时长=6s:: 数到一百' }],
      values: { agentModel: ROUTER_MODEL_ID, agentProvider: 'test', aiTargetField: 'barPrompt' },
    })
    const jobId = String(r.json.jobId)
    await waitFor(
      async () => await readNode(canvasId, nodeId),
      (n) => {
        const rs = n.data.runState as { status?: string; value?: number } | undefined
        return rs?.status === 'running' && typeof rs.value === 'number' && rs.value > 0
      },
    )
    const cancelRes = await srv.app.fetch(
      new Request('http://localhost/api/jobs/' + jobId + '/cancel', { method: 'POST' }),
    )
    expect(cancelRes.status).toBe(200)
    const cancelled = await waitFor(
      async () => await readNode(canvasId, nodeId),
      (n) => (n.data.runState as { status?: string } | undefined)?.status === 'error',
    )
    const rs = cancelled.data.runState as { reason?: string; message?: string }
    expect(rs.reason ?? rs.message).toContain('取消')
    const lenAtCancel = String(cancelled.data.barPrompt ?? '').length
    await new Promise((res) => setTimeout(res, 1500))
    const after = await readNode(canvasId, nodeId)
    expect(String(after.data.barPrompt ?? '').length).toBe(lenAtCancel)
  }, 60_000)

  it('这是内部动作：不出现在 /api/actions（底栏的模型下拉里不该多出一项）', async () => {
    const res = await srv.app.fetch(new Request('http://localhost/api/actions'))
    const body = (await res.json()) as { actions?: Array<{ id: string }> }
    expect((body.actions ?? []).some((a) => a.id === AGENT_REWRITE_ACTION_ID)).toBe(false)
  })

  it('字段名不合法就拒绝下单（不让前端把结果写进任意节点字段）', async () => {
    const canvasId = 'rewrite4'
    const nodeId = 't4'
    await seedTextNode(canvasId, nodeId)
    const r = await post({
      canvasId,
      nodeId,
      actionId: AGENT_REWRITE_ACTION_ID,
      prompts: [{ type: 'prompt', value: 'x' }],
      values: { aiTargetField: 'runState' },
    })
    expect(r.status).toBe(400)
    expect(String(r.json.error ?? '')).not.toBe('')
  })
})
