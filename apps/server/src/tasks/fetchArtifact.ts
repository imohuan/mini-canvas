/**
 * 取回 provider 的产物字节（图片 / 视频 / 音频）。
 *
 * 用户 2026-12-03 实测：4K 图片一张 16MB，走 `fetch` + 30 秒超时，在慢线路上直接超时；
 * 结果任务是 done、节点上却没有图（日志里是 `产物落盘失败` / `产物登记资产失败`）。
 *
 * 这里的口径：
 * - 超时放宽到 3 分钟（大视频比大图还慢，30 秒明显不够）；
 * - 失败重试一次（签名直链偶发一次连不上很常见，重试一次能救回来）；
 * - 两次都失败才抛，调用方照旧按「这一份没拿到」处理。
 */
const DEFAULT_TIMEOUT_MS = 180_000

export interface FetchArtifactOptions {
  timeoutMs?: number
  /** 失败后再试几次（默认 1） */
  retries?: number
  /** 自定义 fetch（测试注入） */
  fetchImpl?: typeof fetch
}

export async function fetchArtifactBytes(url: string, options: FetchArtifactOptions = {}): Promise<Uint8Array> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const retries = options.retries ?? 1
  const doFetch = options.fetchImpl ?? fetch
  let lastErr: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) throw new Error('取产物失败 ' + res.status + '：' + url)
      return new Uint8Array(await res.arrayBuffer())
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}
