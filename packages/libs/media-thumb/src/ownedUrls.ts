/**
 * ownedUrls —— 「只释放自己创建的 objectURL」的通用所有权记录。
 *
 * resources.resolve(ref) 返回的地址由资源服务共享（本地 IndexedDB 适配器对同一 ref
 * 只建一个 objectURL，多个节点共用）；缓存换源/卸载时如果把它 revoke 掉，
 * 别的节点正在显示的图会一起变破。所以只记录自己 createObjectURL 出来的 blob: 地址。
 *
 * 默认走全局 URL；纯逻辑测试可以注入 create / revoke（或是 mock 全局 URL）。
 */
export interface ObjectUrlOps {
  create(blob: Blob): string
  revoke(url: string): void
}

export class OwnedObjectUrls {
  private readonly owned = new Set<string>()
  private readonly ops: Partial<ObjectUrlOps>

  constructor(ops: Partial<ObjectUrlOps> = {}) {
    this.ops = ops
  }

  /** 创建 objectURL 并登记所有权 */
  create(blob: Blob): string {
    const url = this.ops.create ? this.ops.create(blob) : URL.createObjectURL(blob)
    this.own(url)
    return url
  }

  /** 记下 objectURL 所有权（只有 blob: 才需要回收） */
  own(url: string): void {
    if (typeof url === 'string' && url.startsWith('blob:')) this.owned.add(url)
  }

  /** 归还本缓存拥有的地址；不是自己造的一律不碰 */
  release(url: string): void {
    if (!this.owned.delete(url)) return
    try {
      if (this.ops.revoke) this.ops.revoke(url)
      else URL.revokeObjectURL(url)
    } catch {
      /* 环境不支持 → 忽略 */
    }
  }

  /** 这个地址当前是否由本对象持有 */
  has(url: string): boolean {
    return this.owned.has(url)
  }
}
