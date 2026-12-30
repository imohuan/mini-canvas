/**
 * plugin-auto-save —— 定时自动保存插件（v2 薄适配包，复刻老版 canvas-core/plugins/auto-save）。
 *
 * 老版做了什么：interval(默认 1000ms) 定时把 nodes/edges 落盘 + hidden/pagehide 立即保存 +
 * 上架 auto-save API(isDirty/isEnabled/saveNow/setEnabled) + 事件。
 *
 * v2 分工（不重复造、零耦合）：
 * - 落盘本体：内核 SaveService（ctx.save.set → 防抖 flush；CanvasHost 已做 hidden/pagehide 即时 flush）。
 * - 本包只补老版独有的「周期性兜底保存」：interval 轮询脏位 → ctx.save.flush()。
 * - 引擎挂到 `save.autoSave` 子对象（不再占用独立服务名）；
 *   宿主/store 变化经 doc 订阅置脏位。
 *
 * 依赖：save（内核）、nodeStore/edgeStore（内核；订阅数据变化置脏）。
 */
import type { Context, PluginModule } from '@plume-canvas/plugin-sdk'
import type { SaveService, DocService, AutoSaveService } from '@plume-canvas/canvas-data'
import { createAutoSaveEngine, type AutoSaveEngine } from '@plume-canvas/canvas-data'

export const name = 'auto-save'
export const inject = ['save', 'doc'] as string[]

export type { AutoSaveService }

export function apply(ctx: Context): void {
  const save = ctx.get('save')
  const doc = ctx.get('doc')
  const interval = 1000

  const engine: AutoSaveEngine = createAutoSaveEngine({
    interval,
    enabled: true,
    flush: () => save.flush(),
    isDirty: () => save.isDirty(),
  })

  // 画布数据变化 → 置脏（供下个周期落盘）。订阅 doc（一次覆盖节点 + 边两桶；内核事件源，非 VueFlow）
  // doc.subscribe 一次订阅覆盖节点 + 边两桶（与分别订 nodeStore/edgeStore 等价）
  const offDirty = doc.subscribe(() => engine.markDirty())

  // 挂到 save 子对象：这是唯一入口。旧服务名 `auto-save` 已删除——留第二份只会
  // 让人以为它还是可换实现的扩展点，而它实际只是这个插件的私有状态。
  const service: AutoSaveService = {
    isEnabled: () => engine.isEnabled(),
    isDirty: () => engine.isDirty(),
    saveNow: () => engine.saveNow(),
    setEnabled: (v) => engine.setEnabled(v),
    get interval() {
      return interval
    },
  }
  const saveHost = save as SaveService & { autoSave?: AutoSaveService }
  const prevAutoSave = saveHost.autoSave
  saveHost.autoSave = service

  // 卸载清理：effect 的 fn 立即执行、返回值才是清理函数（此前误把清理写进 fn 导致订阅一建即退）
  ctx.effect(() => () => {
    offDirty()
    engine.dispose()
    // 卸载后不留下指向已 dispose 引擎的服务引用：原本有值就还原，原本没有就删掉
    if (prevAutoSave !== undefined) saveHost.autoSave = prevAutoSave
    else delete saveHost.autoSave
  })
}

/** 插件模块出口 */
export const autoSavePlugin: PluginModule = { name, inject, apply }
