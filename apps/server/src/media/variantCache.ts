/**
 * 图片显示变体的磁盘缓存。
 *
 * 目录：`<dataRoot>/cache/media-variants/<canvasId>/<cacheKey>.<format>`
 * 缓存键已经包含源文件大小、修改时间和压缩参数，所以源文件一变就不会命中旧图。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isSafeCanvasId } from '../store/canvasPaths.js'

const CACHE_NAME_RE = /^[0-9a-f]{32}\.(webp|jpeg|png)$/i
const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024

export class VariantCache {
  constructor(
    private readonly root: string,
    private readonly maxBytes = DEFAULT_MAX_BYTES,
  ) {}

  private dir(canvasId: string): string {
    return path.join(this.root, 'cache', 'media-variants', canvasId)
  }

  async read(canvasId: string, name: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
    if (!isSafeCanvasId(canvasId) || !CACHE_NAME_RE.test(name)) return undefined
    try {
      const buf = await fs.readFile(path.join(this.dir(canvasId), name))
      return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
    } catch {
      return undefined
    }
  }

  async write(canvasId: string, name: string, bytes: Uint8Array): Promise<void> {
    if (!isSafeCanvasId(canvasId) || !CACHE_NAME_RE.test(name)) return
    const dir = this.dir(canvasId)
    await fs.mkdir(dir, { recursive: true })
    const file = path.join(dir, name)
    const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8)
    await fs.writeFile(tmp, bytes)
    await fs.rename(tmp, file).catch(async (err) => {
      await fs.rm(tmp, { force: true }).catch(() => undefined)
      throw err
    })
    await this.prune(dir).catch(() => undefined)
  }

  private async prune(dir: string): Promise<void> {
    const names = (await fs.readdir(dir)).filter((n) => CACHE_NAME_RE.test(n))
    const files: { file: string; size: number; mtimeMs: number }[] = []
    let total = 0
    for (const name of names) {
      try {
        const info = await fs.stat(path.join(dir, name))
        files.push({ file: path.join(dir, name), size: info.size, mtimeMs: info.mtimeMs })
        total += info.size
      } catch {
        /* 并发删除时跳过 */
      }
    }
    if (total <= this.maxBytes) return
    files.sort((a, b) => a.mtimeMs - b.mtimeMs)
    for (const entry of files) {
      if (total <= this.maxBytes) break
      try {
        await fs.rm(entry.file, { force: true })
        total -= entry.size
      } catch {
        /* 忽略并发删除失败 */
      }
    }
  }
}
