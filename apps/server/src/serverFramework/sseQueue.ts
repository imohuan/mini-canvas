/**
 * SSE 订阅者待发事件的有界队列。
 *
 * 为什么必须设上限：`stream.writeSSE` 在客户端不读时会因为背压挂起，而事件生产者
 * 仍然同步往队列里 push —— 没有上限的话，慢客户端（或恶意不读的连接）会让内存无限增长。
 *
 * 溢出策略：**丢最旧**，保留最新。SSE 上的事件都是「最新状态即可」的语义：
 * kv / canvas 只报 key 变了，task-stream 的 partialText 是累计全文而非增量，
 * plugin-changed 重装时也只关心最新产物 —— 丢旧不丢新最安全。
 */
export const SSE_MAX_QUEUE = 256

export class BoundedSseQueue<T> {
  private readonly items: T[] = []
  private readonly max: number

  constructor(max = SSE_MAX_QUEUE) {
    this.max = Math.max(1, Math.floor(max))
  }

  push(item: T): void {
    if (this.items.length >= this.max) this.items.shift()
    this.items.push(item)
  }

  shift(): T | undefined {
    return this.items.shift()
  }

  get length(): number {
    return this.items.length
  }
}
