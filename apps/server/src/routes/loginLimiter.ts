/**
 * 登录失败限速器（纯内存、有界）。
 *
 * 两个边界：
 * - 过期条目必须被清理：否则反复失败会留下永远不删的 key；
 * - 表大小有上限：客户端 key 可以是任意字符串（例如显式信任代理后的 X-Forwarded-For），
 *   不设上限会被海量不同 key 撑爆内存。到上限时淘汰最旧的一条。
 */
export interface LoginLimitOptions {
  /** 窗口内最多允许失败多少次 */
  max: number
  /** 计数/封禁窗口（毫秒） */
  windowMs: number
  /** 最多跟踪多少个 key（缺省 10000） */
  maxKeys?: number
}

interface FailureEntry {
  count: number
  until: number
}

const DEFAULT_MAX_KEYS = 10_000

export class LoginRateLimiter {
  private readonly failures = new Map<string, FailureEntry>()
  private readonly max: number
  private readonly windowMs: number
  private readonly maxKeys: number
  private nextPruneAt = 0

  constructor(opts: LoginLimitOptions) {
    this.max = opts.max
    this.windowMs = opts.windowMs
    this.maxKeys = Math.max(1, opts.maxKeys ?? DEFAULT_MAX_KEYS)
  }

  /** 还要等多少毫秒（未限速返回 undefined） */
  blockedMs(key: string, now = Date.now()): number | undefined {
    const hit = this.failures.get(key)
    if (!hit) return undefined
    if (hit.until <= now) {
      this.failures.delete(key)
      return undefined
    }
    if (hit.count < this.max) return undefined
    return hit.until - now
  }

  noteFailure(key: string, now = Date.now()): void {
    this.maybePrune(now)
    const hit = this.failures.get(key)
    if (!hit || hit.until <= now) {
      if (this.failures.size >= this.maxKeys) this.evictOldest()
      this.failures.set(key, { count: 1, until: now + this.windowMs })
      return
    }
    hit.count += 1
    if (hit.count >= this.max) hit.until = now + this.windowMs
  }

  /** 登录成功：清掉该 key 的失败记录 */
  clear(key: string): void {
    this.failures.delete(key)
  }

  /** 当前跟踪的 key 数（测试 / 诊断用） */
  get size(): number {
    return this.failures.size
  }

  private maybePrune(now: number): void {
    // 不每次失败都全表扫描：按时间窗口定期清理；表满时立刻清理一次再决定是否淘汰
    if (now < this.nextPruneAt && this.failures.size < this.maxKeys) return
    this.prune(now)
    this.nextPruneAt = now + Math.max(1000, Math.min(this.windowMs, 30_000))
  }

  private prune(now: number): void {
    for (const [key, hit] of this.failures) {
      if (hit.until <= now) this.failures.delete(key)
    }
  }

  private evictOldest(): void {
    const oldest = this.failures.keys().next().value
    if (oldest !== undefined) this.failures.delete(oldest)
  }
}
