/**
 * recordStore —— NPM 安装来源记录（`.npm-installed.json`）的读写队列。
 *
 * 为什么要有队列：一键更新会**并发**发多个 install / update 请求；每个请求落盘时都要
 * 「读整份记录 → 改自己那一项 → 写回整份记录」。两个请求同时读到同一份旧记录，后写的
 * 会覆盖先写的 —— 表现为「同时更新 5 个，列表里只记下 2 个」。这里把读改写串成一条队列，
 * 单进程内同一时刻只有一个请求在改记录。
 *
 * 写文件用 atomicWriteText：更新检查器可能恰好在读，不能让它读到半截 JSON。
 */
import { promises as fs } from 'node:fs'
import { atomicWriteText } from '../store/atomicWrite.js'

export interface InstallRecord {
  pkg: string
  version: string
  installedAt: string
  serverSha256?: string
  /**
   * 插件自己的 package.json 里的 `plume.title`（安装时落盘后读一次记下）。
   * 界面用它显示中文名，不显示 npm 包名（用户 2026-12-03）。
   */
  title?: string
  /** 插件自己的 package.json 里的 `plume.description`（列表/更新页显示描述，不显示 npm 包名） */
  description?: string
}

export interface InstallRecordStore {
  readonly file: string
  /** 读当前记录（读失败 / 文件不存在返回空对象） */
  read(): Promise<Record<string, InstallRecord>>
  /**
   * 串行地读-改-写。mutator 在队列里执行，可以同步或异步修改传入的 records；
   * 返回值原样返回给调用方。mutator 抛错时不写文件，队列继续处理下一项。
   */
  mutate<T>(mutator: (records: Record<string, InstallRecord>) => T | Promise<T>): Promise<T>
}

export function createInstallRecordStore(file: string): InstallRecordStore {
  let queue: Promise<unknown> = Promise.resolve()

  async function read(): Promise<Record<string, InstallRecord>> {
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, InstallRecord>)
        : {}
    } catch {
      return {}
    }
  }

  function mutate<T>(mutator: (records: Record<string, InstallRecord>) => T | Promise<T>): Promise<T> {
    const task = queue.then(async () => {
      const records = await read()
      const result = await mutator(records)
      await atomicWriteText(file, JSON.stringify(records, null, 2))
      return result
    })
    // 前一项失败不能卡死后面的队列
    queue = task.then(() => undefined, () => undefined)
    return task
  }

  return { file, read, mutate }
}
