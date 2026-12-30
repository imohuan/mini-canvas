/**
 * createPlumeHost —— 可复用画布宿主门面（window.Plume 的唯一装配点）。
 *
 * 定位：
 * - 一个工厂：建 Context → 装应用底座（canvas-base：save / resources / 注册表 / 命令）
 *   → 装画布数据会话（canvas-data，它自带 12 件画布基础服务 = 8 个 ctx 服务名
 *   + 4 个仅由 services 直接持有的内部实例）→ 注入渲染层两件
 *   （view）→ 冷启动业务插件 → start。
 * - **不 import 任何具体插件**：冷启动要装哪些由调用方(宿主/demo)经 `coldPlugins` 传入，
 *   顺序即装载顺序。这样本模块可被真宿主复用，不绑 demo、不绑任何 node 插件。
 * - 暴露给 window 的 API 面：installPlugin / uninstallPlugin / reloadPlugin / listPlugins /
 *   getContext / getRegistry / getNodeStore ...
 *   → 源码插件、以后打包好的独立 js 插件，都统一经这套 API 安装；宿主不再手写装配。
 *
 * 依赖方向：宿主(本模块) 只操作 opaque 注册表 + PluginModule，不反向依赖插件实现。
 */
import { type PluginClassLike, type PluginModule, type PluginRuntimeStatus, type SettingSchema, SettingsStore } from '@plume-canvas/kernel'
import type { CommandService } from '@plume-canvas/kernel'
import {
  Context,
  createCanvasAppBasePlugin,
  createCanvasDataPlugin,
  CANVAS_APP_BASE_PLUGIN_NAME,
  CANVAS_DATA_PLUGIN_NAME,
  GRAPH_EDGES_KEY,
  GRAPH_KEY,
} from '@plume-canvas/canvas-data'
import { adoptNodeResources, restoreNodeMediaUrls } from '@plume-canvas/canvas-data'
import { registerStandardCapabilities } from '../renderPlugin'
import type {
  CanvasEdge,
  CanvasNode,
  DocService,
  EdgeStoreService,
  GraphDocumentService,
  HistoryService,
  NodeFactoryService,
  NodeRegistry,
  NodeStore,
  ResourceService,
  SaveServiceImpl,
  SelectionService,
  SettingsPersistService,
  StorageAdapter,
  ThemeRegistry,
} from '@plume-canvas/canvas-data'
import { createPluginManager, type PluginManager } from './pluginManager'
import TipLayer from '../tip/TipLayer.vue'
import { NodeLayoutService } from '../layout/nodeLayout'
import { ViewportService } from '../viewport/viewportService'
import { ViewService } from '../view/viewService'
import { CanvasService } from '../canvas/canvasService'
import { NodeToolbarService } from '../toolbar/nodeToolbarService'
import { createCanvasBoot } from './canvas-host/canvasBoot'
import {
  CANVAS_INTERACTION_GROUP,
  CANVAS_INTERACTION_SCHEMA,
} from '../contracts/canvasInteractionSettings'
import { defineThemePaletteSettings, installThemePalette } from './themePaletteSettings'
import { defineThemeModeSetting, installThemeMode } from '../contracts/themeModeSettings'
import type { PluginManifest } from './pluginManager'

/** 宿主/装配处可装载的插件形态（对象 PluginModule 或 Service 类，cordis 类形态） */
export type HostPlugin = PluginModule | PluginClassLike

/** 门面可选项 */
export interface PlumeOptions {
  /** 存储后端（本地/云端可插拔）。默认内存 adapter。 */
  adapter?: StorageAdapter
  /**
   * 复用一个已启动的根级应用底座（save/resources/注册表/命令表）。
   * 传了就只装画布会话（doc/selection/view/...），不再自建应用级服务。
   */
  appBase?: {
    pluginName: string
    services: import('@plume-canvas/canvas-data').CanvasAppBaseServices
  }
  /**
   * 复用一个已启动的根级 Context（单 Context 模型）。
   *
   * 传了就**不再 new Context**：画布会话、渲染服务、业务插件都挂到这一份上，
   * 项目页与画布页共享同一套 slots/settings/ui 目录。此时本函数只负责
   * 「装画布会话 + 渲染层服务 + 恢复当前画布」，不负责停掉整个 Context。
   */
  ctx?: Context
  /** 冷启动要装载的插件（顺序即装载顺序）。宿主负责给全(含内置+业务)。支持 PluginModule 对象与 Service 类。 */
  coldPlugins?: HostPlugin[]
  /**
   * 画布会话钩子（插件的 `onCanvasReady`），在**读画布之前**调用。
   *
   * 为什么必须在读之前：插件要换数据源（云端），必须赶在那唯一一次 `save.get` 之前换掉，
   * 否则读到的还是本地那份，随后再覆盖一遍 —— 用户看到的就是「同一张画布处理两次」。
   * 钩子里登记到 `canvasBoot.ready` 的异步工作不在这里执行，它们读完之后、算构图之前才跑。
   */
  sessionHooks?: Array<{ name: string; onCanvasReady: (ctx: Context) => void | (() => void) }>
  /**
   * 装配清单冷启动（目标 D / B5）：给则启动走 `manager.applyManifest(manifest)`（热装语义），
   * 支持 disabled 项(登记但关闭不装)、per-plugin config 覆盖、同 id 换版本；与 coldPlugins 二选一(manifest 优先)。
   */
  manifest?: PluginManifest
  /** 节点展示注册表实例。宿主若需在 boot 前就 provide 给 Vue，可自建传入。 */
  nodeRegistry?: NodeRegistry
  /** 主题/外观注册表实例（宿主提供默认 UI 用）。缺省内部新建。 */
  themeRegistry?: ThemeRegistry
  /** 首次启动(存储为空)时生成默认画布；返回的节点会被 replaceAll。 */
  seedDefault?: () => CanvasNode[]
  /**
   * 是否自动接入配置持久化桥（settingsPersist）：把 ctx.settings(插件 Config 分组配置)的变更
   * 持久化到 save(config) 域并在启动时恢复。缺省 true（内置；与画布 graph 同走 adapter）。
   * 多宿主/临时画布不需要配置持久化时可关掉。
   */
  persistSettings?: boolean
  /**
   * 开发态开关，落到 `ctx.isDev`。以**显式传参为准**：库不悄悄读打包器全局变量，
   * 判据必须从调用方来（便于 Node 单测 / 多宿主复现）；宿主组件 CanvasHost 传 `import.meta.env.DEV`。
   *
   * 谁在用：决策 9 的 needs 缺项裁决 —— dev 当场抛错（响亮）、prod undefined + warn。
   * 缺省 false（= 生产语义）。
   */
  dev?: boolean
}

/** 画布运行时句柄（宿主/Vue 消费：provide、渲染、读服务） */
export interface CanvasHostHandle {
  ctx: Context
  /** 统一安装句柄（装卸/重载/清单）；插件从 useCanvasRender().host.manager 取 */
  manager: PluginManager
  save: SaveServiceImpl
  /**
   * 文档门面（§4.1）：节点 + 边 + 事务 + 撤销 + 快照 + 订阅合成的一个名字。
   * 5c 起数据那一格只有它可按名取（nodeStore/edgeStore/graph/history 四个服务名已下线）；
   * 下面那四个字段仍是**实例**（渲染层要 subscribe / 量尺寸，插件要窄接口），不是服务名。
   */
  doc: DocService
  nodeStore: NodeStore
  /** 边数据服务(边下沉内核后)：建边/删边/删节点清边都写它；渲染层读它画边 */
  edgeStore: EdgeStoreService
  /** 展示注册表：type→content/toolbar 段组件（供 Vue 层 provide/渲染） */
  nodeRegistry: NodeRegistry
  /** 主题/外观注册表：slot→渲染器组件（edge/background/nodeShell 等），供 Vue 层装配 */
  themeRegistry: ThemeRegistry
  selection: SelectionService
  command: CommandService
  history: HistoryService
  nodeFactory: NodeFactoryService
  /** 图唯一写入口：节点/边变更统一走它（含级联、历史、选中维护、提交落盘） */
  graph: GraphDocumentService
  /** 几何 + 视口合并服务（节点尺寸/坐标与视野控制的唯一入口） */
  view: ViewService
  /** 资源生命周期服务（Blob/object URL 登记与回收；file-drop 等写入 object URL 的插件接入） */
  resources: ResourceService
  /** 停止并回收全部插件副作用 */
  stop(): void
}


/** 暴露给 window.Plume 的插件/运行时 API 面 */
export interface PlumeApi {
  /** 热装一个插件（对象 { name, apply } 或 Service 类） */
  installPlugin(mod: HostPlugin): string
  /** 热卸一个插件（副作用/注册/UI 自动回收）；返回是否真卸到 */
  uninstallPlugin(name: string): boolean
  /** 热重载一个插件：先卸旧再装新（开发期改插件代码后调用，让改动实时生效） */
  reloadPlugin(name: string, nextMod?: HostPlugin): void
  /** 已装载插件名列表 */
  listPlugins(): string[]
  /** P5 只读诊断：每个已装(含 FAILED 保留)插件的 fiber 运行时态 + PENDING 缺依赖(missingDeps/error) */
  inspectPlugins(): PluginRuntimeStatus[]
  getContext(): Context
  getRegistry(): NodeRegistry
  getNodeStore(): NodeStore
  getEdgeStore(): EdgeStoreService
  getGraph(): GraphDocumentService
  getHost(): CanvasHostHandle
}

/**
 * 建一个可复用画布宿主 + 插件门面。
 * 返回 { host, api, manager, exposeToWindow }：宿主(Vue)拿 host 渲染；api/manager 是插件安装入口
 * (manager 是目标 D 的统一安装句柄, 带外部来源 + manifest)；exposeToWindow(windowKey) 把 api 挂到 window 上。
 *
 * 装配形状：**建 ctx → 装 canvas-base（应用底座）→ 装 canvas-data（画布会话）→ 装业务插件 → start**。
 * 原来写在这里的 15 行 `ctx.inject(...)` 已收进 `canvasDataPlugin`（core: false，可随离开画布卸掉）；
 * 宿主这里只留一处 `ctx.inject`，留给**真属于渲染层、必须由宿主在挂载时注入**的 `view`
 * （要 ResizeObserver 量 DOM、也要 attach VueFlow 后端）。
 * 注意时序：它在 `ctx.plugin(basePlugin)` **之前**注入 —— 基础插件之后装的业务插件一 start 就能
 * `ctx.get('view')` 拿到（否则从「注入即可达」退化成「PENDING」，属行为变化）。
 */
export async function createPlumeHost(opts: PlumeOptions = {}): Promise<{
  host: CanvasHostHandle
  api: PlumeApi
  manager: PluginManager
  exposeToWindow: (key?: string) => void
  /** 会话钩子登记的清理函数（离开画布时逆序执行） */
  sessionDisposers: Array<() => void>
}> {
  // dev 开关落到 ctx.isDev（决策 9 的 needs 缺项裁决要用；缺省 false = 生产语义）
  const ctx = opts.ctx ?? new Context({ dev: opts.dev ?? false })
  const ownsCtx = !opts.ctx
  /**
   * 本次装配创建的会话资源清理表（逆序执行）。
   * 共享根 Context 时任一步 await 拒绝都要把注入的服务/槽/订阅收干净，
   * 否则残留的 view 会被下一次 mount 当已有服务复用（stale view）。
   */
  const rollbackTasks: Array<() => void> = []
  if (ownsCtx) rollbackTasks.push(() => ctx.stop())

  try {
  // —— 应用底座：save / resources / 注册表容器 / 命令表 / 配置桥。
  // 根级 Provider 时由调用方传入已启动的 appBase；独立宿主则在这里就地建一份并启动。
  const ownAppBase = opts.appBase
    ? undefined
    : createCanvasAppBasePlugin({
        adapter: opts.adapter,
        nodeRegistry: opts.nodeRegistry,
        themeRegistry: opts.themeRegistry,
        persistSettings: opts.persistSettings,
      })
  // 先登记；只有等所有插件都登记完才 start（见文件末尾的启动段）。
  if (ownAppBase) ctx.plugin(ownAppBase.plugin)
  const appServices = opts.appBase?.services ?? ownAppBase!.services

  // —— 基础插件：画布会话服务（doc/selection + 复用应用级 save/resources/注册表/命令）。
  // nodeStore/edgeStore/graph/history 四个实例由 base.services 直接持有、已不再是 ctx 服务名，
  // 数据统一经 doc。工厂在调用时就建好实例（它们都不依赖 ctx），宿主要先拿到 nodeStore 才能建视口。
  // 根级已有应用底座时，这里只补画布会话，且允许卸载（core: false）。 ——
  const base = createCanvasDataPlugin({
    ...(opts.ctx
      ? {}
      : { adapter: opts.adapter, nodeRegistry: opts.nodeRegistry, themeRegistry: opts.themeRegistry }),
    appBase: appServices,
    persistSettings: opts.persistSettings,
  })
  // 根级 Context 已经 started：会话必须先热装，后面 inject view/canvas 与 slot 注册才有效。
  // 独立宿主仍走文件末尾的 plugin() + start()。
  if (opts.ctx) {
    ctx.installPlugin(base.plugin)
    rollbackTasks.push(() => {
      try {
        ctx.uninstallPlugin(CANVAS_DATA_PLUGIN_NAME)
      } catch {
        /* 已卸载则忽略 */
      }
    })
  }
  const { save, doc, nodeStore, edgeStore, resources, nodeRegistry, themeRegistry, selection, history, graph, command, nodeFactory } =
    base.services

  // —— 宿主补渲染层两件（真需要 DOM / 后端 attach，数据层给不了）——
  // 节点布局服务：读 nodeStore + 承载渲染层 ResizeObserver 实测尺寸（内存态，不落盘）
  const nodeLayout = new NodeLayoutService(nodeStore)

  // 视口服务：工厂先建空壳，CanvasHost 拿到 VueFlow 实例后 attachBackend
  const viewport = new ViewportService()
  // view：几何 + 视口的正式名字。构造时传入同一份 layout/viewport 实例，
  // 保证量测写口、视口后端与别名读的是同一份状态。
  const view = new ViewService({ nodeStore, layout: nodeLayout, viewport })
  // 根级 Context 里可能已经有上一次会话残留：卸载时统一清掉，这里只在缺的时候注入。
  const revokeView = ctx.hasService('view') ? undefined : ctx.inject('view', view)
  if (revokeView) rollbackTasks.push(revokeView)

  /*
   * 画布启动时序（服务名 canvasBoot）：插件在这里登记「换数据源」与「异步初始化」两件事，
   * 画布按同一份契约决定何时读数据、何时算构图。见 canvas-host/canvasBoot.ts。
   */
  const canvasBoot = createCanvasBoot()
  const revokeCanvasBoot = ctx.hasService('canvasBoot') ? undefined : ctx.inject('canvasBoot', canvasBoot)
  if (revokeCanvasBoot) rollbackTasks.push(revokeCanvasBoot)

  // 工具注册表（外部能力调用：文生图/图生图/文生文…）由内核 Context 构造时内置上架为 'tools'，
  // 基础插件不重复注入（同一实例由插件的 ctx.tools 与节点的 ctx.get('tools') 共享）。

  // —— 装画布会话插件（独立宿主时是 core；共享根 Context 时已在上面热装）——
  if (!opts.ctx) ctx.plugin(base.plugin)

  // —— 标准能力包（§4.5 capability / 决策 9）——
  // 组件在 ctx.nodes.attach 里写 needs:['node','zoom',…]，BaseNode 按名造实例喂给它
  // （useCapabilities() 取用）。注册在这里 = "宿主那一份默认实现"；任何插件都能注册同名能力
  // 覆盖它（order 小者赢），主题插件因此能整套换掉 —— 决策 9 的第①条。
  // 注册函数与 canvasRenderPlugin 共用；已有同 id 条目时它自己跳过，不会出现两份。
  registerStandardCapabilities(ctx)

  // —— 统一安装句柄提前建（capture ctx 即可；内部方法需 ctx started，调用时满足） ——
  // hiddenPlugins：canvas-base 是宿主自有装配（不是应用可装卸的业务插件），
  // 从 manager.list()/diagnose() 隐去 —— 画布基础服务对应用层是"环境"，不是"清单项"。
  const manager: PluginManager = createPluginManager(ctx, { hiddenPlugins: [base.name, CANVAS_APP_BASE_PLUGIN_NAME] })
  // 画布动作门面（服务名 canvas）与提示队列。
  // 提示跟随鼠标、可撤回、多持有者不互盖。
  const canvas = new CanvasService(ctx)
  const revokeCanvas = ctx.hasService('canvas') ? undefined : ctx.inject('canvas', canvas)
  if (revokeCanvas) rollbackTasks.push(revokeCanvas)
  // 节点上下状态栏的会话与模式注册：属于渲染层基础设施，**不能**住在主题插件里
  // （否则卸载主题就丢模式，这是 Spec D4 要修的真实缺陷）。业务插件启动前注入。
  const nodeToolbar = new NodeToolbarService()
  nodeToolbar.docPeek = doc
  const revokeNodeToolbar = ctx.hasService('nodeToolbar') ? undefined : ctx.inject('nodeToolbar', nodeToolbar)
  if (revokeNodeToolbar) rollbackTasks.push(revokeNodeToolbar)

  // overlay 槽的提示层随会话注册；离开画布时一并摘掉，避免共享根 ctx 上残留。
  const tipSlotId = ctx.slots.register('overlay', {
      id: 'canvas-render/tip-layer',
      order: 95,
      component: TipLayer,
      meta: { title: '鼠标提示' },
    })
  if (tipSlotId) rollbackTasks.push(() => { ctx.slots.remove('overlay', tipSlotId) })

  // 会话级服务的撤销函数（共享根 Context 时由 host.stop 调用；独立宿主由 ctx.stop 统一回收）。
  const disposeSessionServices = (): void => {
    // 撤销函数内部会核对实例身份，不会误删别人的服务。
    revokeView?.()
    revokeCanvasBoot?.()
    revokeCanvas?.()
    revokeNodeToolbar?.()
    if (tipSlotId) ctx.slots.remove('overlay', tipSlotId)
    // doc / selection 随 canvas-data 的 fiber 回收；共享根 Context 时再显式摘一次，
    // 保证离开画布后 ctx.tryGet('doc') 一定是 undefined。
    base.services.revokeDoc?.()
    base.services.revokeNodeGeometry?.()
    base.services.revokeSelection?.()
  }

  // —— 冷启动插件：manifest 模式走 applyManifest(disabled/config覆盖/同id换版本)；缺省 coldPlugins(顺序装载) ——
  if (opts.manifest) {
    // applyManifest 走 ctx.installPlugin(需 started)：先空 start，再逐项热装
    if (ctx.getState() !== 'started') await ctx.start()
    await manager.applyManifest(opts.manifest)
  } else {
    // 独立宿主：所有插件先登记再一次性 start（保持原有装载语义）。
    // 根级 Context 已经 started：新插件要热装，不能再走 plugin()。
    if (ctx.getState() === 'created') {
      for (const p of opts.coldPlugins ?? []) ctx.plugin(p)
      await ctx.start()
    } else {
      // 根级 Context 已 started：画布插件只登记一次（第一次进画布），之后每次
      // 重新进画布只恢复会话服务，由内核的 inject 依赖把 PENDING 插件唤醒。
      // 重复 installPlugin 会因重名抛错（用户实测：进画布 → 回项目页 → 再进画布就失败）。
      const registered = new Set(ctx.listPlugins())
      for (const p of opts.coldPlugins ?? []) {
        const pluginName = (p as { name?: string }).name
        if (pluginName && registered.has(pluginName)) continue
        ctx.installPlugin(p)
      }
    }
  }
  // 给命令注入执行上下文（命令内部如需 ctx.get 用服务）
  command.setContext(ctx)

  // —— 画布交互配置（「常规/画布」）：渲染宿主级声明（对齐 v1 的 VueFlow 交互开关）——
  // 在插件装载完成后、持久化桥 restore 之前 define：用户保存过的值（settingsPersist.setSavedSnapshot
  // 注入的快照）能在 define 时命中为初值；scope='canvas-render' 表明这是宿主自己的配置，
  // 与插件生命周期解耦（热卸任何插件都不回收这组声明）。
  const interactionSettings = ctx.get<SettingsStore>('settings')
  if (!interactionSettings.has('nodesDraggable')) {
    interactionSettings.define(
      CANVAS_INTERACTION_GROUP,
      CANVAS_INTERACTION_SCHEMA as unknown as Record<string, SettingSchema>,
      'canvas-render',
    )
  }

  // —— 主题色板（「外观/主题配色」+「外观/暗色主题配色」）：每个可配置颜色**亮/暗各一格** ——
  // 与上面交互配置同一套语义：渲染宿主级声明（scope='canvas-render'），热卸业务插件不回收；
  // 时序也一致：在 settingsPersist.restore 之前 define，用户已保存的配色能在 define 时命中为初值。
  defineThemePaletteSettings(interactionSettings)
  // 主题模式（亮色/暗色）也声明进 settings：与交互配置同一套语义（宿主级、scope='canvas-render'、可持久化）。
  // 时序同样在 settingsPersist.restore 之前 define，用户保存过的模式才能在 define 时命中为初值。
  defineThemeModeSetting(interactionSettings)

  // 画布通用命令（建节点 / 删选中 / 撤销 / 重做）已收进画布数据会话插件（canvas-data.apply 里的
  // ctx.effect → registerCanvasCommands），宿主不再重复注册 —— 再注册会撞命令 id 抛错。

  // 配置持久化桥（P1-5 修复）：由会话插件建好并注入 ctx（见 canvas-data → canvasBasePlugin.apply，缺省开启）。
  // 宿主这里只负责"插件装载完成之后"的那一次 restore：插件 Config 已声明完成，
  // 注入的保存快照能在 define 时命中为初值（若宿主关掉 persistSettings，桥缺席 → 不 restore）。
  const settingsPersist: SettingsPersistService | undefined = base.services.settingsPersist
  // 配置持久化桥只从 save.settings 取；handle 不再另挂一份。
  if (settingsPersist) await save.settings!.restore()

  // 色板落值：把"用户改过的那些格"写进 <html> 内联 CSS 变量（没改过的不写，CSS 侧默认值生效）。
  // 这步必须在 restore() 之后 —— 否则用户上次存的配色要等下一次改动才可见。
  const disposeThemePalette = installThemePalette(interactionSettings)
  rollbackTasks.push(disposeThemePalette)
  // 主题模式落值：把持久化的亮/暗写进 <html class="dark">。这步也必须在 restore() 之后 ——
  // 否则用户上次存的模式要等下一次改动才生效（刷新后主题回退的成因）。
  const disposeThemeMode = installThemeMode(interactionSettings)
  rollbackTasks.push(disposeThemeMode)

  // 恢复上次画布；从未保存过才跑 seedDefault（若有）。已保存的空图([])也必须原样恢复，
  // 否则用户删光节点后刷新会重新长出默认 seed。
  // 节点存 GRAPH_KEY(CanvasNode[])，边独立存 GRAPH_EDGES_KEY(CanvasEdge[])。

  /*
   * ★ 启动时序第一段：叫醒插件的画布会话钩子。
   *
   * 它们必须在**读画布之前**跑。云端插件在这里把 save 的四格换成自己的后端，
   * 于是下面那一次 save.get 读到的直接是服务器数据 —— 不存在「先读本地、再被覆盖」。
   * 钩子里真正的异步恢复不在这里等：它登记进 canvasBoot.ready，读完画布才跑。
   */
  const sessionDisposers: Array<() => void> = []
  for (const hook of opts.sessionHooks ?? []) {
    try {
      const dispose = hook.onCanvasReady(ctx)
      if (typeof dispose === 'function') {
        sessionDisposers.push(dispose)
        rollbackTasks.push(dispose)
      }
    } catch (err) {
      console.warn('[canvas-data] onCanvasReady 失败：' + hook.name, err)
    }
  }

  /*
   * ★ 启动时序第二段：跑「准备数据源」。
   * 换完之后下面那次 save.get 读到的就是最终数据 —— 没有「先写本地再覆盖」那两遍。
   */
  await canvasBoot.runBeforeRestore()
  const saved = await save.get<CanvasNode[]>(GRAPH_KEY, 'canvas')
  const savedEdges = await save.get<CanvasEdge[]>(GRAPH_EDGES_KEY, 'canvas')
  // 关键判定：saved === undefined 才是"从未保存"，不应与"保存了空数组"混为一谈。
  const hasStoredGraph = saved !== undefined
  const restoreEdges: CanvasEdge[] = savedEdges ?? []
  if (hasStoredGraph) {
    const nodes = saved ?? []
    // 资源 URL 只在当前页面有效。先按持久化的 resourceId 重建各媒体字段的可用地址；
    // 找不到资源时删掉失效地址，避免挂载媒体元素后触发控制台 ERR_FILE_NOT_FOUND。
    // 判定收在 canvas-data 的 restoreNodeMediaUrls（视频/图片/全景各写哪个字段有单一来源）。
    await restoreNodeMediaUrls(nodes, async (resourceId, kind) => resources.restore?.(resourceId, kind))
    // 存量修复：老画布可能引用别的画布 / 外站。把字节复制进本画布，换成自己的引用；
    // 修不好的清掉字段并汇总提示 —— 画布就是文件夹，不能继续指向别人的目录。
    const adopted = await adoptNodeResources(nodes, {
      isForeign: (v) => resources.isForeign(v),
      adopt: (v, o) => resources.adopt(v, o),
      normalize: (v) => resources.normalizeRef(v),
    })
    if (adopted.adopted > 0) {
      // 落盘一份修好的图：下次打开不必再搬一遍。
      save.set(GRAPH_KEY, adopted.nodes, 'canvas')
    }
    if (adopted.failed.length > 0) {
      const notify = ctx.tryGet<{ error?: (m: string) => void; warning?: (m: string) => void }>('notify')
      notify?.warning?.('有 ' + adopted.failed.length + ' 个资源无法迁入本画布，已显示为空')
      console.warn('[resources] 有资源无法迁入本画布：', adopted.failed)
    }
    nodeStore.replaceAll(adopted.nodes)
    edgeStore.replaceAll(restoreEdges ?? [])
  } else if (opts.seedDefault) {
    const seeded = opts.seedDefault()
    nodeStore.replaceAll(seeded)
    edgeStore.replaceAll(restoreEdges ?? [])
  }
  /*
   * 把「这次到底读到了什么」记进启动时序服务：插件要用它判断「服务器上还没有这张画布」
   * （首次上云），而不是自己再 GET 一遍 —— 同一份数据读两次会拿到不同版本，判断也就不可靠。
   * 记的是**读进来并已重建媒体地址**的最终节点，插件可以当作“画布里现在就长这样”。
   */
  canvasBoot.setRestoreResult({
    nodes: nodeStore.getNodes(),
    edges: edgeStore.getEdges(),
  })

  /** exposeToWindow 挂载的 window key（host.stop 时自动清理，防旧 API 残留） */
  let exposedWindowKey: string | null = null

  const host: CanvasHostHandle = {
    ctx,
    manager,
    save,
    doc,
    nodeStore,
    edgeStore,
    nodeRegistry,
    themeRegistry,
    selection,
    command,
    history,
    nodeFactory,
    graph,
    view,
    resources,
    stop: () => {
      // 停用前先把脏队列捕获进 flush 的批量快照（同步完成），再停内核，避免最后未落盘的写入丢失。
      // flush 会同步把 dirty 快照进本地 batch，故即使调用方不 await，数据也已进入落盘流程。
      void save.flush()
      // 色板：解除订阅 + 清掉内联覆盖（否则"幽灵变量"会挡住下一个主题）
      disposeThemePalette()
      disposeThemeMode()
      settingsPersist?.dispose()
      resources.dispose()
      // P1-16：停用即清理 window 暴露的 API 句柄（防旧画布残留可被误调）
      if (exposedWindowKey) {
        const w = globalThis as Record<string, unknown>
        if (w[exposedWindowKey] === api) delete w[exposedWindowKey]
        exposedWindowKey = null
      }
      // 共享根 Context 时，画布宿主只卸自己那一层（会话/渲染服务/插槽），不关整个应用。
      if (ownsCtx) {
        ctx.stop()
      } else {
        disposeSessionServices()
        ctx.uninstallPlugin(CANVAS_DATA_PLUGIN_NAME)
      }
    },
  }

  const api: PlumeApi = {
    installPlugin: (mod) => ctx.installPlugin(mod),
    uninstallPlugin: (name) => ctx.uninstallPlugin(name),
    reloadPlugin(name, nextMod) {
      // 核心插件不可热替换（决策 1，与 manager.reload 同一处理）：卸不动就**明确抛错并停下**。
      // 旧写法是"卸（被拦、静默 false）→ 继续装新"，旧插件还在时继续装只会抛一句
      // "[core] Duplicate plugin name" —— 错误信息指向别处，最难查。HMR 走的就是这个入口。
      const verdict = ctx.canUninstall(name)
      if (!verdict.ok && verdict.reason === 'core') {
        throw new Error(
          `[host] core plugin cannot be uninstalled: "${name}" (reloadPlugin)`,
        )
      }
      ctx.uninstallPlugin(name) // 卸旧（回收副作用/注册）
      if (nextMod) ctx.installPlugin(nextMod) // 装新
    },
    // 对外插件清单 = 业务插件。宿主自有装配（canvas-base）是"环境"不是"清单项"，
    // 从门面隐去 —— 与本文件原先的对外契约（默认空清单）逐字一致。
    listPlugins: () =>
      ctx.listPlugins().filter((n) => n !== base.name && n !== CANVAS_APP_BASE_PLUGIN_NAME),
    inspectPlugins: () => ctx.inspectPlugins(),
    getContext: () => ctx,
    getRegistry: () => nodeRegistry,
    getNodeStore: () => nodeStore,
    getEdgeStore: () => edgeStore,
    getGraph: () => graph,
    getHost: () => host,
  }

  const exposeToWindow = (key = 'Plume') => {
    const w = globalThis as Record<string, unknown>
    w[key] = api
    exposedWindowKey = key // 记录供 stop 清理
  }

  return { host, api, manager, exposeToWindow, sessionDisposers }
  } catch (err) {
    // 中途失败（如 save.get 拒绝）：把本次挂到共享根 Context 上的服务、槽、订阅与钩子全部收回，
    // 下一次 mount 才能拿到干净的 ctx（不会复用上一次残留的 view）。
    for (const task of rollbackTasks.reverse()) {
      try {
        task()
      } catch {
        /* 单项回滚失败不掩盖原始错误 */
      }
    }
    throw err
  }
}
