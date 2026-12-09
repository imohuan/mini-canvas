import type { AgentKvPort } from '../ports.js'
import {
  emptyGenerationDefaults,
  normalizeGenerationDefaults,
  type GenerationDefaults,
} from '../../model/generationDefaults.js'

const KV_TYPE = 'config'
const keyOf = (agentId: string): string => 'generation-defaults:' + agentId

export class GenerationDefaultsStore {
  constructor(
    private readonly kv: AgentKvPort,
    private readonly agentId: () => string,
  ) {}

  private key(): string {
    return keyOf(this.agentId())
  }

  async get(): Promise<GenerationDefaults> {
    const raw = await this.kv.get<unknown>(KV_TYPE, this.key()).catch(() => undefined)
    return raw ? normalizeGenerationDefaults(raw) : emptyGenerationDefaults()
  }

  async save(raw: unknown): Promise<GenerationDefaults> {
    const next = normalizeGenerationDefaults(raw)
    await this.kv.set(KV_TYPE, this.key(), next)
    return next
  }
}
