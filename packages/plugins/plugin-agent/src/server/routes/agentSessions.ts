/**
 * agentSessions 路由 —— 某个画布下的会话与对话流（含审批的推与解）。
 *
 * 与 agent.ts（全局配置）分开住的原因就是「归属不同」：这份 URL 里带着 canvasId。
 *
 * 流式为什么用 SSE：与 /api/kv/events 同一条理由 —— 数据天生单向（服务器推、浏览器收），
 * 而用户的下一条消息本来就有现成的 POST。用 WebSocket 只会多背一套重连与粘包。
 *
 * 审批为什么也在同一条流上：同意/拒绝这两个动作是**服务器**在等（approve 回调），
 * 所以卡片只能由服务器推给界面、再由界面 POST 回来解开。
 */
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { AgentSessionStore, QueueItem } from '../agent/sessionStore.js'
import { dedupeSegments } from '../agent/sessionStore.js'
import type { AgentRuntime } from '../agent/runtime.js'
import type { SessionHub } from '../agent/sessionHub.js'
import type { AgentConfigService } from '../agent/config.js'
import type { BranchStore } from '../agent/branchStore.js'
import { seedForkTrace } from '../agent/traceFork.js'
import { safeJson } from './agent.js'
import { parseApprovalDecision } from '../agent/approvalInput.js'
import { readGoalState } from '../agent/goalState.js'
import { agentRoot, canvasSessionFile, sessionScratchpadPath } from '../agent/agentPaths.js'
import type { AgentPreTurn, GoalRuntimePort } from './agentSessionsShared.js'
import { guardParams as guardParamsFn, readPrefs as readPrefsFn } from './agentSessionsShared.js'
import { registerMessageRoute } from './agentSessionsMessages.js'

export type { AgentPreTurn, GoalRuntimePort } from './agentSessionsShared.js'

export function agentSessionRoutes(
  store: AgentSessionStore,
  runtime: AgentRuntime,
  config: AgentConfigService,
  branches?: BranchStore,
  preTurn?: AgentPreTurn,
  hub?: SessionHub,
  /**
   * 队列发生变化时的回调（加/删/改/暂停/引导）。
   *
   * 为什么用回调而不是直接调调度器：这条路由不该认识"队列调度"——
   * 它只管把用户的操作落盘，谁在队列变化后决定发下一条由宿主（server.ts）注入。
   * 与 preTurn 同一套注入风格。
   */
  onQueueChanged?: (canvasId: string, sessionId: string) => void,
  /** 会话被删除（宿主借此清调度器的内存表：inflight / hadPending / lastFailureAt） */
  onSessionDeleted?: (canvasId: string, sessionId: string) => void,
  /** 目标运行时（不注入 = 目标端点回 503；单测与老宿主不受影响） */
  goalRuntime?: GoalRuntimePort,
): Hono {
  const app = new Hono()

  /**
   * 目标参考图的落盘上限（与界面 pickImages 的 4 张 × 4MB 同口径）。
   *
   * 为什么在路由层再设一道：图是 data URL，直接写进**会话文件**；而会话文件每次转录写入
   * 都是「整体读 → 改 → 整体写」——无上限时一次请求就能把文件撑大，之后每轮对话都在搬它。
   * 单张按 base64 后约 1.37 倍估算：4MB 原图 ≈ 5.6M 字符。
   */
  const MAX_GOAL_IMAGES = 4
  const MAX_GOAL_IMAGE_URL_CHARS = 6 * 1024 * 1024


  const guardParams = guardParamsFn
  const readPrefs = (body: Record<string, unknown> | undefined) => readPrefsFn(config, body)

  app.get('/api/agent/canvases/:canvasId/sessions', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    // 分支关系一起返回（child → parent）：历史列表据此把「一个对话的多个分支」聚成一行
    const parents = branches ? await branches.parentMap(p.canvasId) : {}
    return c.json({ ok: true, sessions: await store.list(p.canvasId), parents })
  })

  app.post('/api/agent/canvases/:canvasId/sessions', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    let body: Record<string, unknown> = {}
    try {
      body = ((await c.req.json()) ?? {}) as Record<string, unknown>
    } catch {
      /* 空 body 是允许的：新建一个默认会话 */
    }
    const title = typeof body.title === 'string' ? body.title : undefined
    try {
      const prefs = await readPrefs(body)
      const r = await runtime.ensureSession(p.canvasId, {
        ...(title ? { title } : {}),
        ...(prefs ? { prefs } : {}),
      })
      const session = await store.get(p.canvasId, r.id)
      return c.json({ ok: true, id: r.id, resumed: r.resumed, session })
    } catch (err) {
      // 最常见的失败是「还没配模型」：这是用户能自己处理的事，回 503 并说清怎么修
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 503)
    }
  })

  app.get('/api/agent/canvases/:canvasId/sessions/:sessionId', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    const session = await store.get(p.canvasId, p.sessionId!)
    if (!session) return c.json({ ok: false, error: '会话不存在' }, 404)
    /**
     * 转录分页（用户口径 2026-10-15）：长对话不要一次全拉。
     * - turnsLimit：只回最后 N 条 turn（一轮 = user+assistant+thinking+tool 好几条，
     *   前端默认传 ~30 条，正好覆盖最后三四轮）。
     * - turnsBefore：从「倒数第 K 条」再往前取 N 条 —— 顶部哨兵进可视区时拉更早历史用。
     * - 切点对齐到用户消息边界（切片的第一条是 user turn）：一条 user 的内容
     *   被切在两页里的话，前端重放会出现孤立的助手占位。
     * 不带参数 = 全量（旧客户端行为不变）。返回带 turnsTotal / turnsHaveBefore。
     */
    const turnsLimit = Math.max(0, Math.floor(Number(c.req.query('turnsLimit') ?? '0')) || 0)
    const turnsBefore = Math.max(0, Math.floor(Number(c.req.query('turnsBefore') ?? '0')) || 0)
    let turns = session.turns
    const turnsTotal = turns.length
    /** 这一页之前还有没有更早的转录（按**实际切点**算，见下面的说明） */
    let haveBefore = false
    if (turnsLimit > 0) {
      const end = Math.max(0, turnsTotal - turnsBefore)
      let start = Math.max(0, end - turnsLimit)
      if (start > 0) {
        /**
         * 切点对齐到 user 边界 —— 但**找不到时必须保留窗口，不能把页切成空的**。
         *
         * 旧写法把 start 一路推到 end：一轮里工具调用可能有几十条，这一页窗口里
         * 一条 user 都没有时，返回**空数组**。前端拿到空批次、条数不变、界面毫无变化
         * —— 用户 2026-11-17 报的「向上滚动查看更早的对话」没反应就是这个。
         * 现在前向找不到 user 就保持窗口起点：从工具 / 助手中间切开不会产生孤立占位，
         * 被跳过的区间会在下一轮（end 更靠前）重新覆盖，不会漏内容。
         */
        let boundary = start
        while (boundary < end && turns[boundary].role !== 'user') boundary += 1
        if (boundary < end) {
          start = boundary
        }
      }
      // 兜底：窗口非空却切出空页时，退回起点，保证这一页一定有内容。
      // 同时把「还有没有更早的」改成按**实际切点**算：旧公式拿 turnsBefore 比，
      // 页首往后对齐时减掉的那几条会被误算成还有更早，前端于是多拉一次。
      haveBefore = start > 0
      turns = turns.slice(start, end)
    }
    const turnsHaveBefore = turnsLimit > 0 ? haveBefore : false
    // 队列 / 目标暂停标记 / 流序号一起给：界面刷新后靠这一条恢复全部状态
    const goal = await readGoalForSession(config, p.sessionId!, store, p.canvasId)
    return c.json({
      ok: true,
      session: turnsLimit > 0 ? { ...session, turns } : session,
      turnsTotal,
      turnsHaveBefore,
      running: runtime.isRunning(p.canvasId, p.sessionId!),
      approvals: runtime.pendingApprovals(p.canvasId, p.sessionId!),
       queue: await store.getQueue(p.canvasId, p.sessionId!),
       ...(session.goalPaused ? { goalPaused: true } : {}),
       ...(goal ? { goal } : {}),
      // 目标参考图（迷你预览用；有目标才带，避免无谓字段）
      ...(goal && session.goalImages?.length ? { goalImages: session.goalImages } : {}),
       ...(hub ? { seq: hub.commitSeq(p.canvasId, p.sessionId!), lastSeq: hub.lastSeq(p.canvasId, p.sessionId!) } : {}),
       // 最近一次上下文用量：界面刷新 / 切会话后靠它把上下文指示器画回来。
       // 注意**不能用内存态**（runtime 那边）：服务重启后内存是空的，而磁盘上这份还在。
       ...(session.lastUsage ? { lastUsage: session.lastUsage } : {}),
      // 最近一次发送失败的提示（刷新后错误条据此还原；用户口径 2026-10-16）
      ...(session.lastError ? { lastError: session.lastError } : {}),
    })
  })

  app.patch('/api/agent/canvases/:canvasId/sessions/:sessionId', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    const body = await safeJson(c)
    if (!body || typeof body.title !== 'string' || !body.title.trim()) {
      return c.json({ ok: false, error: '需要 title' }, 400)
    }
    const done = await store.rename(p.canvasId, p.sessionId!, body.title.trim())
    if (!done) return c.json({ ok: false, error: '会话不存在' }, 404)
    return c.json({ ok: true })
  })

  /**
   * 记录/清除最近一次发送失败的提示（用户口径 2026-10-16：刷新后错误信息看不到）。
   * message 为空串 = 清除（新一轮开始/用户关闭提示时调用）。
   */
  app.post('/api/agent/canvases/:canvasId/sessions/:sessionId/last-error', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    const body = await safeJson(c)
    const message = typeof body?.message === 'string' ? body.message : ''
    await store.setLastError(p.canvasId, p.sessionId!, message || null)
    return c.json({ ok: true })
  })

  /**
   * 当前会话 JSON 的**文件地址**（用户口径 2026-11-17：面板头部要能一键复制）。
   *
   * 为什么由后台给而不是前端拼：数据根是后台的配置（默认 ~/.plume，也可用 -d 改），
   * 前端不知道它；路径规则也只该在 agentPaths 里维护一份。
   * 返回的是这台机器上的绝对路径（与「会话文件在哪」同一真相），前端只负责复制。
   */
  app.get('/api/agent/canvases/:canvasId/sessions/:sessionId/json-path', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    const session = await store.get(p.canvasId, p.sessionId!)
    if (!session) return c.json({ ok: false, error: '会话不存在' }, 404)
    return c.json({ ok: true, path: canvasSessionFile(config.dataDir, p.canvasId, p.sessionId!) })
  })

  app.delete('/api/agent/canvases/:canvasId/sessions/:sessionId', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    // 先放掉内存态（否则那条会话对象会一直挂着、甚至继续跑）
    runtime.forget(p.canvasId, p.sessionId!)
    onSessionDeleted?.(p.canvasId, p.sessionId!)
    const removed = await store.remove(p.canvasId, p.sessionId!)
    // 分支登记表也要清：留着已删会话的引用，界面上会出现「点了没反应」的死分支
    if (removed && branches) await branches.unregister(p.canvasId, p.sessionId!)
    return c.json({ ok: true, removed })
  })

  app.post('/api/agent/canvases/:canvasId/sessions/:sessionId/abort', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    // 托管模式：hub 是"正在跑"的唯一真相，优先中它（runtime 的内存态在托管下不反映这一轮）
    const hitHub = hub?.abort(p.canvasId, p.sessionId!) ?? false
    runtime.abort(p.canvasId, p.sessionId!)
    // 用户口径：终止 = 停当前轮 + **自动暂停队列**（避免下一条立刻顶上，看起来像"没停住"）
    await store.updateQueue(p.canvasId, p.sessionId!, (q) => ({ ...q, paused: true }))
    return c.json({ ok: true, hub: hitHub })
  })

  /**
   * 接回正在跑的一轮（托管模式的重连端点，设计 §3.2 第 3 点）。
   *
   * 刷新后的流程：先 GET 会话拿转录（历史消息），再开这条流 —— since 传
   * "转录里已经有的最后一条对应的事件序号"（一般是 hub.commitSeq，见 GET 会话返回体），
   * 于是回放的就是「还没落转录的那部分」：正在写的半段文字、跑着的工具。
   *
   * gapDetected 为真 = since 太旧、中间被缓冲裁剪了 —— 前端应当重拉一次会话转录再续。
   */
  app.get('/api/agent/canvases/:canvasId/sessions/:sessionId/stream', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    if (!hub) return c.json({ ok: false, error: '托管未启用' }, 503)
    const since = Number(c.req.query('since') ?? 0) || 0
    /**
     * follow=1：**常驻订阅**（不因为"当前没在跑"就关流）。
     *
     * 会话页开着时用这个：后台空闲时队列可能**自动起一轮**，那时页面必须已经连着，
     * 才能收到 run_state / queue 事件（用户实测："任务结束但队列没反应"）。
     * 不传 follow 时保持原语义（跑到结束就关），单次重连用。
     */
    const follow = c.req.query('follow') === '1'
    return streamSSE(c, async (stream) => {
      const { gapDetected, droppedSeq, unsubscribe } = hub.subscribe(
        p.canvasId,
        p.sessionId!,
        since,
        (item) => {
          // 带 `id: <seq>`：客户端据此推进自己的重连水位（见按帧解析的 consumeSse）。
          // 没有它，客户端重连时只能拿一个**很旧**的水位，缓冲里已应用过的事件会被重放
          // （重复的助手正文 / 工具卡片 —— 真机可复现）。
          void stream.writeSSE({ id: String(item.seq), data: JSON.stringify(item.ev) })
        },
      )
      if (gapDetected) {
        await stream.writeSSE({
          data: JSON.stringify({ type: 'stream_gap', droppedSeq }),
        })
      }
      stream.onAbort(() => unsubscribe())
      if (follow) {
        // 常驻：挂到客户端主动断开为止（页面关掉 / 换会话）
        await new Promise<void>((resolve) => {
          stream.onAbort(() => resolve())
        })
        unsubscribe()
        return
      }
      // 挂住：正在跑就等它结束；没在跑（例如刚刷新完这一轮刚好结束）也短暂挂一下，
      // 让前端能收到"这一轮已结束"的状态。空闲满 1 秒即关，不长期占着连接。
      await new Promise<void>((resolve) => {
        let idle = 0
        const tick = setInterval(() => {
          if (hub.isRunning(p.canvasId, p.sessionId!)) {
            idle = 0
            return
          }
          idle += 1
          if (idle >= 8) {
            clearInterval(tick)
            resolve()
          }
        }, 120)
        stream.onAbort(() => {
          clearInterval(tick)
          resolve()
        })
      })
      unsubscribe()
    })
  })

  /** 会话的队列（界面刷新后恢复输入框上方那个列表） */
  app.get('/api/agent/canvases/:canvasId/sessions/:sessionId/queue', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    return c.json({ ok: true, queue: await store.getQueue(p.canvasId, p.sessionId!) })
  })

  /** 改队列：add / update / remove / close / cancel-edit / pause / resume（设计 §3.3） */
  app.post('/api/agent/canvases/:canvasId/sessions/:sessionId/queue', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const op = String(body.op ?? '')
    const itemId = typeof body.itemId === 'string' ? body.itemId : ''
    const text = typeof body.text === 'string' ? body.text : ''
    const images = Array.isArray(body.images) ? body.images.map(String) : undefined
    // reorder 的载荷是**全量 id 新顺序**（拖拽排序的结果）
    const orderIds = Array.isArray(body.order) ? (body.order as unknown[]).map(String) : []
    // 这些 op 不需要正文（只有 add/update 要）—— 少列一个就会把合法操作挡成 400
    const opsWithoutText = new Set(['remove', 'close', 'cancel-edit', 'edit', 'pause', 'resume', 'reorder'])
    if (!text && !images?.length && !opsWithoutText.has(op)) {
      return c.json({ ok: false, error: '消息不能为空' }, 400)
    }

    const queue = await store.updateQueue(p.canvasId, p.sessionId!, (q) => {
      switch (op) {
        case 'add': {
          const item: QueueItem = {
            id: 'q-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
            text,
            ...(images?.length ? { images } : {}),
            ...(body.goal && typeof body.goal === 'object'
              ? {
                  goal: {
                    objective: String((body.goal as Record<string, unknown>).objective ?? text),
                    budget: Number((body.goal as Record<string, unknown>).budget ?? -1) || -1,
                  },
                }
              : {}),
            state: 'queued',
            createdAt: Date.now(),
          }
          return { ...q, items: [...q.items, item] }
        }
        case 'update':
          // 原位替换（位置不变 —— 用户口径 G3）。images 的语义：
          // 显式传来（含空数组）= 用它替换；没传 = 保留原图。
          // 为什么要区分：界面上"删掉所有图只留文字"是合法编辑，但"没碰图"不该意外清空。
          return {
            ...q,
            items: q.items.map((it) =>
              it.id === itemId
                ? {
                    ...it,
                    text,
                    ...(Array.isArray(body.images) ? { images: images?.length ? images : undefined } : {}),
                    state: 'queued',
                  }
                : it,
            ),
          }
        case 'cancel-edit':
          // 不传 itemId = **清掉这条会话里所有 editing**（"放弃全部编辑"）。
          //
          // 为什么需要它（代码审查发现的洞）：`editing` 会**阻塞队列**（调度器只放行非
          // editing 的队头），而编辑态有一部分是发起编辑的**那个客户端**记的（界面本地
          // editingItems）。用户编辑到一半切走会话 / 关掉面板 / 刷新，服务端这条 editing
          // 就没人再取消它 —— 等它排到队头，队列就**永久卡住**、界面上连取消按钮都没有。
          // 所以切会话时由界面调一次「清空 editing」把它兜回来。
          if (!itemId) return { ...q, items: q.items.map((it) => (it.state === 'editing' ? { ...it, state: 'queued' } : it)) }
          return { ...q, items: q.items.map((it) => (it.id === itemId ? { ...it, state: 'queued' } : it)) }
        case 'edit':
          // 开始编辑某条：**只改状态**（内容不动）—— 队头变 editing 后调度器就停在那里等用户
          // 发送（设计 §3.3.4 的"编辑阻塞"）。改完由 update（原位替换 + 回 queued）接手。
          return {
            ...q,
            items: q.items.map((it) => (it.id === itemId ? { ...it, state: 'editing' as const } : it)),
          }
        case 'remove':
        case 'close':
          return { ...q, items: q.items.filter((it) => it.id !== itemId) }
        case 'reorder': {
          // 拖拽排序（用户口径 2026-10-16：队列行左侧把手可上下拖动）。
          // **sending / sent 条目不参与**：它们"已经在路上"，位置由调度器钉住 ——
          // 前端传来的是全部 id 的新顺序，这里把不可动的条目放回**原索引位**，
          // 其余可拖条目按新顺序填进剩下的空位。这样多端并发（一条正在发、另一端在拖）
          // 也不会把发送中的挤乱。id 列表与现状对不上（漏了/多了）就放弃这次排序。
          const byId = new Map(q.items.map((it) => [it.id, it]))
          if (orderIds.length !== q.items.length || orderIds.some((id) => !byId.has(id))) return q
          const movable = orderIds
            .map((id) => byId.get(id)!)
            .filter((it) => it.state === 'queued' || it.state === 'editing')
          const out: typeof q.items = []
          let m = 0
          for (const original of q.items) {
            if (original.state === 'sending' || original.state === 'sent') {
              out.push(original)
            } else {
              out.push(movable[m++]!)
            }
          }
          return { ...q, items: out }
        }
        case 'pause':
          return { ...q, paused: true }
        case 'resume':
          return { ...q, paused: false }
        default:
          return null
      }
    })
    if (queue === null) return c.json({ ok: false, error: '未知操作: ' + op }, 400)
    // 广播给所有订阅者（多标签页同步 + 界面刷新列表）
    hub?.append(p.canvasId, p.sessionId!, { type: 'queue', queue })
    // 队列变更后给调度器一个"看看能不能发"的机会（阶段 2.3 接线；这里先留钩子）
    onQueueChanged?.(p.canvasId, p.sessionId!)
    return c.json({ ok: true, queue })
  })

  /**
   * 引导（插队）：把队列里某一条经 steer 送进**正在跑**的那一轮（设计 §3.3.3）。
   *
   * 三种情况都在这里裁决（界面无需知道细节）：
   * - 正在跑 ⇒ steer 进当前轮；从队列移除 + 落转录（带 steered 标记）；
   * - 刚好跑完（steer 返回 false）⇒ 什么也不做：条目留在队列里，由调度器按序发出
   *   （**不丢、不重复** —— steer 失败不删条目是关键）；
   * - 根本没在跑 ⇒ 退回 false 并把条目留在队列（调度器会立刻发它）。
   */
  app.post('/api/agent/canvases/:canvasId/sessions/:sessionId/queue/:itemId/steer', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    const itemId = c.req.param('itemId') ?? ''
    if (!runtime.isSteerable(p.canvasId, p.sessionId!)) {
      // 没在跑：留在队列，让调度器发（界面看到的就是"排到队首、正常发出"）
      onQueueChanged?.(p.canvasId, p.sessionId!)
      return c.json({ ok: true, steered: false, reason: 'idle' })
    }
    let item: QueueItem | undefined
    await store.updateQueue(p.canvasId, p.sessionId!, (q) => {
      item = q.items.find((it) => it.id === itemId)
      return q // 先读不改；真正删除在 steer 成功后
    })
    if (!item) return c.json({ ok: false, error: '这条排队消息不存在' }, 404)
    /**
     * steer 成功：条目置 **sending** 留在队列里（用户口径 2026-10-16：「发送中显示队列」
     * 开启时要能看到「发送中」状态；消息真的进入对话 —— user_message 事件到达 ——
     * 前端按指纹从队列删掉，气泡替换出现。轮末 settleAsync 的对账也会按转录
     * "已送达 → sent → 清除"兜底收尾，两条路都收得干净）。
     *
     * 顺序至关重要：**先置 sending 并广播，再执行 steer** —— steerInto 内部会广播
     * user_message，前端收到事件的同一拍要按指纹从队列删条目；若此刻条目还不是
     * sending，指纹匹配（只认 sending）不会命中，「发送中」行就永远挂着（真机复现）。
     */
    const marked = await store.updateQueue(p.canvasId, p.sessionId!, (q) => ({
      ...q,
      items: q.items.map((it) =>
        it.id === itemId ? { ...it, state: 'sending' as const, sentAt: Date.now() } : it,
      ),
    }))
    if (marked) hub?.append(p.canvasId, p.sessionId!, { type: 'queue', queue: marked })
    const steered = await runtime.steerInto(p.canvasId, p.sessionId!, item.text, item.images)
    if (!steered) {
      // 轮刚好结束：sending 退回 queued（条目原样留在队列，调度器接手）
      const back = await store.updateQueue(p.canvasId, p.sessionId!, (q) => ({
        ...q,
        items: q.items.map((it) => (it.id === itemId ? { ...it, state: 'queued' as const } : it)),
      }))
      if (back) hub?.append(p.canvasId, p.sessionId!, { type: 'queue', queue: back })
      onQueueChanged?.(p.canvasId, p.sessionId!)
      return c.json({ ok: true, steered: false, reason: 'finished' })
    }
    onQueueChanged?.(p.canvasId, p.sessionId!)
    return c.json({ ok: true, steered: true })
  })

  /**
   * 目标操作（设计 §3.4.3 / §3.4.4）：
   * - `update`：改预算（总预算 / 再跑多少）或目标内容 —— **下一轮生效**（插件每轮重读文件）；
   * - `pause`：把 GOAL.json 挪走（官方自动连播在当前轮结束时自然停住）；
   * - `resume`：放回 + 清暂停标记 + 踢一脚（宿主执行官方 stop.mjs 拿 continue 文本起下一轮）。
   *
   * 依赖注入的 goalRuntime（server.ts 提供）；没注入时回 503（目标功能未启用）。
   */
  app.post('/api/agent/canvases/:canvasId/sessions/:sessionId/goal', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    if (!goalRuntime) return c.json({ ok: false, error: '目标功能未启用' }, 503)
    const body = await safeJson(c)
    const op = String(body?.op ?? '')
    try {
      if (op === 'update') {
        const patchBody: { objective?: string; budget?: number; deltaBudget?: number; tokensUsed?: number } = {}
        if (typeof body?.objective === 'string' && body.objective.trim()) patchBody.objective = body.objective.trim()
        if (typeof body?.budget === 'number' && Number.isFinite(body.budget)) patchBody.budget = body.budget
        // 「已用」也允许改（运行中 已用/总预算 左右各自可点着改，用户口径 2026-10-09）
        if (typeof body?.tokensUsed === 'number' && Number.isFinite(body.tokensUsed)) patchBody.tokensUsed = body.tokensUsed
        if (typeof body?.deltaBudget === 'number' && Number.isFinite(body.deltaBudget)) {
          patchBody.deltaBudget = body.deltaBudget
        }
        const goal = await goalRuntime.updateGoal(p.canvasId, p.sessionId!, patchBody)
        if (!goal) return c.json({ ok: false, error: '这条会话没有进行中的目标' }, 404)
        hub?.append(p.canvasId, p.sessionId!, { type: 'goal_state', goal })
        return c.json({ ok: true, goal })
      }
      if (op === 'pause') {
        await goalRuntime.pauseGoal(p.canvasId, p.sessionId!)
        return c.json({ ok: true, paused: true })
      }
      if (op === 'resume') {
        const r = await goalRuntime.resumeGoal(p.canvasId, p.sessionId!)
        return c.json({ ok: true, paused: false, started: r.started })
      }
      if (op === 'end') {
        const removed = await goalRuntime.endGoal(p.canvasId, p.sessionId!)
        return c.json({ ok: true, ended: true, removed })
      }
      return c.json({ ok: false, error: '未知操作: ' + op }, 400)
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  /**
   * 写当前目标的参考图（用户口径 2026-10-09：目标行也要迷你图预览）。
   * 放宿主记录（sessionStore.goalImages）—— GOAL.json 是 goal 插件的协议，不塞私有字段。
   * 目标已结束时也允许清空（配合「结束目标」把图一起收掉）。
   */
  app.post('/api/agent/canvases/:canvasId/sessions/:sessionId/goal-images', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    const body = await safeJson(c)
    const raw = Array.isArray(body?.images) ? (body!.images as unknown[]).map(String).filter(Boolean) : []
    /**
     * 上限（与界面的 4 张 / 单张 4MB 同口径）：这些是 data URL，直接落进**会话文件**，
     * 而会话文件每次转录写入都要整体读 + 整体写 —— 不设限的话，一次请求就能把文件撑到
     * 几十 MB，之后每一轮对话都在重复搬它（写入变慢、索引变大）。
     * 超限截断而不是报错：界面永远发不出超限的量，真超了多半是调用方写错，
     * 截断比让"写目标参考图"整个失败更不打扰用户（图本身是可选装饰）。
     */
    const images = raw.slice(0, MAX_GOAL_IMAGES).filter((u) => u.length <= MAX_GOAL_IMAGE_URL_CHARS)
    await store.setGoalImages(p.canvasId, p.sessionId!, images)
    return c.json({ ok: true })
  })

  /**
   * 分支（fork）：编辑某条旧消息重发 = 以它**上面的内容**为历史开一条新会话。
   *
   * body: { afterText: 被编辑的那条用户消息文本 }。后端拷贝它之前的回合到新会话、
   * 登记兄弟分支；前端拿到新 id 后走正常 sendMessage（SDK resume 语义按转录继续）。
   */
  app.post('/api/agent/canvases/:canvasId/sessions/:sessionId/fork', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    let body: Record<string, unknown> = {}
    try {
      body = ((await c.req.json()) ?? {}) as Record<string, unknown>
    } catch {
      /* body 解析失败按空处理，下面统一报 400 */
    }
    const afterText = typeof body.afterText === 'string' ? body.afterText : ''
    if (!afterText.trim()) return c.json({ ok: false, error: '需要 afterText（被编辑的那条消息文本）' }, 400)
    /**
     * 被编辑那条用户消息的时间戳（可选）。同一句话在会话里出现两次时，
     * 光靠 afterText 只能定位到最后一条 —— 用户 2026-12-01 报的就是这个：
     * 两个对话都发过「123」，编辑第 1 个却被做成了第 2 个的分支。
     */
    const afterTs = typeof body.afterTs === 'number' && Number.isFinite(body.afterTs) ? body.afterTs : undefined
    if (!branches) return c.json({ ok: false, error: '分支功能未启用' }, 503)
    try {
      const fork = await store.forkFrom(p.canvasId, p.sessionId!, afterText, afterTs)
      // SDK 的 resume 读的是它自己的 Trace（不是上面的转录）：不种文件，下一句必抛
      // 「Session does not exist」。种失败要回滚转录，别留下「看得见却续不上」的半截分支。
      let parentRecord: Awaited<ReturnType<typeof store.get>> | undefined
      try {
        parentRecord = await store.get(p.canvasId, p.sessionId!)
        await seedForkTrace(config.dataDir, {
          parentSessionId: p.sessionId!,
          forkSessionId: fork.sessionId,
          canvasId: p.canvasId,
          turns: (await store.get(p.canvasId, fork.sessionId))?.turns ?? [],
          ...(parentRecord ? { provider: parentRecord.provider, modelId: parentRecord.modelId } : {}),
          ...(parentRecord?.agentId ? { agentId: parentRecord.agentId } : {}),
        })
      } catch (err) {
        await store.remove(p.canvasId, fork.sessionId).catch(() => undefined)
        throw new Error(
          '分支 Trace 种子写入失败（已回滚转录）: ' + (err instanceof Error ? err.message : String(err)),
        )
      }
      await branches.register(p.canvasId, p.sessionId!, fork.point, fork.sessionId)
      // 标题一并返回：后端起的名（带「· 分支:」标记）是唯一真相，前端不再自造一套
      const created = await store.get(p.canvasId, fork.sessionId)
      return c.json({
        ok: true,
        sessionId: fork.sessionId,
        parentId: fork.parentId,
        copied: fork.copied,
        ...(created ? { title: created.title } : {}),
      })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  /**
   * 切换模型：把当前对话**整体接到一条新会话**上，模型换成新的。
   *
   * 为什么必须是新会话（SDK 侧的事实，用户已确认）：模型在会话创建时钉死（session_meta 里），
   * 之后改不了 —— 所以"切模型"在 SDK 眼里就是"开一条新对话"。
   *
   * 但我们不想让用户丢掉上下文，于是把整段转录拷过去（branchFromEnd，分叉点记在末尾），
   * 再补一条模型分段（"从这里起换成 X"）。界面上渲染成一条分割线 —— 与"编辑重发"
   * 出来的分支是同一套机制（同一个 branches.json 登记表 + 分页器）。
   */
  app.post('/api/agent/canvases/:canvasId/sessions/:sessionId/switch-model', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    const body = await safeJson(c)
    const provider = typeof body?.provider === 'string' ? body.provider : ''
    const modelId = typeof body?.modelId === 'string' ? body.modelId : ''
    if (!provider || !modelId) return c.json({ ok: false, error: '需要 provider 与 modelId（成对给出）' }, 400)
    if (runtime.isRunning(p.canvasId, p.sessionId!)) {
      return c.json({ ok: false, error: '这一轮还在跑，等它结束再切换模型' }, 409)
    }
    // 压缩进行中也不能切：切模型要开新会话 + 种 Trace，与压缩写同一份上下文会互相踩
    if (runtime.isCompactActive(p.canvasId, p.sessionId!)) {
      return c.json({ ok: false, error: '正在压缩上下文，等它结束再切换模型' }, 409)
    }
    if (!branches) return c.json({ ok: false, error: '分支功能未启用' }, 503)
    try {
      const parent = await store.get(p.canvasId, p.sessionId!)
      if (!parent) return c.json({ ok: false, error: '会话不存在' }, 404)
      // 已经是这个模型：不折腾（否则每点一次都长一条新会话）
      if (parent.provider === provider && parent.modelId === modelId) {
        return c.json({ ok: true, sessionId: p.sessionId!, unchanged: true })
      }
      // 新会话的历史 = 父的全部回合；分段 = 父的旧分段 + 这新的一段
      const userCount = parent.turns.filter((t) => t.role === 'user').length
      const segments = [
        ...(parent.modelSegments ?? []),
        { fromUser: userCount, provider, modelId },
      ]
      // 第一段的模型：父会话若没有分段记录，就用父当前的模型补一段（否则第一段没有标签）。
      // dedupeSegments 折掉同起点的重复（同一位置连切两次模型时，只留最后一次的选择）。
      const seeded = parent.modelSegments?.length
        ? segments
        : [{ fromUser: 0, provider: parent.provider, modelId: parent.modelId }, ...segments]
      const finalSegments = dedupeSegments(seeded)
      const branched = await store.branchFromEnd(p.canvasId, p.sessionId!, {
        title: parent.title,
        provider,
        modelId,
        modelSegments: finalSegments,
      })
      // SDK 侧：种一份 Trace（resume 才认这条会话）——与 fork 同一套，失败要回滚
      try {
        const created = await store.get(p.canvasId, branched.sessionId)
        await seedForkTrace(config.dataDir, {
          parentSessionId: p.sessionId!,
          forkSessionId: branched.sessionId,
          canvasId: p.canvasId,
          turns: created?.turns ?? [],
          provider,
          modelId,
          ...(created?.agentId ? { agentId: created.agentId } : {}),
        })
      } catch (err) {
        await store.remove(p.canvasId, branched.sessionId).catch(() => undefined)
        throw new Error(
          '切换模型的 Trace 种子写入失败（已回滚）: ' + (err instanceof Error ? err.message : String(err)),
        )
      }
      /**
       * 切模型**接管当前分支**，不新增版本（用户 2026-11-14 口径）。
       *
       * 以前这里无条件 register：于是一条对话里既有点「编辑」留下的分支点、
       * 又有每次切模型在末尾留下的分支点，两组分页器叠在同一栏（用户截图）。
       * 现在的规则：新会话顶替当前会话在原分支里的位置 ——
       *   · 当前会话是某个分叉位置的版本（编辑出来的分支）→ 原地替换那个位置；
       *   · 当前会话自己就是链头 / 根（没有任何分叉点涉及它）→ 只留一条接力关系，
       *     不登记分叉点，于是界面上根本不会多出分页器；
       *   · 当前会话下面还有别人分出来的分叉点（它是父）→ 把那一条的父改成新会话，
       *     旧会话随后删除（历史列表与分页器都只看到新的一条）。
       */
      const origin = await branches.pointOf(p.canvasId, p.sessionId!)
      await branches.replaceSession(p.canvasId, p.sessionId!, branched.sessionId)
      if (!origin) await branches.inherit(p.canvasId, branched.sessionId, p.sessionId!)
      /**
       * 旧会话删掉：它是被顶替的那一份内容（转录一模一样，只是模型不同）。
       * 不删的话历史列表会同时出现「旧模型那一版」和新的一版，用户会以为多了一个分支。
       * 失败不影响切模型本身（新会话已经能用了），只是留下一条旧记录。
       */
      await store.remove(p.canvasId, p.sessionId!).catch(() => undefined)
      const created = await store.get(p.canvasId, branched.sessionId)
      return c.json({
        ok: true,
        sessionId: branched.sessionId,
        parentId: branched.parentId,
        copied: branched.copied,
        provider,
        modelId,
        ...(created ? { title: created.title, modelSegments: created.modelSegments ?? [] } : {}),
      })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  /**
   * 分支信息：这条会话的分支点 + **整张画布的分叉点全表**。
   *
   * 为什么给全表而不只给兄弟：分页器需要「父 + 同点全部子会话」的完整视图
   * （前端按当前所在会话计算 1/N 位置），多个分叉点时也能一次取全、不再来回请求。
   */
  app.get('/api/agent/canvases/:canvasId/sessions/:sessionId/branch-info', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    if (!branches) return c.json({ ok: false, error: '分支功能未启用' }, 503)
    const origin = await branches.pointOf(p.canvasId, p.sessionId!)
    const points = await branches.allPoints(p.canvasId)
    // 给每个分叉点算 userOrdinal（该位置之前有几个用户消息，0 基）：
    // 分页器要内联渲染在对应消息的回复块之后（用户口径 2026-10-07），
    // 前端用这个数定位插入点。parent 已删时用任一子会话的前缀算（fork 拷贝保证等价）。
    const withOrdinal = await Promise.all(
      points.map(async (pt) => {
        const m = /^turn:(\d+)$/.exec(pt.point)
        if (!m) return pt
        const n = Number(m[1])
        const parent = await store.get(p.canvasId, pt.parentId)
        const fallback = parent ? undefined : pt.children.length ? await store.get(p.canvasId, pt.children[0]) : undefined
        const rec = parent ?? fallback
        if (!rec) return pt
        const userOrdinal = rec.turns.slice(0, n).filter((t) => t.role === 'user').length
        /**
         * 切模型留下的分支：分叉点正好在父转录**末尾**（这个位置没有用户消息）。
         * 编辑重发永远 fork 在某条用户消息之前，所以这条判据不会误伤真实分支。
         * 交给前端折叠成"覆盖当前分支"（用户 2026-11-14：切模型不该多出一个版本）。
         */
        const tail = n >= rec.turns.length
        /**
         * 幽灵分支：子会话里只有「分叉时拷过去的前缀」，一条自己的新回合都没有。
         *
         * 来源是旧版「点一下模型就 branchFromEnd」留下的记录（用户 2026-11-14 报的分支乱象）：
         * 它和父会话内容完全一样，却占着一个版本位，分页器就变成两条一模一样的“版本”。
         * 子会话只要真的聊过一句，回合数就会超过前缀长度 n，自动恢复成正常版本。
         */
        const ghosts: string[] = []
        for (const childId of pt.children) {
          const child = await store.get(p.canvasId, childId)
          if (child && child.turns.length <= n) ghosts.push(childId)
        }
        return { ...pt, userOrdinal, ...(ghosts.length ? { ghosts } : {}), ...(tail ? { tail: true } : {}) }
      }),
    )
    return c.json({
      ok: true,
      ...(origin ? { parentSessionId: origin.parentSessionId, point: origin.point } : {}),
      points: withOrdinal,
    })
  })

  /**
   * 让这条会话重连 MCP（用户点「检测」时顺带调）。
   *
   * 背景：SDK 的 MCP 连接**只在每条会话第一次 run 时建立、之后一直复用**。
   * 外部把 MCP 关掉再开，那条旧连接已经废了，SDK 不会自己重连 ——
   * 于是会话卡在「工具被跳过」的状态。这里丢一次会话内存态，
   * 下一句走 resumeSession 重建 Environment，MCP 就重新连上了（转录不丢，在磁盘上）。
   */
  app.post('/api/agent/canvases/:canvasId/sessions/:sessionId/mcp/reconnect', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    const released = runtime.reconnectMcp(p.canvasId, p.sessionId!)
    return c.json({ ok: true, released })
  })

  /**
   * 「压缩」：用户主动把上下文压成摘要（SDK 的 Session.compact，reason=manual）。
   *
   * 为什么给一个**独立的 SSE 流**而不是走 send：压缩不是一轮对话（没有用户消息、
   * 不进转录），但它是长动作、要能看见进度（begin → 摘要 → end）。
   * 所以借与消息流同一套 SSE 形态：事件带 id、前端按 seq 去重 —— 页面订阅的常驻流
   * 同时也收得到（hub.append 广播给所有订阅者），不会出现"只有点按钮的那个标签页看得见"。
   */
  app.post('/api/agent/canvases/:canvasId/sessions/:sessionId/compact', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    if (!hub) {
      // 旧直连模式：没有常驻通道可广播，压完了界面也收不到 —— 如实拒绝，别装作成功。
      return c.json({ ok: false, error: '托管未启用，压缩不可用' }, 503)
    }
    const ac = new AbortController()
    const subscribeSince = hub.lastSeq(p.canvasId, p.sessionId!)
    return streamSSE(c, async (stream) => {
      stream.onAbort(() => ac.abort())
      // 与 messages 路由同款：这个响应只是订阅者，事件由 runtime 产出后进 hub。
      // 起点在**压缩开始之前**取（subscribeSince）：之后 append 的事件都 > 它，一条不漏。
      const { unsubscribe } = hub.subscribe(p.canvasId, p.sessionId!, subscribeSince, (item) => {
        void stream.writeSSE({ id: String(item.seq), data: JSON.stringify(item.ev) })
      })
      try {
        for await (const ev of runtime.compact(p.canvasId, p.sessionId!, ac.signal)) {
          // 只 append 一次，让 hub 广播（订阅者=就是本响应）——不要既 append 又自己写，
          // 那会让同一事件到两次（前端按 seq 去重，重复的那次会被丢掉，但白跑一趟）。
          hub.append(p.canvasId, p.sessionId!, ev)
        }
      } catch (err) {
        hub.append(p.canvasId, p.sessionId!, {
          type: 'error',
          message: err instanceof Error ? err.message : String(err),
        })
      } finally {
        // 一帧收尾：与前端的 SSE 解析口径一致（流结束 = 这次压缩结束）。
        hub.append(p.canvasId, p.sessionId!, { type: 'done' })
        unsubscribe()
      }
    })
  })

  /** 用户点了允许 / 拒绝：解开这一轮挂起的审批 */
  app.post('/api/agent/canvases/:canvasId/sessions/:sessionId/approvals/:approvalId', async (c) => {
    const p = guardParams(c)
    if (!p.ok) return p.res
    const approvalId = c.req.param('approvalId') ?? ''
    const body = await safeJson(c)
    const decision = parseApprovalDecision(body)
    if (!decision) return c.json({ ok: false, error: 'decision 必须是 allow 或 deny' }, 400)
    const editedArguments =
      decision === 'allow' && typeof body?.arguments === 'string' ? body.arguments : undefined
    const ok = runtime.resolveApproval(
      p.canvasId,
      p.sessionId!,
      approvalId,
      decision,
      editedArguments,
    )
    if (!ok) return c.json({ ok: false, error: '这条审批已失效（可能这一轮已经结束）' }, 404)
    return c.json({ ok: true, decision })
  })

  registerMessageRoute(app, {
    store,
    runtime,
    config,
    preTurn,
    hub,
    onQueueChanged,
    goalRuntime,
    guardParams,
    readPrefs,
  })

  return app
}

/**
 * 读这条会话的目标状态（给 GET 会话用）。
 *
 * 为什么放在这个文件里而不是 goal 模块：它只需要"路径 + 读文件"，没有业务；
 * 目标的启动/暂停/恢复那些有业务的部分在 server.ts 注入的 goal 服务里。
 */
async function readGoalForSession(
  config: { dataDir: string },
  sessionId: string,
  store?: { get(canvasId: string, sessionId: string): Promise<{ agentId?: string } | undefined> },
  canvasId = '',
): Promise<unknown | undefined> {
  try {
    /**
     * 必须与「写」（goalRuntime / goal 插件的 `deps.scratchpadOf`）用**同一个根**：
     * `sessionScratchpadPath` 期望的是 **SDK 口径的 root**（= 本仓的 `agentRoot(dataDir)`），
     * 它会自己再拼 `<project>/agents/<agent>/scratchpad/<sid>`。
     *
     * 踩过的坑（真机 2026-10-09）：这里曾传 `config.dataDir`（数据根）——
     * 少了一层 `agent/`，于是 GOAL.json 明明在跑、GET 会话却恒为 `goal: undefined`，
     * 界面刷新后永远看不到目标状态（"目标不生效"的第二个根源）。
     * 与 agentPaths.ts 里那条"双源漂移"的教训同源：路径只认一处口径。
     */
    // 多 Agent：目标文件在**会话自己那套**配置里；没有记录才回落内置默认
    let agentId: string | undefined
    if (store && canvasId) {
      agentId = (await store.get(canvasId, sessionId))?.agentId
    }
    const scratch = sessionScratchpadPath(agentRoot(config.dataDir), sessionId, agentId)
    const state = await readGoalState(scratch)
    return state ?? undefined
  } catch {
    // 路径非法 / 读不了都不该让"打开会话"失败
    return undefined
  }
}
