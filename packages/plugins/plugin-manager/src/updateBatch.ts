/**
 * 插件更新的批处理小工具。
 *
 * 拆成纯函数是为了能直接测两件事：
 * 1. 一键更新必须是**并发**的（所有任务同时启动，不是 for-await 逐个跑）；
 * 2. 单个包更新成功后立刻把本地已装列表里的版本改成新版，
 *    「可更新」列表据此马上移除这一行，不必等整批结束。
 */

/**
 * 并发执行一批更新任务。单个失败不影响其它任务，最后返回成功 / 失败计数。
 * @param updateOne 返回 true 表示确实更新了（计数 +1）
 */
export async function runConcurrentUpdates<T>(
  targets: readonly T[],
  updateOne: (target: T) => Promise<boolean>,
  onError: (target: T, err: unknown) => void,
): Promise<{ updated: number; failed: number }> {
  let updated = 0
  let failed = 0
  await Promise.all(
    targets.map(async (target) => {
      try {
        if (await updateOne(target)) updated += 1
      } catch (err) {
        failed += 1
        onError(target, err)
      }
    }),
  )
  return { updated, failed }
}

/** 把已装列表里某个包的版本就地改掉（返回新数组，触发响应式更新） */
export function withInstalledVersion<T extends { pkg: string; version: string }>(
  entries: readonly T[],
  pkg: string,
  version: string,
): T[] {
  return entries.map((entry) => (entry.pkg === pkg ? { ...entry, version } : entry))
}
