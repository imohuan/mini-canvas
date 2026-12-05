/**
 * agentSkillBootstrap —— 插件注册「软件启动后要装的技能」。
 *
 * 为什么在画布能力层：用户的原话是「某个插件也可以通过上下文注册一个配置，
 * 使用我的 storage 在一个 key 里面添加一项数据，就代表我软件启动之后需要执行的指令」。
 * 插件已经在用 ctx.settings / ctx.slots 这一层注册，这里沿用同一套「注册 + 自动回收」。
 *
 * 数据落在宿主的 KV（`config / agent-skill-bootstrap`），由 Agent 后台启动时读取。
 * 插件卸载时按 owner 清掉自己那几条，不残留。
 */
import type { PluginScope } from '@plume-canvas/kernel'

/** 技能布局（与后台安装器同形；这里只描述形状，避免 canvas-data 反向依赖 server） */
export interface SkillBootstrapLayout {
  mode: 'whole-repo' | 'children' | 'subdir'
  root?: string
}

export interface SkillBootstrapIndex {
  enabled?: boolean
  title?: string
  description?: string
}

/** 技能引用（与后台安装器同形；这里只描述形状，避免 canvas-data 反向依赖 server） */
export type SkillBootstrapRef =
  | { key: string; optional?: boolean }
  | { npx: string; key?: string; optional?: boolean }
  | {
      github: {
        repo: string
        ref?: string
        subdir?: string
        layout?: SkillBootstrapLayout
        index?: SkillBootstrapIndex
      }
      key?: string
      optional?: boolean
    }

/** 一条启动任务（与后台 AgentSkillBootstrapTask 同形） */
export interface AgentSkillBootstrapTask {
  id: string
  owner: string
  order?: number
  ref: SkillBootstrapRef
  optional?: boolean
  createdAt?: number
}

/** 宿主注入的服务名 */
export const SKILL_BOOTSTRAP_SERVICE = 'agentSkillBootstrap'

/**
 * 宿主侧的实现端口：读 / 写启动任务。
 *
 * 为什么不在这里直接写 KV：canvas-data 不该知道宿主存储在哪；
 * 由宿主注入一个最小端口，前后端（本地 / 云端）各自实现。
 */
export interface SkillBootstrapStore {
  list(): Promise<AgentSkillBootstrapTask[]>
  upsert(task: AgentSkillBootstrapTask): Promise<AgentSkillBootstrapTask[]>
  remove(owner: string, id?: string): Promise<AgentSkillBootstrapTask[]>
}

export interface SkillBootstrapScope {
  /**
   * 注册一条启动任务（同 owner + id 覆盖；随插件卸载自动移除）。
   *
   * @example
   * ctx.agent.skillBootstrap(
   *   { id: 'my-plugin/seedance', ref: { key: 'seedance-2.0' }, optional: true },
   *   { order: 100 },
   * )
   */
  skillBootstrap(task: Omit<AgentSkillBootstrapTask, 'owner'>, opts?: { order?: number }): void
  /** 列出全部启动任务（设置页 / 诊断用） */
  list(): Promise<AgentSkillBootstrapTask[]>
  /** 手动移除一条（只允许删自己的） */
  remove(id: string): Promise<AgentSkillBootstrapTask[]>
}

/** 插件名 → 稳定 owner（避免同名插件互相覆盖） */
function ownerOf(pluginName: string): string {
  return pluginName.trim() || 'unknown'
}

export function createSkillBootstrapScope(
  ctx: PluginScope,
  pluginName: string,
  store: SkillBootstrapStore,
): SkillBootstrapScope {
  const owner = ownerOf(pluginName)
  /** 每个任务最近一次写入；卸载清理要排在它后面，否则会先删、后写回来。 */
  const pendingWrites = new Map<string, Promise<unknown>>()
  return {
    skillBootstrap(task, opts) {
      const id = String(task.id ?? '').trim()
      if (!id) throw new Error('[agentSkillBootstrap] 任务 id 不能为空')
      if (!task.ref || typeof task.ref !== 'object') {
        throw new Error('[agentSkillBootstrap] 任务 ' + id + ' 缺少 ref')
      }
      const order = opts?.order ?? task.order ?? 100
      // 写盘是异步的；这里不能 await（apply 必须同步返回）。
      // 失败只记日志：一条技能没排上，不该让插件装载失败。
      const writing = store
        .upsert({ ...task, id, owner, order })
        .catch((err) => console.warn('[agentSkillBootstrap] 写入失败：' + String(err)))
      pendingWrites.set(id, writing)
      void writing.finally(() => {
        if (pendingWrites.get(id) === writing) pendingWrites.delete(id)
      })
      // 卸载时按 owner + id 清掉自己那条
      ctx.effect(() => () => {
        const beforeRemove = pendingWrites.get(id) ?? Promise.resolve()
        void beforeRemove.finally(() => store.remove(owner, id)).catch(() => undefined)
      })
    },
    list: () => store.list(),
    remove: (id: string) => store.remove(owner, id),
  }
}

