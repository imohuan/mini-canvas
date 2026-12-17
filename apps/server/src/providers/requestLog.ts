/**
 * provider 的原始 HTTP 调用记录 —— 「每次生成到底发了什么、对方回了什么」。
 *
 * 为什么在宿主里抓，而不是让每个 provider 自己写：provider 跑在 data: URL 里，
 * 拿不到宿主的数据根；而排障最需要的是原始请求体与响应体（含参考素材、错误码、上游任务号），
 * 各写各的格式很容易漏字段。
 *
 * 抓法：宿主把全局 fetch 换成一个审计版，用 AsyncLocalStorage 把当前任务带进去，
 * provider 里所有 fetch(...) 都会经过它，一行 provider 代码都不用改。
 *
 * 落盘：<数据根>/provider-calls/<jobId>.json（一条任务一个文件）。
 * 请求头里的 Authorization / x-api-key 一律打码；体里的 base64 只留摘要。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

/** 一次 HTTP 调用（请求 + 响应） */
export interface ProviderCall {
  seq: number
  at: string
  method: string
  url: string
  requestHeaders?: Record<string, string>
  requestBody?: string
  requestTruncated?: boolean
  status?: number
  responseHeaders?: Record<string, string>
  responseBody?: string
  responseTruncated?: boolean
  durationMs?: number
  error?: string
}

/** 一条任务的完整记录 */
export interface ProviderCallRecord {
  jobId: string
  canvasId: string
  nodeId: string
  actionId: string
  providerId: string
  title?: string
  startedAt: string
  finishedAt?: string
  /** 用户输入：提示词分段 / 可视化参数 / 素材元信息 */
  input?: unknown
  calls: ProviderCall[]
  status?: 'running' | 'done' | 'error'
  error?: string
}

/** 列表项（不带大字段） */
export interface ProviderCallSummary {
  jobId: string
  canvasId: string
  nodeId: string
  actionId: string
  title?: string
  providerId: string
  startedAt: string
  finishedAt?: string
  status?: string
  callCount: number
  error?: string
  hosts: string[]
}

const MAX_BODY_CHARS = 256 * 1024
const MAX_FILE_CHARS = 8 * 1024 * 1024
const MAX_CALLS = 200
/** 只保留最近这么多个任务文件 */
const KEEP_FILES = 500
const SECRET_HEADERS = new Set([
  'authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'cookie',
  'set-cookie',
])

interface Scope {
  record: ProviderCallRecord
  dir: string
  tail: Promise<void>
  dirty: boolean
}

const storage = new AsyncLocalStorage<Scope>()

function shortHash(s: string): string {
  return createHash('sha1').update(s).digest('hex').slice(0, 10)
}

function maskHeader(name: string, value: string): string {
  const k = name.toLowerCase()
  if (!SECRET_HEADERS.has(k)) return value
  if (!value) return ''
  if (value.length <= 10) return value.slice(0, 2) + '…'
  return value.slice(0, 6) + '…' + value.slice(-4) + '（已打码）'
}

/**
 * 把体里的内嵌素材压成摘要：只留「确实带了一张图、什么类型、多少字节」。
 *
 * **不要用正则扫整段大字符串**（用户 2026-12-03 实测的 `Maximum call stack size exceeded`）：
 * 带参考图的编辑请求有十几 MB，`String.prototype.replace` 配带量词分支的正则会在 V8 里
 * 回溯到爆栈；而且它发生在真正的 `fetch` 之前，结果是任务直接失败、请求根本没发出去。
 * 现在改成一次线性扫描（只做下标推进 + 字符码判断），耗时与输入长度成正比。
 */
export function shrinkBody(text: string, limit = MAX_BODY_CHARS): { body: string; truncated: boolean } {
  const out = collapseBareBase64(maskInlineDataUrls(text))
  if (out.length <= limit) return { body: out, truncated: false }
  return {
    body: out.slice(0, limit) + '\n…（已截断，原始长度 ' + out.length + ' 字符）',
    truncated: true,
  }
}

/** 单个 data URL 里最少要多少个 base64 字符才值得折叠（小图标原样留着，方便排查） */
const MIN_INLINE_BASE64 = 200
/** 裸 base64（没有 data: 前缀）的折叠门槛 */
const MIN_BARE_BASE64 = 4096

/** 把 `data:<mime>;base64,<长串>` 换成摘要；线性扫描，不做正则回溯 */
function maskInlineDataUrls(text: string): string {
  const parts: string[] = []
  const n = text.length
  let i = 0
  let plainFrom = 0
  while (i < n) {
    if (text.charCodeAt(i) !== 100 /* d */ || !text.startsWith('data:', i)) {
      i += 1
      continue
    }
    const headerEnd = text.indexOf(',', i)
    // 头太长说明不是我们在找的那种 data URL，跳过这个 i 继续扫
    if (headerEnd < 0 || headerEnd - i > 128) {
      i += 1
      continue
    }
    const header = text.slice(i, headerEnd)
    if (!header.toLowerCase().endsWith(';base64')) {
      i = headerEnd + 1
      continue
    }
    let end = headerEnd + 1
    while (end < n && isBase64Char(text.charCodeAt(end))) end += 1
    const payloadLength = end - headerEnd - 1
    if (payloadLength < MIN_INLINE_BASE64) {
      i = end
      continue
    }
    const mime = header.slice(5, header.length - ';base64'.length)
    parts.push(text.slice(plainFrom, i))
    parts.push(
      'data:' + mime + ';base64,<已省略 ' + Math.round((payloadLength * 3) / 4) + ' 字节，' +
        shortHash(text.slice(headerEnd + 1, end)) + '>',
    )
    plainFrom = end
    i = end
  }
  parts.push(text.slice(plainFrom))
  return parts.join('')
}

/** 第二遍：没有 data: 前缀的裸 base64（表单字段等）也压掉 */
function collapseBareBase64(text: string): string {
  const parts: string[] = []
  const n = text.length
  let i = 0
  let plainFrom = 0
  while (i < n) {
    if (!isBase64Char(text.charCodeAt(i))) {
      i += 1
      continue
    }
    let end = i
    while (end < n && isBase64Char(text.charCodeAt(end))) end += 1
    if (end - i >= MIN_BARE_BASE64) {
      parts.push(text.slice(plainFrom, i))
      parts.push('<base64 省略 ' + (end - i) + ' 字符，' + shortHash(text.slice(i, end)) + '>')
      plainFrom = end
    }
    i = end
  }
  parts.push(text.slice(plainFrom))
  return parts.join('')
}

function isBase64Char(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 43 || // +
    code === 47 || // /
    code === 61 // =
  )
}

/** 请求体可能是 string / FormData / URLSearchParams / Blob / 流，统一成可读文本 */
async function bodyTextOf(body: unknown): Promise<string | undefined> {
  if (body === undefined || body === null) return undefined
  if (typeof body === 'string') return body
  if (body instanceof Uint8Array) return '[二进制 ' + body.byteLength + ' 字节]'
  if (body instanceof ArrayBuffer) return '[二进制 ' + body.byteLength + ' 字节]'
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return body.toString()
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const parts: string[] = []
    for (const [k, v] of body.entries()) {
      if (typeof v === 'string') parts.push(k + '=' + v)
      else parts.push(k + '=[文件 ' + (v as File).name + ' ' + (v as File).size + ' 字节]')
    }
    return '[multipart/form-data] ' + parts.join(' & ')
  }
  if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) return '[流式请求体]'
  try {
    return JSON.stringify(body)
  } catch {
    return String(body)
  }
}

/** 读响应体（读 clone，不影响 provider 消费）；非文本响应只记类型 */
async function readResponseBody(res: Response, limit: number): Promise<{ text: string; truncated: boolean }> {
  const type = (res.headers.get('content-type') || '').toLowerCase()
  if (!type.includes('json') && !type.includes('text')) {
    return { text: '[非文本响应 ' + (type || '未知类型') + ']', truncated: false }
  }
  // 响应特别大（内嵌 base64 的图片）只记头，避免把内存/磁盘撑爆
  const length = Number(res.headers.get('content-length') ?? 0)
  if (Number.isFinite(length) && length > 4 * 1024 * 1024) {
    return { text: '[响应体 ' + length + ' 字节，已省略]', truncated: true }
  }
  const text = await res.clone().text()
  const shrunk = shrinkBody(text, limit)
  return { text: shrunk.body, truncated: shrunk.truncated }
}

/**
 * 这个响应是不是「边生成边吐」的流。
 *
 * ⚠️ **流式响应绝不能读完再返回**（2026-12-18 定位的真 bug）：
 * 包装后的 fetch 原来是 `await readResponseBody(res)` 之后才 `return res`，
 * 而 `readResponseBody` 内部是 `res.clone().text()` —— 对 SSE 来说，
 * 这一等就是**整条流跑完**。调用方拿不到响应头、也拿不到任何一帧，
 * 表现就是用户报的「AI 按钮点了没反应，看不到一个字一个字累加」。
 *
 * 判据只看 content-type：SSE（`text/event-stream`）与 JSON 行流（ndjson / stream+json）。
 * 普通 json/text 响应照旧读完再返回（那种响应本来就是一次性的，等一下没代价）。
 */
function isStreamingResponse(res: Response): boolean {
  const type = (res.headers.get('content-type') || '').toLowerCase()
  return type.includes('event-stream') || type.includes('ndjson') || type.includes('stream+json')
}

/**
 * 流式响应的记录上限。
 *
 * 流式响应不能等读完（那就把它憋住了），所以记录改成「边读边攒，够数就掐」。
 * 两条上限都只是**记录**的上限，不影响调用方拿到的流：
 *   - 总时限：别让一条永不结束的流把读记录的协程挂死；
 *   - 字符数：别把一条超长流整个攒进内存（`shrinkBody` 也会截断，但先攒后截已经晚了）。
 */
const STREAM_RECORD_TIMEOUT_MS = 60_000
const STREAM_RECORD_MAX_CHARS = 1024 * 1024

async function recordStreamBody(res: Response, call: ProviderCall, limit: number): Promise<void> {
  const body = res.body
  if (!body) return
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let overflow = false
  let expired = false
  const cap = Math.min(limit, STREAM_RECORD_MAX_CHARS)
  const deadline = setTimeout(() => {
    expired = true
    void reader.cancel().catch(() => undefined)
  }, STREAM_RECORD_TIMEOUT_MS)
  try {
    for (;;) {
      const step = await reader.read()
      if (step.done) break
      text += decoder.decode(step.value, { stream: true })
      if (text.length > cap) {
        overflow = true
        await reader.cancel().catch(() => undefined)
        break
      }
    }
  } catch {
    /* 流断了（上游断流 / 取消）：记到哪算哪 */
  } finally {
    clearTimeout(deadline)
  }
  const shrunk = shrinkBody(text, limit)
  call.responseBody = shrunk.body
  if (overflow || expired || shrunk.truncated) call.responseTruncated = true
}

async function writeScope(scope: Scope): Promise<void> {
  if (!scope.dirty) return
  scope.dirty = false
  const record = scope.record
  if (record.calls.length > MAX_CALLS) record.calls = record.calls.slice(0, MAX_CALLS)
  const file = path.join(scope.dir, record.jobId + '.json')
  let text = JSON.stringify(record, null, 2)
  if (text.length > MAX_FILE_CHARS) {
    record.calls = record.calls.slice(0, Math.max(1, record.calls.length - 1))
    text = JSON.stringify(record, null, 2)
  }
  try {
    await fs.mkdir(scope.dir, { recursive: true })
    const tmp = file + '.tmp-' + process.pid
    await fs.writeFile(tmp, text, 'utf8')
    await fs.rename(tmp, file)
  } catch (err) {
    console.warn('[provider-calls] 写记录失败（已忽略）：' + file, err)
  }
}

export interface ProviderCallLog {
  dir: string
  newRecord(input: Omit<ProviderCallRecord, 'startedAt' | 'calls'>): ProviderCallRecord
  append(record: ProviderCallRecord, call: ProviderCall): Promise<void>
  finish(record: ProviderCallRecord, status: 'done' | 'error', error?: string): Promise<void>
  /** 把 fn 放进这条任务的记录上下文（provider 里的 fetch 全部记到它下面） */
  run<T>(record: ProviderCallRecord, fn: () => Promise<T>): Promise<T>
  list(limit?: number): Promise<ProviderCallSummary[]>
  read(jobId: string): Promise<ProviderCallRecord | undefined>
}

export function createProviderCallLog(dir: string): ProviderCallLog {
  const scopes = new WeakMap<ProviderCallRecord, Scope>()

  function scopeOf(record: ProviderCallRecord): Scope {
    let s = scopes.get(record)
    if (!s) {
      s = { record, dir, tail: Promise.resolve(), dirty: false }
      scopes.set(record, s)
    }
    return s
  }

  function flush(record: ProviderCallRecord): Promise<void> {
    const s = scopeOf(record)
    s.dirty = true
    s.tail = s.tail.then(() => writeScope(s)).catch(() => undefined)
    return s.tail
  }

  async function prune(): Promise<void> {
    try {
      const names = (await fs.readdir(dir)).filter((n) => n.endsWith('.json'))
      if (names.length <= KEEP_FILES) return
      const stats = await Promise.all(
        names.map(async (n) => ({ n, t: (await fs.stat(path.join(dir, n))).mtimeMs })),
      )
      stats.sort((a, b) => a.t - b.t)
      for (const one of stats.slice(0, stats.length - KEEP_FILES)) {
        await fs.rm(path.join(dir, one.n), { force: true })
      }
    } catch {
      /* 修剪只是清理，失败不影响任务 */
    }
  }

  return {
    dir,
    newRecord(input) {
      const record: ProviderCallRecord = { ...input, startedAt: new Date().toISOString(), calls: [] }
      scopeOf(record)
      return record
    },
    run(record, fn) {
      return storage.run(scopeOf(record), fn)
    },
    async append(record, call) {
      if (record.calls.length >= MAX_CALLS) return
      record.calls.push(call)
      await flush(record)
    },
    async finish(record, status, error) {
      record.status = status
      record.finishedAt = new Date().toISOString()
      if (error) record.error = error
      await flush(record)
      void prune()
    },
    async list(limit = 100) {
      let names: string[]
      try {
        names = await fs.readdir(dir)
      } catch {
        return []
      }
      const metas = await Promise.all(
        names
          .filter((n) => n.endsWith('.json'))
          .map(async (n) => {
            try {
              const st = await fs.stat(path.join(dir, n))
              return { n, t: st.mtimeMs }
            } catch {
              return undefined
            }
          }),
      )
      const sorted = metas.filter((m): m is { n: string; t: number } => !!m).sort((a, b) => b.t - a.t)
      const out: ProviderCallSummary[] = []
      for (const m of sorted.slice(0, limit)) {
        try {
          const r = JSON.parse(await fs.readFile(path.join(dir, m.n), 'utf8')) as ProviderCallRecord
          const hosts = [
            ...new Set(
              r.calls.map((c) => {
                try {
                  return new URL(c.url).host
                } catch {
                  return c.url
                }
              }),
            ),
          ]
          out.push({
            jobId: r.jobId,
            canvasId: r.canvasId,
            nodeId: r.nodeId,
            actionId: r.actionId,
            ...(r.title ? { title: r.title } : {}),
            providerId: r.providerId,
            startedAt: r.startedAt,
            ...(r.finishedAt ? { finishedAt: r.finishedAt } : {}),
            ...(r.status ? { status: r.status } : {}),
            callCount: r.calls.length,
            ...(r.error ? { error: r.error } : {}),
            hosts,
          })
        } catch {
          /* 坏文件跳过 */
        }
      }
      return out
    },
    async read(jobId) {
      if (!/^[A-Za-z0-9_-]+$/.test(jobId)) return undefined
      try {
        const text = await fs.readFile(path.join(dir, jobId + '.json'), 'utf8')
        return JSON.parse(text) as ProviderCallRecord
      } catch {
        return undefined
      }
    },
  }
}

/** 把一条 record 挂进 async 上下文：provider 里的 fetch 全部记到它下面 */
export function runWithProviderCalls<T>(
  log: ProviderCallLog,
  record: ProviderCallRecord,
  fn: () => Promise<T>,
): Promise<T> {
  return log.run(record, fn)
}

/**
 * 装一层 fetch 审计（全局替换；只在宿主进程里装一次）。
 * 返回还原函数（测试 / 关停用）。
 */
export function installFetchRecorder(): () => void {
  const globalAny = globalThis as unknown as {
    fetch: typeof fetch
    __plumeFetchRecorderInstalled?: boolean
  }
  const original = globalAny.fetch.bind(globalThis)
  const wrapped = (async (input: string | URL | Request, init?: RequestInit) => {
    const scope = storage.getStore()
    if (!scope) return original(input, init)
    const started = Date.now()
    const seq = scope.record.calls.length + 1
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = (
      init?.method ??
      (typeof input === 'object' && 'method' in input ? input.method : 'GET') ??
      'GET'
    ).toUpperCase()
    const call: ProviderCall = { seq, at: new Date().toISOString(), method, url }
    try {
      const headerSource =
        init?.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined)
      const headers = new Headers(headerSource as ConstructorParameters<typeof Headers>[0])
      let hasHeaders = false
      const masked: Record<string, string> = {}
      for (const [k, v] of headers.entries()) {
        hasHeaders = true
        masked[k] = maskHeader(k, v)
      }
      if (hasHeaders) call.requestHeaders = masked
      const bodyText = await bodyTextOf(init?.body)
      if (bodyText !== undefined) {
        const shrunk = shrinkBody(bodyText)
        call.requestBody = shrunk.body
        if (shrunk.truncated) call.requestTruncated = true
      }
      const res = await original(input, init)
      call.status = res.status
      const rh: Record<string, string> = {}
      for (const [k, v] of res.headers.entries()) rh[k] = maskHeader(k, v)
      call.responseHeaders = rh
      /**
       * 流式响应（SSE / ndjson）**必须立刻返回**：`readResponseBody` 会 `await res.clone().text()`，
       * 对流来说等于把它憋到结束 —— 调用方一帧都拿不到（用户实测「没有逐字累加」）。
       * 所以流式只把克隆体丢到后台去读，主响应马上交给调用方。
       *
       * 后台那条记录同样要等流结束才落盘：`append` 会写文件，得把 body 带上再写。
       */
      if (isStreamingResponse(res)) {
        const recorded = recordStreamBody(res.clone(), call, MAX_BODY_CHARS)
        scope.tail = scope.tail
          .then(() => recorded)
          .catch(() => undefined)
          .then(() => writeScope(scope))
          .catch(() => undefined)
        return res
      }
      const body = await readResponseBody(res, MAX_BODY_CHARS)
      call.responseBody = body.text
      if (body.truncated) call.responseTruncated = true
      return res
    } catch (err) {
      call.error = err instanceof Error ? err.message : String(err)
      throw err
    } finally {
      call.durationMs = Date.now() - started
      scope.record.calls.push(call)
      scope.dirty = true
      scope.tail = scope.tail.then(() => writeScope(scope)).catch(() => undefined)
    }
  }) as typeof fetch
  globalAny.fetch = wrapped
  globalAny.__plumeFetchRecorderInstalled = true
  return () => {
    globalAny.fetch = original
    delete globalAny.__plumeFetchRecorderInstalled
  }
}
