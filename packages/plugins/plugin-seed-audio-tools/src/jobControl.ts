/**
 * jobControl —— 分轨 / 翻译的在飞任务登记（模块级，跨组件挂载存活）。
 *
 * 为什么不能把运行态放在顶栏组件里：组件卸载 / 重挂后本地 ref 归零，
 * 旧请求还在跑，再点一次就会并发跑两份（后台同步请求很贵，还会互相覆盖写节点）。
 * 这里按节点 id 登记 AbortController：同一节点同时只允许一个任务，卸载时能取消在飞请求。
 */
import { reactive } from 'vue'

const active = reactive(new Map<string, AbortController>())

/** 该节点是否已有任务在跑（响应式，顶栏据此禁用按钮/显示「处理中」） */
export function isJobRunning(nodeId: string): boolean {
  return Boolean(nodeId) && active.has(nodeId)
}

/** 尝试占用某节点的任务槽；已在跑返回 null */
export function startJob(nodeId: string): AbortController | null {
  if (!nodeId || active.has(nodeId)) return null
  const controller = new AbortController()
  active.set(nodeId, controller)
  return controller
}

/** 结束任务（只清自己那次占用，避免旧任务清掉新任务） */
export function endJob(nodeId: string, controller: AbortController): void {
  if (active.get(nodeId) === controller) active.delete(nodeId)
}

/** 取消某节点正在跑的任务（组件卸载 / 切节点时调） */
export function abortJob(nodeId: string): void {
  active.get(nodeId)?.abort()
}

/** 仅测试用：中止并清空所有登记 */
export function resetJobs(): void {
  for (const controller of active.values()) controller.abort()
  active.clear()
}
