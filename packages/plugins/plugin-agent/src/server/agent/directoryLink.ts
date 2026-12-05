/**
 * directoryLink —— 跨平台的目录链接工具。
 *
 * Windows 用 junction：不需要管理员权限，`fs.symlink` 的 junction 类型本身可用。
 * Linux / macOS 用目录 symlink。保证链接存在，而不是被文件系统版本差异卡住。
 */
import { promises as fs } from 'node:fs'
import { ensureSymlink } from 'fs-extra'

export async function createDirectoryLink(target: string, linkPath: string): Promise<void> {
  const wanted = await fs.realpath(target).catch(() => target)
  try {
    await ensureSymlink(wanted, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'EPERM' || code === 'EACCES') {
      throw new Error('当前文件系统不允许创建目录链接，请检查权限或挂载方式：' + linkPath, { cause: err })
    }
    throw err
  }
}
