/**
 * test 模型 —— 本地伪造的「模型端点」+ 自动登记（用户口径 2026-10-09）。
 *
 * 用户原话：
 *   「在模型列表中额外添加一个模型，命名为 test模型。当我请求这个 test模型 时，
 *    不需要真正请求后台，而是随便伪造一些数据返回过来。」
 *   「你这个测试模型，它的响应速度太快了，我一点反应都没有……我希望你的后台能够解析我发送的文本，
 *    比如说我会发送让你这个模型持续跑多久？你给我定一个规则，然后进行解析。
 *    我发送这条消息之后，你就会解析出这次的流需要多久才能完整返回。
 *    而且，我还可以自定义返回结果。」
 *
 * ## 节奏规则（写在消息里，后台解析）
 *
 *   ::test 时长=8s 间隔=120ms 内容=自定义回复::
 *
 * 键名（中英都认，大小写不敏感）：
 *   - 时长 / duration / dur / time —— 整条流跑多久。无单位=秒；支持 ms / s / 秒 / 分 / m / min。
 *   - 间隔 / gap / interval —— 每片之间等多久（默认 120ms）。给了时长就按时长反推间隔，间隔让位。
 *   - 内容 / text / content / reply —— 自定义返回正文（放最后，可含空格）。
 *   - 错误 / error —— 模拟错误（用户口径 2026-10-16）：断流（首帧后断开）、超时（挂住不吐）、
 *     或 3 位 HTTP 状态码（如 400 / 401 / 500，直接回错误体）。例：::test 错误=断流::
 * 其它写法：`::test 8s::`（只给时长）、`::test::`（全默认）。指令会从回显正文里剥掉。
 *
 * ## 为什么做成「假端点」
 * SDK（@prismshadow/penguin-core）不开放注入自定义 LLM，它只按配置里的
 * provider / model_id / base_url / client_type 去请求一个 OpenAI 兼容端点。
 * 所以在**本进程内**挂一个假端点、再登记一个指向它的模型，是唯一无需改 SDK 的接法；
 * 好处是 SDK 的副作用全都照常发生 —— 转录、目标 hook 的 stop.mjs、队列调度、token 记账
 * 走的都是真实链路，只有那一次网络请求被伪造。
 *
 * 路径：POST /api/test-model/v1/chat/completions（标准 OpenAI Chat Completions SSE）。
 *
 * ## 场景模型（用户口径 2026-12-01）
 *
 * 模型列表里不止一个 test 模型：
 *   · `test模型` —— **通用路由模型**：解析输入文本里的场景名（或 `::test …::` 指令）；
 *   · `测试 · 多工具连续执行` / `测试 · 读取图片` / … —— **每个场景一个独立模型**，
 *     名字就是它测的内容，选中即播放（见 testScenarios.ts 的场景表）。
 * 两边共用同一份场景实现，不会出现「换了入口行为就不一样」。
 *
 * 场景脚本必须在**第二轮**收手：SDK 把工具结果回灌后再请求一次模型，
 * 如果每次都重放工具调用就会无限循环；现在检测到 role:'tool' 就只回正文。
 *
 * 所有素材都放固定目录（scenarioDir），不依赖会话 id —— 假端点拿到的只有消息列表。
 */
import { Hono } from "hono"
import { promises as fs } from "node:fs"
import path from "node:path"
import { AGENT_ID, AGENT_PROJECT_ID, agentRoot } from "./agentPaths.js"
import { ROUTER_MODEL_ID, scenarioOfModelId, scenarioOfText, type TestScenario } from "./testScenarios.js"

/** 这个假模型登记的渠道名 */
export const TEST_PROVIDER = "test"
/** 模型 id —— 就是界面上显示的「名字」（前端列表直接显示 modelId） */
export const TEST_MODEL_ID = ROUTER_MODEL_ID
/** 占位密钥：非空即可（SDK / openai 包要求有 apiKey；这个端点不校验它） */
export const TEST_API_KEY = "test-model-local"
/** 默认每片间隔（毫秒）—— 可被指令覆盖；默认值要够慢，让肉眼能看清「一段段吐出来」 */
export const DEFAULT_GAP_MS = 120
/** 一片最多多少字符（决定分片数） */
export const CHUNK_SIZE = 6
/**
 * 场景里「工具正在执行」的可见时长（毫秒）。
 *
 * 用户口径（2026-12-01）：真实的 read_file 只要几毫秒，界面上工具是一瞬间完成的，
 * 转圈 / 加载态根本看不到。这里在**发完工具调用之后**空等这段时间，让
 * 「组内还有工具在跑」有肉眼可见的长度。只影响测试模型，不影响真实对话。
 */
export const SCENARIO_TOOL_DELAY_MS = 1800
/** 单次流的上限（毫秒）—— 防手滑写出 `时长=99999` 把服务占死 */
export const MAX_DURATION_MS = 120_000

/** base_url（不含 chat/completions；openai 包会自己拼上）。origin 形如 http://127.0.0.1:8865 */
export function testModelBaseUrl(origin: string): string {
  return origin.replace(/\/+$/, "") + "/api/test-model/v1"
}

// ============================================================ 指令解析

export interface TestDirective {
  /** 整条流跑多久（毫秒）；null = 没指定 */
  durationMs: number | null
  /** 每片之间等多久（毫秒）；null = 没指定 */
  gapMs: number | null
  /** 自定义返回正文；null = 用默认的「回显」 */
  text: string | null
  /**
   * 模拟错误（用户口径 2026-10-16）：null = 正常返回。
   *  - 'disconnect'：发完首帧直接断流（模拟网络中断 → 前端 "Failed to fetch"）
   *  - 'timeout'：首帧后挂住不吐（模拟请求超时）
   *  - 数字：返回对应 HTTP 状态码（如 400 / 401 / 500）
   */
  error: 'disconnect' | 'timeout' | number | null
}

export interface TestRequestPlan {
  directive: TestDirective
  /** 剥掉指令后的正文（默认回显时用它） */
  cleanText: string
}

/** 时间词 → 毫秒。无单位按秒；ms/s/秒/分/m/min 都认。解析不了返回 null（不瞎猜）。 */
export function parseTimeToken(raw: string): number | null {
  const s = String(raw ?? "").trim().toLowerCase()
  if (!s) return null
  const m = /^(\d+(?:\.\d+)?)\s*(ms|毫秒|s|sec|秒|m|min|分钟|分)?$/.exec(s)
  if (!m) return null
  const n = Number(m[1])
  if (!Number.isFinite(n) || n < 0) return null
  const unit = m[2] ?? "s"
  if (unit === "ms" || unit === "毫秒") return Math.round(n)
  if (unit === "m" || unit === "min" || unit === "分钟" || unit === "分") return Math.round(n * 60_000)
  return Math.round(n * 1000)
}

/** 从 OpenAI 请求体里拿所有 user 消息文本（新→旧） */
function userTexts(body: unknown): string[] {
  const messages = (body as { messages?: unknown } | null)?.messages
  if (!Array.isArray(messages)) return []
  const out: string[] = []
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown; content?: unknown } | null
    if (m?.role !== "user") continue
    if (typeof m.content === "string") out.push(m.content)
    else if (Array.isArray(m.content)) {
      out.push(
        m.content
          .map((part) => {
            const p = part as { type?: unknown; text?: unknown } | null
            return p?.type === "text" && typeof p.text === "string" ? p.text : ""
          })
          .join(" "),
      )
    }
  }
  return out
}

/**
 * 从**消息尾部**往前找「这一轮」的工具结果，判断当前是不是收尾轮。
 *
 * 为什么不能直接看「整段历史里有没有 role:'tool'」（用户口径 2026-12-01 报的 bug）：
 * 同一个会话里第二次发消息时，历史里**一定**已经有上一轮留下的工具结果 ——
 * 只看全局就会把新一轮误判成「已经收过结果」，直接跳去结尾说明，一个工具都不发。
 * 真机现象：第一次正常跑多工具，第二次只回一句「工具执行完了」。
 *
 * 正确判据：从尾部往回扫到**最近一条 user 消息**为止，这之间出现过 tool 结果
 * 才算「本轮已收结果」。新的一轮 = 新的 user 消息之后，那段里还没有 tool。
 */
function hasToolResultThisTurn(body: unknown): boolean {
  const messages = (body as { messages?: unknown } | null)?.messages
  if (!Array.isArray(messages)) return false
  for (let i = messages.length - 1; i >= 0; i--) {
    const role = (messages[i] as { role?: unknown } | null)?.role
    if (role === "user") return false
    if (role === "tool") return true
  }
  return false
}

/**
 * **这一轮**里模型已经发过几轮工具调用（每条 assistant 消息最多算一轮）。
 *
 * 同样只看「最近一条 user 消息之后」：跨轮累计会让第二次对话直接跳到收尾。
 */
function countToolRounds(body: unknown): number {
  const messages = (body as { messages?: unknown } | null)?.messages
  if (!Array.isArray(messages)) return 0
  let count = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const o = messages[i] as { role?: unknown; tool_calls?: unknown } | null
    if (o?.role === "user") break
    if (o?.role === "assistant" && Array.isArray(o.tool_calls) && o.tool_calls.length > 0) count++
  }
  return count
}

/** 把一段 `::test …::` 里的键值对拆出来 */
function parseDirectiveBody(raw: string): TestDirective {
  const directive: TestDirective = { durationMs: null, gapMs: null, text: null, error: null }
  const body = raw.trim()
  // 单值简写：::test 8s::（没有 = 号、也不含「内容」这类键）
  if (body && !body.includes("=")) {
    const t = parseTimeToken(body)
    if (t !== null) directive.durationMs = t
    return directive
  }
  // 「内容=…」会吞掉后面所有字符（含空格），所以先单独切出来
  const textMatch = /(?:内容|text|content|reply)\s*=\s*([\s\S]*)$/.exec(body)
  if (textMatch) directive.text = textMatch[1].trim() || null
  const head = textMatch ? body.slice(0, textMatch.index) : body
  for (const seg of head.split(/[\s,;]+/)) {
    const eq = seg.indexOf("=")
    if (eq < 0) {
      // 裸时间词（前面没写键）：当作时长
      const t = parseTimeToken(seg)
      if (t !== null) directive.durationMs = t
      continue
    }
    const key = seg.slice(0, eq).trim().toLowerCase()
    const val = seg.slice(eq + 1).trim()
    if (key === "时长" || key === "duration" || key === "dur" || key === "time") {
      directive.durationMs = parseTimeToken(val)
    } else if (key === "间隔" || key === "gap" || key === "interval") {
      directive.gapMs = parseTimeToken(val)
    } else if (key === "错误" || key === "error") {
      // 错误模拟（用户口径 2026-10-16）：断流 / 超时 / HTTP 状态码
      const v = val.trim().toLowerCase()
      if (v === "断流" || v === "disconnect") directive.error = "disconnect"
      else if (v === "超时" || v === "timeout") directive.error = "timeout"
      else if (/^\d{3}$/.test(v)) directive.error = Number(v)
    }
  }
  return directive
}

/** 找消息里的 ::test 指令：只认最新一条 user 消息（不跨消息沿用 —— 失败重试会
 * 带着同一条旧指令反复失败并污染后续消息；错误模拟必须一条一清，真机 2026-10-16 教训） */
function extractDirective(body: unknown): { directive: TestDirective; found: boolean } {
  const newest = userTexts(body)[0] ?? ""
  // 同一条 content 可能被 SDK 拼进多条历史 user 文本（数组 content join）——
  // 正则取**最后一个** ::test…:: 段（用户最新意图），而不是第一个。
  const re = /::test\b([\s\S]*?)::/gi
  let m: RegExpExecArray | null = null
  let last: RegExpExecArray | null = null
  while ((m = re.exec(newest)) !== null) last = m
  if (last) return { directive: parseDirectiveBody(last[1] ?? ""), found: true }
  return { directive: { durationMs: null, gapMs: null, text: null, error: null }, found: false }
}

/**
 * 解析一次请求：拿到指令 + 「剥掉指令后的正文」。
 * 回显用 cleanText（否则默认回复里会夹着 `::test …::` 本身）。
 */
export function analyzeTestRequest(body: unknown): TestRequestPlan {
  const texts = userTexts(body)
  const { directive } = extractDirective(body)
  const newest = texts[0] ?? ""
  // 只从**最新那条**里剥；指令可能在更早的一条里（那就不动最新这条的正文）
  const cleanText = newest.replace(/::test\b[\s\S]*?::/i, "").trim()
  return { directive, cleanText }
}

// ============================================================ 回复与节奏

/** 默认回复：回显这一轮的正文（取第一行，避免目标协议全文把回复撑爆） */
function echoReply(cleanText: string): string {
  const firstLine = cleanText.split(/\r?\n/)[0] ?? ""
  const echo = firstLine.length > 160 ? firstLine.slice(0, 160) + "…" : firstLine
  return [
    // 路由模型已改名（用户口径 2026-12-01）：回复抬头不再出现 test 字样
    "【路由 · 本地模拟回复】",
    echo ? "收到：" + echo : "收到：（这一轮没有用户文本）",
    "",
    "以上由本地「路由」模型模拟生成，没有请求任何真实后台。",
  ].join("\n")
}

/** 回复正文：有自定义内容就用它，否则回显 */
export function buildReply(directive: TestDirective, cleanText: string): string {
  if (directive.text) return directive.text
  return echoReply(cleanText)
}

/** 把回复切成小片（模仿真实流式） */
export function sliceReply(text: string, size = CHUNK_SIZE): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out.length ? out : [""]
}

export interface StreamPlan {
  /** 各分片之间的等待（毫秒）；长度 = chunkCount */
  waits: number[]
  /** 每片之后的间隔（归一后的值，纯展示/测试用） */
  gapMs: number
  chunkCount: number
  /** 整条流的时长（毫秒） */
  totalMs: number
}

/**
 * 按指令算出「每片等多久」。
 * - 给了时长：总等待 = 时长，平均分到每片（这样整条流正好跑那么久）；
 * - 只给间隔：每片都等间隔；
 * - 都没给：用默认间隔。
 * 时长上限 MAX_DURATION_MS。
 */
export function planStream(model: string, reply: string, directive: TestDirective): StreamPlan {
  void model
  const chunks = sliceReply(reply)
  const n = chunks.length
  const duration = directive.durationMs !== null ? Math.min(Math.max(0, directive.durationMs), MAX_DURATION_MS) : null
  if (duration !== null) {
    const per = n > 0 ? duration / n : 0
    return { waits: chunks.map(() => per), gapMs: per, chunkCount: n, totalMs: per * n }
  }
  const gap = directive.gapMs !== null ? Math.max(0, directive.gapMs) : DEFAULT_GAP_MS
  return { waits: chunks.map(() => gap), gapMs: gap, chunkCount: n, totalMs: gap * n }
}

// ============================================================ SSE 输出

/** 把一次回复编成一整段 OpenAI 兼容的 SSE 文本（不含等待；等待由路由逐片吐出） */
export function sseFrames(model: string, reply: string): string[] {
  const id = "chatcmpl-test-" + Date.now()
  const created = Math.floor(Date.now() / 1000)
  const frame = (o: unknown): string => "data: " + JSON.stringify(o) + "\n\n"
  const chunk = (delta: unknown, finish: string | null) => ({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })
  const frames: string[] = []
  frames.push(frame(chunk({ role: "assistant", content: "" }, null)))
  for (const piece of sliceReply(reply)) frames.push(frame(chunk({ content: piece }, null)))
  frames.push(frame(chunk({}, "stop")))
  const promptTokens = Math.max(1, Math.round(reply.length / 2))
  const completionTokens = Math.max(1, Math.round(reply.length / 2))
  frames.push(
    frame({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    }),
  )
  frames.push("data: [DONE]\n\n")
  return frames
}

/** 一次性输出（测试 / 不需要拖时间时用） */
export function sseBodyFor(model: string, reply: string): string {
  return sseFrames(model, reply).join("")
}

/** 假的回复（兼容旧签名：不做指令解析，直接回显） */
export function fakeReplyFor(body: unknown): string {
  const { directive, cleanText } = analyzeTestRequest(body)
  return buildReply(directive, cleanText)
}

const sleep = (ms: number): Promise<void> => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve())

/**
 * 并发上限（review 指出的 DoS 面）：端点无鉴权，虽然只绑 127.0.0.1，
 * 但每个请求都会占一个 120s 级别的定时器；不设上限的话脚本一开几十条并发就能把进程拖住。
 * 超限直接 429 —— test 模型本来就是本机调试用的，拒绝比排队诚实。
 */
const MAX_CONCURRENCY = 4
let activeStreams = 0

/** SSE 帧构造（场景脚本用：工具调用 / 文本 / 收尾都按同一种帧发） */
interface FrameCtx {
  frame: (o: unknown) => string
  chunk: (delta: unknown, finish?: string | null) => string
}

function frameContext(model: string): FrameCtx {
  const id = "chatcmpl-test-" + Date.now()
  const created = Math.floor(Date.now() / 1000)
  const frame = (o: unknown): string => "data: " + JSON.stringify(o) + "\n\n"
  const chunk = (delta: unknown, finish: string | null = null): string =>
    frame({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
    })
  return { frame, chunk }
}

/** 收尾帧（stop + usage + [DONE]） */
function tailFrames(model: string, chars = 32): string[] {
  const f = frameContext(model)
  const promptTokens = Math.max(1, Math.round(chars / 2))
  return [
    f.chunk({}, "stop"),
    f.frame({
      id: "chatcmpl-test-" + Date.now(),
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: promptTokens,
        total_tokens: promptTokens * 2,
      },
    }),
    "data: [DONE]\n\n",
  ]
}

/**
 * 一张可直接预览的小图（96×64 PNG 的 base64），图片场景写它、随后 read_file 读它。
 *
 * 早先那张是几乎全透明的浅色图：缩略图其实加载成功了，但深色面板上看着就是空白，
 * 反而像「图片没加载出来」。这里换成有底色 + 色块的图，缩略图一眼就能确认。
 */
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAGAAAABACAYAAADlNHIOAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAF9SURBVHhe7dHBTcNAGEThVEBB1MWRImiUGkA+WIqeQMl41swvPCt9l0jezOrdXt4+virnxh/qbzVAWAOENUBYA4Q1QFgDhDVAWAOENUBYA4Q1QFgDhDVA2NIAzxx+c3XLAiiH316ZHcA5vOuKrAArDu+8mgYIOxxg5eHdV3IowBmH/3EVDRDWAGHjA7y/fo7GvSo5wFmH/7Pjg6fhXpUcYHPG4X/s+OBpuFfVACbuVTWAiXtVDWDiXtWhAJuVh3ff44On4V7V4QCbVYf33uODp+FeVTwA7yQ+eBruVVkBNs7hXT/hg6fhXpUdYKcefv8bPnga7lUtC7B55vCbR/jgabhXtTTAGfjgabhX1QAm7lU1gIl7VQ1g4l5VA5i4V9UAJu5VNYCJe1UNYOJeVQOYuFfVACbuVTWAiXtVDWDiXlUDmLhX1QAm7lU1gIl7VQ1g4l5VA5i4V9UAJu5VNYCJe1UNYOJe1fgA/10DhDVAWAOENUBYA4Q1QFgDhH0D7NcyCtFst8kAAAAASUVORK5CYII="

/**
 * 场景素材目录：`<agentRoot>/<project>/agents/<agent>/scratchpad/_test_scenarios`。
 *
 * 为什么是固定目录而不是按会话：假的模型端点收到的请求里**没有会话 id**
 *（OpenAI 协议只带 messages / tools / model）。固定目录既能在批处理里预先放好素材，
 * 又落在 `/api/agent/file` 的白名单（Agent 数据根）之内，卡片能直接取到缩略图。
 */
export function scenarioDir(dataRoot: string): string {
  return path.join(agentRoot(dataRoot), AGENT_PROJECT_ID, "agents", AGENT_ID, "scratchpad", "_test_scenarios")
}

/** 场景素材文件名（图片场景预先写一张样例图） */
const SAMPLE_IMAGE_NAME = "sample.png"

/** 场景素材目录里的样例图绝对路径（卡片缩略图直接取它） */
export function sampleImagePath(dataRoot: string): string {
  return path.join(scenarioDir(dataRoot), SAMPLE_IMAGE_NAME)
}

/**
 * 准备场景素材（幂等）：素材目录 + 一张样例图 + 一个可读的文本文件 + 一份一行的表。
 *
 * 这些文件是「多工具」与「读取图片」两个场景真实要 read_file 的对象；只有文件真的在，
 * 内置 read_file 才会返回正常结果，卡片才拿得到缩略图。内容全是假的，不含任何用户数据。
 */
export async function ensureScenarioAssets(dataRoot: string): Promise<{ dir: string; image: string }> {
  const dir = scenarioDir(dataRoot)
  await fs.mkdir(dir, { recursive: true })
  const image = path.join(dir, SAMPLE_IMAGE_NAME)
  await fs.writeFile(image, Buffer.from(SAMPLE_PNG_BASE64, "base64"))
  await fs.writeFile(path.join(dir, "notes.md"), "# 测试素材\n\n这里是 test 模型的假文件，用来演示读取类工具。\n", "utf8")
  await fs.writeFile(path.join(dir, "table.txt"), "install   41s\ncompile   38s\nimages    3m 52s\n", "utf8")
  return { dir, image }
}

/** 场景脚本产出：按顺序吐的帧 + 每帧前的等待 */
/**
 * 场景脚本的一步：要么吐一段帧，要么先等一等（模拟工具**执行中**）。
 *
 * 为什么要「空等」而不是随便发一段空文本：工具调用的结果由 SDK 真实执行后补回来，
 * 假端点控制不了它什么时候到。用一段额外的等待把「组内还有工具在跑」的窗口拉长，
 * 才能在界面上稳定看到外层的转圈图标（用户口径 2026-12-01 要复现的正是这个时刻）。
 */
interface ScenarioStep {
  waitMs: number
  /** 要吐的帧；空数组 = 只等、不发 */
  frames: string[]
}

/**
 * 场景脚本产出：按顺序吐的帧 + 每帧前的等待。
 *
 * 工具调用必须**真的能被内置工具执行**（内置只有 read_file / write_file / exec_command /
 * input_command / run_subagent），所以：
 *  - 多工具：三条 `read_file` 读素材目录里现成的文件（只读、不需要审批、很快）；
 *  - 图片：一条 `read_file` 读样例图 —— 卡片要能显示缩略图，靠后台 `/api/agent/file`；
 *  - 失败：一条 `read_file` 读一个不存在的路径（必然失败，且不触发命令审批）；
 *  - 断流：不发工具，首帧后半句就断开。
 */
async function scenarioSteps(
  scenario: TestScenario,
  ctx: FrameCtx,
  opts: { dataRoot?: string },
): Promise<ScenarioStep[]> {
  const steps: ScenarioStep[] = []
  const push = (waitMs: number, frames: string[]): void => {
    if (frames.length) steps.push({ waitMs, frames })
  }
  /** 只等、不发：给「工具正在执行」留出可见的窗口 */
  const hold = (waitMs: number): void => {
    steps.push({ waitMs, frames: [] })
  }
  const text = (s: string): string[] => textFrames(ctx, s)
  const root = opts.dataRoot ?? "."
  const dir = scenarioDir(root).replace(/\\/g, "/")
  // 首帧：role。前端据它立刻知道「流开始」
  push(0, [ctx.chunk({ role: "assistant", content: "" })])
  /**
   * 开场白**紧贴**工具调用发（不插 hold）。
   *
   * 为什么（真机发现的坑）：`turnBlocks` 里「文字」是分界线 —— 工具调用发出后、
   * 再吐一段文字，后面到的工具就被切成**新的一组**。于是三条工具分到「2 + 1」两个组，
   * 「组内还有工具在跑」的状态根本复现不出来。工具场景一律：先一句话，再连着发全部工具。
   */
  push(120, text("收到，开始执行「" + scenario.name + "」。\n\n"))

  if (scenario.key === "multi-tool") {
    await ensureScenarioAssets(root)
    /**
     * 工具本身由 multiToolRound 按轮次发出（这里只准备素材）。
     * 2026-12-01：开头那句之后**保持沉默很久**，让「组内还在跑」有肉眼可见的长度
     * （以前工具几乎瞬间完成，测试不出加载态）。
     */
    return steps
  }

  if (scenario.key === "image-read") {
    await ensureScenarioAssets(root)
    push(150, toolCallFrames(ctx, [
      { id: "call_test_img_read", name: "read_file", args: { file_path: dir + "/sample.png" } },
    ]))
    // 读图本身很快；这段时间是「工具正在执行」的可见窗口（用户口径 2026-12-01）
    hold(SCENARIO_TOOL_DELAY_MS)
    push(150, text("图片读完了：卡片里应显示缩略图，点开能看大图。"))
    return steps
  }

  if (scenario.key === "ask-ui") {
    push(150, toolCallFrames(ctx, [
      {
        id: "call_test_ask",
        name: "mcp__canvas__ask",
        args: {
          title: "确认生成参数",
          description: "选一个比例，再点确认；这张卡用来验证 A2UI 询问。",
          fields: [
            {
              key: "ratio",
              label: "比例",
              type: "grid",
              columns: 3,
              options: [
                { label: "1:1", value: "1:1" },
                { label: "16:9", value: "16:9" },
                { label: "9:16", value: "9:16" },
              ],
            },
            { key: "enhance", label: "提示词增强", type: "boolean", default: false },
          ],
          values: { ratio: "16:9", enhance: false },
          submitLabel: "确认",
          cancelLabel: "取消",
        },
      },
    ]))
    hold(SCENARIO_TOOL_DELAY_MS)
    push(150, text("询问卡已经返回，确认或取消都能继续。"))
    return steps
  }

  if (scenario.key === "render-ui") {
    const html = [
      // 主题色白名单: 这是给模型看的**第三方 HTML 示例内容**（演示 render_ui 能渲染什么），
      // 不是插件自己的界面 —— 示例里的配色必须写死才能自洽（它不跟宿主主题走）。
      '<div style="padding:16px;border-radius:12px;background:#1b1f27;color:#f7f7f7;font:14px/1.6 system-ui">', // 主题色白名单: 给模型看的第三方 HTML 示例内容，不是插件界面
      '<h3 style="margin:0 0 6px;font-size:15px">HTML 观察卡</h3>',
      '<p style="margin:0;color:#aab2c0">这是 render_ui 渲染的第三方单页 HTML，不阻塞 Agent。</p>', // 主题色白名单: 给模型看的第三方 HTML 示例内容，不是插件界面
      '<div style="display:flex;gap:8px;margin-top:12px">',
      '<span style="padding:4px 10px;border-radius:999px;background:#8ab4f8;color:#101318">颜色 A</span>', // 主题色白名单: 给模型看的第三方 HTML 示例内容，不是插件界面
      '<span style="padding:4px 10px;border-radius:999px;background:#f8b48a;color:#101318">颜色 B</span>', // 主题色白名单: 给模型看的第三方 HTML 示例内容，不是插件界面
      '</div>',
      '<img src="https://picsum.photos/300/120" alt="外网图片" style="width:100%;height:120px;object-fit:cover;border-radius:8px;margin-top:12px" />',
      '</div>',
    ].join("")
    push(150, toolCallFrames(ctx, [
      {
        id: "call_test_render_ui",
        name: "mcp__canvas__render_ui",
        args: { title: "HTML 观察卡", html },
      },
    ]))
    hold(SCENARIO_TOOL_DELAY_MS)
    push(150, text("观察卡已经渲染，Agent 继续往下走。"))
    return steps
  }

  if (scenario.key === "generation-approval") {
    push(150, toolCallFrames(ctx, [
      {
        id: "call_test_generation_approval",
        name: "mcp__canvas__generation_create",
        args: {
          canvasId: "test-canvas",
          nodeId: "test-node",
          actionId: "seed-audio-volc:generate",
          prompt: "你好，这是一段测试语音",
          values: {},
        },
      },
    ]))
    hold(SCENARIO_TOOL_DELAY_MS)
    push(150, text("生成审批卡已经返回；确认前不会真正发起生成。"))
    return steps
  }

  if (scenario.key === "tool-failure") {
    /**
     * 失败场景要**真的失败**（用户口径 2026-12-01）：
     * 以前只回一段说明文字、并不真的调工具。这里改成 read_file 一个不存在的路径 ——
     * SDK 会真去读、真报 `File not found`，卡片走失败样式（红标 + Stack Trace）。
     * 选不存在的路径而不是命令，是为了不触发审批弹窗。
     */
    push(150, toolCallFrames(ctx, [
      { id: "call_test_fail", name: "read_file", args: { file_path: dir + "/not-exists.txt" } },
    ]))
    hold(SCENARIO_TOOL_DELAY_MS)
    push(150, text("这是一条失败的工具调用：看红色状态与错误信息。"))
    return steps
  }

  if (scenario.key === "stream-cut") {
    // 只发首帧 + 半句；调用方随后直接 close（模拟网络中断）
    push(120, text("正在回答，然后网络"))
    return steps
  }

  push(150, text("test 场景：" + scenario.name))
  return steps
}

/** 工具调用帧（OpenAI 流式形态：id + function.name + function.arguments 分片） */
function toolCallFrames(
  ctx: FrameCtx,
  calls: Array<{ id: string; name: string; args: Record<string, unknown>; description?: string }>,
): string[] {
  const out: string[] = []
  calls.forEach((call, i) => {
    out.push(
      ctx.chunk({
        tool_calls: [
          {
            index: i,
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          },
        ],
      }),
    )
  })
  return out
}

/** 一段正文，按小片吐（模拟流式） */
function textFrames(ctx: FrameCtx, text: string): string[] {
  return sliceReply(text).map((piece) => ctx.chunk({ content: piece }))
}

/**
 * 多工具场景的第 N 轮：一次请求只发**一条**工具。
 *
 * 为什么一轮只发一条（真机发现的坑）：一次请求里发三条 tool_calls，SDK 会把三条**并发执行完**
 * 再一起回灌 —— 界面上三条同时从「转圈」变成「对勾」，「组内逐条出结果」的窗口看不到。
 * 改成每轮一条后，第二轮请求发生时第一条已有结果、后两条还在跑，正是要复现的状态。
 *
 * 返回 null = 这一轮不需要覆盖（走通用的场景脚本，也就是收尾那一轮）。
 */
function multiToolRound(ctx: FrameCtx, dir: string, round: number): ScenarioStep[] | null {
  if (round > 0) return null
  /**
   * 一次请求发**三条** tool_calls：SDK 会把它们并行执行，界面上三条同时出现，
   * 随后按完成顺序逐条变成对勾 —— 正是要复现的「组内还有工具在跑」。
   * 只发一轮，结果回灌后再来的请求走收尾分支，不会重复发。
   */
  return [
    { waitMs: 120, frames: [ctx.chunk({ role: "assistant", content: "" })] },
    { waitMs: 120, frames: textFrames(ctx, "收到，开始执行「测试 · 多工具连续执行」。\n\n") },
    {
      waitMs: 160,
      frames: toolCallFrames(ctx, [
        { id: "call_test_1", name: "read_file", args: { file_path: dir + "/table.txt" } },
        { id: "call_test_2", name: "read_file", args: { file_path: dir + "/notes.md" } },
        { id: "call_test_3", name: "read_file", args: { file_path: dir + "/sample.png" } },
      ]),
    },
    // 工具执行期间不再发任何东西：这个窗口就是「组内还有工具在跑」
    { waitMs: SCENARIO_TOOL_DELAY_MS, frames: [] },
  ]
}

/**
 * 挂载假端点（返回 Hono，由 server.ts 注册；必须在 ui 静态兜底之前）。
 *
 * 按指令**逐片 + 逐片等待**输出，这样界面上能看到「流慢慢出来」——
 * 用户口径要的就是「有反应、能看清单条」。给了时长就整条流正好跑那么久。
 */
export function testModelRoutes(opts: { dataRoot?: string } = {}): Hono {
  const app = new Hono()
  app.post("/api/test-model/v1/chat/completions", async (c) => {
    // 并发上限：超了直接 429（test 模型是本机调试用的，拒绝比拖死进程诚实）
    if (activeStreams >= MAX_CONCURRENCY) {
      return c.json(
        { ok: false, error: { message: "test 模型并发已达上限（" + MAX_CONCURRENCY + "），请等前一个流结束", type: "too_many_requests" } },
        429,
      )
    }
    activeStreams++
    let body: unknown = {}
    try {
      body = await c.req.json()
    } catch {
      /* 空 body 也照回，别把测试卡在解析上 */
    }
    const { directive, cleanText } = analyzeTestRequest(body)
    const reply = buildReply(directive, cleanText)
    const model = String((body as { model?: unknown } | null)?.model ?? TEST_MODEL_ID)
    /**
     * 场景模型（用户口径 2026-12-01）：模型名就是场景名 —— 选中就播对应脚本，
     * 不再需要在输入框里写指令。通用路由模型（test模型）则从**输入文本**里认场景名。
     */
    const scenario = scenarioOfModelId(model) ?? (model === TEST_MODEL_ID ? scenarioOfText(cleanText) : undefined)
    /**
     * 第二轮以后：请求里已经带着工具结果 ⇒ 只回一句收尾正文。
     *
     * 为什么必须有（否则测试模型会无限循环）：SDK 拿到 tool_calls 会真去执行，
     * 执行完把结果作为 role:'tool' 的消息再请求一次模型。如果假端点每次都重放
     * 工具调用，就会「调用 → 结果 → 又调用」永远停不下来。
     */
    const afterToolResult = hasToolResultThisTurn(body)
    /**
     * 已经发过几轮工具调用（按 assistant 消息里 tool_calls 的条数累计）。
     *
     * 为什么要有（真机发现的坑）：一次请求里发三条 tool_calls，SDK 会**并行执行完**再一起回灌
     * ——三份结果同时到达，「组内逐条出结果」的窗口根本看不到。所以多工具场景改成
     * **每轮只发一条工具**，按这个计数决定这一轮发第几条；发满三条就收尾。
     */
    const toolRounds = countToolRounds(body)
    /**
     * 错误模拟（用户口径 2026-10-16）—— 各种错误形态都能真机复现：
     *  - error=400 / 401 / 500 …：直接回对应状态码的 OpenAI 错误体（SDK 判 fatal/retryable）
     *  - error=断流：SSE 只发首帧就断（前端报 "Failed to fetch" / "network error"）
     *  - error=超时：首帧后挂住不吐（SDK 的 requestTimeoutMs 到点 abort）
     */
    // 场景模型在第二轮（已带工具结果）也要正常收尾：错误模拟只属于指令模型
    if (typeof directive.error === "number" && !scenario) {
      activeStreams--
      return c.json(
        { ok: false, error: { message: "test 模型模拟错误（error=" + directive.error + "）", type: "simulated_" + directive.error } },
        directive.error as 400,
      )
    }
    // 场景脚本优先；没有场景时退回原来的「按指令切片」行为（整合模型的老口径不变）
    const ctx = frameContext(model)
    const allSteps = scenario
      ? afterToolResult
        ? [
            { waitMs: 120, frames: [ctx.chunk({ role: "assistant", content: "" })] },
            { waitMs: 200, frames: textFrames(ctx, "工具执行完了。这是「" + scenario.name + "」场景的收尾说明。") },
          ]
        : await scenarioSteps(scenario, ctx, opts.dataRoot ? { dataRoot: opts.dataRoot } : {})
      : []
    const round = scenario?.key === "multi-tool"
      ? multiToolRound(ctx, scenarioDir(opts.dataRoot ?? ".").replace(/\\/g, "/"), toolRounds)
      : null
    // 多工具场景按轮次推进（第 1 轮发 2 条、第 2 轮再发 1 条、之后收尾）；别的场景直接走脚本
    const steps = round ?? allSteps
    const plan = planStream(model, reply, directive)
    // 场景：steps 自己就是全部内容帧，收尾另补 tail；整合模型：老的分片帧
    const frames = scenario ? tailFrames(model) : sseFrames(model, reply)
    const encoder = new TextEncoder()
    // 计数在流真正收尾时归还（start 里抛错也要归还，用 finally 兜住）
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let i = 0
        if (scenario) {
          // 场景素材：图片场景先把样例图放到素材目录（read_file 随后真读它，卡片才拿得到缩略图）
          if (opts.dataRoot) {
            await ensureScenarioAssets(opts.dataRoot).catch(() => undefined)
          }
          for (const step of steps) {
            await sleep(step.waitMs)
            for (const frame of step.frames) controller.enqueue(encoder.encode(frame))
          }
          if (scenario.key === "stream-cut") {
            // 断流：首帧 + 半句之后直接关（客户端看到流异常结束）
            controller.close()
            activeStreams--
            return
          }
          for (let k = 0; k < frames.length; k++) controller.enqueue(encoder.encode(frames[k] ?? ""))
          controller.close()
          activeStreams--
          return
        }
        // 第一帧（role）立刻发，让前端马上知道「流开始了」
        controller.enqueue(encoder.encode(frames[i++] ?? ""))
        if (directive.error === "disconnect") {
          // 模拟断流：首帧后立刻关闭（客户端会看到流异常结束 → transport error）
          controller.close()
          activeStreams--
          return
        }
        if (directive.error === "timeout") {
          // 模拟超时：挂住不吐也不关 —— SDK 的 requestTimeoutMs 到点自己 abort。
          // 上限 5 分钟兜底（与 chatSdk 的 requestTimeoutMs 对齐），防止把进程占死。
          await sleep(300_000)
          controller.close()
          activeStreams--
          return
        }
        // 内容帧：一片一帧，每帧之后等 plan 指定的时间
        for (let k = 0; k < plan.chunkCount && i < frames.length - 2; k++) {
          await sleep(plan.waits[k] ?? 0)
          controller.enqueue(encoder.encode(frames[i++] ?? ""))
        }
        // 收尾帧（stop / usage / [DONE]）一起补上
        while (i < frames.length) controller.enqueue(encoder.encode(frames[i++] ?? ""))
        controller.close()
        activeStreams--
      },
      cancel() {
        // 客户端中断（AbortError / 页面关闭）也要归还名额
        activeStreams--
      },
    })
    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
      },
    })
  })
  return app
}
