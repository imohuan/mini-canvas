/**
 * skillsBootstrap —— 插件注册的「启动技能任务」与 Agent 侧内置种子的合并。
 *
 * 数据落点：KV `config / agent-skill-bootstrap` 数组（与计划一致）。
 * 为什么用 KV 而不是插件私有文件：插件可能装在前端、后台半在另一个进程，
 * 只有宿主 KV（`settings.json`）是两边都认的共享存储；cloud-client 在云端时也走同一个接口。
 */
import type { SkillRef } from './installer.js'

/** KV 里的类型与 key（与计划一致） */
export const AGENT_SKILL_BOOTSTRAP_TYPE = 'config'
export const AGENT_SKILL_BOOTSTRAP_KEY = 'agent-skill-bootstrap'

/** 一条启动任务 */
export interface AgentSkillBootstrapTask {
  /** 任务 id（建议 `插件名/用途`，同一插件内唯一） */
  id: string
  /** 注册方插件名（卸载时按它清理） */
  owner: string
  /** 顺序（小的先装；缺省 100） */
  order?: number
  /** 要装哪个技能 */
  ref: SkillRef
  /** 失败不阻止 Agent 启动（缺省 true） */
  optional?: boolean
  /** 注册时间（毫秒） */
  createdAt?: number
  /** 最近一次执行结果；没跑过 = undefined（设置页据此显示状态 / 失败原因） */
  lastState?: 'ready' | 'failed'
  /** 最近一次失败原因（成功时清空） */
  lastError?: string
  /** 最近一次执行时间（毫秒） */
  lastAttemptAt?: number
}

/** 最小 KV 形状（宿主注入的 AgentKvPort 就满足） */
export interface BootstrapKv {
  get<T = unknown>(type: string, key: string): Promise<T | undefined>
  set(type: string, key: string, value: unknown): Promise<void>
}

/**
 * 所有「读数组 → 改 → 写回」按 KV 实例串行。
 *
 * 插件 apply() 里连续登记多条启动任务时，这些写是并发发出的；两个
 * upsert 都读到旧数组再写回，后写的会把先写的覆盖掉。边写边卸载也有同样问题，
 * 所以卸载删除也排进同一条队。
 */
const kvQueues = new WeakMap<object, Promise<void>>()

function withKvWriteLock<T>(kv: BootstrapKv, task: () => Promise<T>): Promise<T> {
  const key = kv as unknown as object
  const previous = kvQueues.get(key) ?? Promise.resolve()
  const run = previous.then(task, task)
  kvQueues.set(
    key,
    run.then(
      () => undefined,
      () => undefined,
    ),
  )
  return run
}

/** 读全部任务（坏数据跳过，返回数组） */
export async function readBootstrapTasks(kv: BootstrapKv): Promise<AgentSkillBootstrapTask[]> {
  const raw = await kv.get<unknown>(AGENT_SKILL_BOOTSTRAP_TYPE, AGENT_SKILL_BOOTSTRAP_KEY)
  if (!Array.isArray(raw)) return []
  const out: AgentSkillBootstrapTask[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    if (typeof o.id !== 'string' || !o.id.trim()) continue
    if (typeof o.owner !== 'string' || !o.owner.trim()) continue
    if (!o.ref || typeof o.ref !== 'object') continue
    out.push({
      id: o.id.trim(),
      owner: o.owner.trim(),
      ...(typeof o.order === 'number' ? { order: o.order } : {}),
      ref: o.ref as SkillRef,
      ...(typeof o.optional === 'boolean' ? { optional: o.optional } : {}),
      ...(typeof o.createdAt === 'number' ? { createdAt: o.createdAt } : {}),
      ...(o.lastState === 'ready' || o.lastState === 'failed' ? { lastState: o.lastState } : {}),
      ...(typeof o.lastError === 'string' ? { lastError: o.lastError } : {}),
      ...(typeof o.lastAttemptAt === 'number' ? { lastAttemptAt: o.lastAttemptAt } : {}),
    })
  }
  return out
}

/**
 * 记录一条启动任务最近一次执行结果。
 *
 * 为什么落在任务上，而不是只写安装器的 `.meta`：
 * - 「key 不在清单」这类错误发生在安装器之前，`.meta` 根本没有机会写；
 * - 设置页的「启动任务」区块要能直接告诉用户哪条失败了、为什么。
 */
export async function recordBootstrapResult(
  kv: BootstrapKv,
  owner: string,
  id: string,
  result: { state: 'ready' | 'failed'; error?: string },
): Promise<AgentSkillBootstrapTask[]> {
  return withKvWriteLock(kv, async () => {
    const list = await readBootstrapTasks(kv)
    const next = list.map((t) => {
      if (t.owner !== owner || t.id !== id) return t
      return {
        id: t.id,
        owner: t.owner,
        ref: t.ref,
        ...(typeof t.order === 'number' ? { order: t.order } : {}),
        ...(typeof t.optional === 'boolean' ? { optional: t.optional } : {}),
        ...(typeof t.createdAt === 'number' ? { createdAt: t.createdAt } : {}),
        lastState: result.state,
        ...(result.state === 'failed' && result.error ? { lastError: result.error } : {}),
        lastAttemptAt: Date.now(),
      }
    })
    await kv.set(AGENT_SKILL_BOOTSTRAP_TYPE, AGENT_SKILL_BOOTSTRAP_KEY, next)
    return next
  })
}

/**
 * 写一条任务（同 owner + id 覆盖；按 owner + id 幂等）。
 * 返回写入后的完整数组，调用方可以拿去广播事件。
 */
export async function upsertBootstrapTask(
  kv: BootstrapKv,
  task: AgentSkillBootstrapTask,
): Promise<AgentSkillBootstrapTask[]> {
  return withKvWriteLock(kv, async () => {
    const list = await readBootstrapTasks(kv)
    const next = list.filter((t) => !(t.owner === task.owner && t.id === task.id))
    next.push({ ...task, createdAt: task.createdAt ?? Date.now() })
    next.sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
    await kv.set(AGENT_SKILL_BOOTSTRAP_TYPE, AGENT_SKILL_BOOTSTRAP_KEY, next)
    return next
  })
}

/** 按 owner 删除（插件卸载时用）；也支持只删 owner 下某一条 */
export async function removeBootstrapTasks(
  kv: BootstrapKv,
  owner: string,
  id?: string,
): Promise<AgentSkillBootstrapTask[]> {
  return withKvWriteLock(kv, async () => {
    const list = await readBootstrapTasks(kv)
    const next = list.filter((t) => (t.owner === owner && (!id || t.id === id) ? false : true))
    await kv.set(AGENT_SKILL_BOOTSTRAP_TYPE, AGENT_SKILL_BOOTSTRAP_KEY, next)
    return next
  })
}

/** 任务去重：同 ref 只留先出现的那条（内置种子优先） */
export function dedupeTasks(tasks: AgentSkillBootstrapTask[]): AgentSkillBootstrapTask[] {
  const seen = new Set<string>()
  const out: AgentSkillBootstrapTask[] = []
  for (const t of tasks) {
    const sig = signatureOf(t.ref)
    if (seen.has(sig)) continue
    seen.add(sig)
    out.push(t)
  }
  return out
}

/** 引用签名（用于去重 / 幂等） */
export function signatureOf(ref: SkillRef): string {
  if ('key' in ref && ref.key) return 'key:' + ref.key
  if ('github' in ref && ref.github) return 'github:' + ref.github.repo + '@' + (ref.github.ref ?? 'main') + '#' + (ref.github.subdir ?? '')
  if ('npx' in ref && ref.npx) return 'npx:' + ref.npx
  return 'unknown:' + JSON.stringify(ref)
}

