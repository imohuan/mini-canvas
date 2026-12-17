/**
 * 删测试临时目录 —— 带重试，专治 Windows 上的 ENOTEMPTY / EPERM。
 *
 * 为什么不能直接 `fs.rm(dir, { recursive: true, force: true })`：
 * `srv.stop()` 之后后台任务（落盘、心跳、watcher）可能**还在往目录里写**，
 * 这一刻去删就会撞 `ENOTEMPTY: directory not empty`（2026-12-17 实测：18 个失败里
 * 有一半是它）。Windows 上文件句柄释放也比 Linux 慢一拍。
 *
 * 做法：删失败就等一小会儿再试，最多试几次。测试本来就跑在真磁盘上，
 * 这一拍等待比让用例随机变红便宜得多。
 */
import { promises as fs } from 'node:fs'

const RETRIES = 8
const BASE_WAIT_MS = 40

export async function rmTempDir(dir: string): Promise<void> {
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      await fs.rm(dir, { recursive: true, force: true })
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      // 只有「目录还被占着」这一类才值得重试；别的错误（权限、路径不存在）重试也没用
      const retryable = code === 'ENOTEMPTY' || code === 'EPERM' || code === 'EBUSY' || code === 'ENOENT'
      if (!retryable || attempt === RETRIES) {
        // 删不掉不该让用例红：临时目录留在系统 TEMP 里，由系统自己回收
        return
      }
      await new Promise((r) => setTimeout(r, BASE_WAIT_MS * attempt))
    }
  }
}
