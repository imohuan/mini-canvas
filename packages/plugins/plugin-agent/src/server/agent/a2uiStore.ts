/**
 * A2UI 工具规格存储。
 *
 * 按 Agent 配置分开：每个 Agent 有自己的一份工具界面，不合在一起。
 */
import type { AgentKvPort } from '../ports.js'
import { normalizeA2UIToolSpec, type A2UIToolSpec } from '../../model/a2ui.js'

const KV_TYPE = 'config'
const keyOf = (agentId: string): string => 'agent-a2ui:' + agentId

export class A2UIStore {
  private writeChain: Promise<void> = Promise.resolve()

  constructor(
    private readonly kv: AgentKvPort,
    private readonly agentId: () => string,
  ) {}

  private key(): string {
    return keyOf(this.agentId())
  }

  async list(): Promise<A2UIToolSpec[]> {
    const raw = await this.kv.get<unknown>(KV_TYPE, this.key()).catch(() => undefined)
    if (!Array.isArray(raw)) return []
    const out: A2UIToolSpec[] = []
    const seen = new Set<string>()
    for (const item of raw) {
      const spec = normalizeA2UIToolSpec(item)
      if (!spec || seen.has(spec.toolName)) continue
      seen.add(spec.toolName)
      out.push(spec)
    }
    return out.sort((a, b) => a.toolName.localeCompare(b.toolName))
  }

  async find(toolName: string): Promise<A2UIToolSpec | undefined> {
    return (await this.list()).find((spec) => spec.toolName === toolName)
  }

  async save(spec: A2UIToolSpec): Promise<A2UIToolSpec[]> {
    const normalized = normalizeA2UIToolSpec({ ...spec, updatedAt: Date.now() })
    if (!normalized) throw new Error('A2UI 规格不合法')
    return this.serialize(async () => {
      const list = await this.list()
      const next = list.filter((item) => item.toolName !== normalized.toolName)
      next.push(normalized)
      await this.write(next)
      return next.sort((a, b) => a.toolName.localeCompare(b.toolName))
    })
  }

  async remove(toolName: string): Promise<A2UIToolSpec[]> {
    return this.serialize(async () => {
      const next = (await this.list()).filter((item) => item.toolName !== toolName)
      await this.write(next)
      return next
    })
  }

  private async write(list: A2UIToolSpec[]): Promise<void> {
    await this.kv.set(KV_TYPE, this.key(), list)
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(fn, fn)
    this.writeChain = run.then(() => undefined, () => undefined)
    return run
  }
}
