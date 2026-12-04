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
}

/** 最小 KV 形状（宿主注入的 AgentKvPort 就满足） */
export interface BootstrapKv {
  get<T = unknown>(type: string, key: string): Promise<T | undefined>
  set(type: string, key: string, value: unknown): Promise<void>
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
    })
  }
  return out
}

/**
 * 写一条任务（同 owner + id 覆盖；按 owner + id 幂等）。
 * 返回写入后的完整数组，调用方可以拿去广播事件。
 */
export async function upsertBootstrapTask(
  kv: BootstrapKv,
  task: AgentSkillBootstrapTask,
): Promise<AgentSkillBootstrapTask[]> {
  const list = await readBootstrapTasks(kv)
  const next = list.filter((t) => !(t.owner === task.owner && t.id === task.id))
  next.push({ ...task, createdAt: task.createdAt ?? Date.now() })
  next.sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
  await kv.set(AGENT_SKILL_BOOTSTRAP_TYPE, AGENT_SKILL_BOOTSTRAP_KEY, next)
  return next
}

/** 按 owner 删除（插件卸载时用）；也支持只删 owner 下某一条 */
export async function removeBootstrapTasks(
  kv: BootstrapKv,
  owner: string,
  id?: string,
): Promise<AgentSkillBootstrapTask[]> {
  const list = await readBootstrapTasks(kv)
  const next = list.filter((t) => (t.owner === owner && (!id || t.id === id) ? false : true))
  await kv.set(AGENT_SKILL_BOOTSTRAP_TYPE, AGENT_SKILL_BOOTSTRAP_KEY, next)
  return next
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

