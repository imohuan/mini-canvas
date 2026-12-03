/**
 * node-video 装配 smoke：装插件不抛、video 服务与节点类型注册、三段展示注册、命令齐全、可建可卸。
 *
 * 段注册断言的是"用户看得见的行为"：装了插件之后，视频节点除了内容，还应带顶部操作条与底部剪辑栏
 * —— 壳（BaseNode）只渲染已注册的段，所以"段在不在"直接决定按钮会不会出现。
 */
import { describe, it, expect } from 'vitest'
import { Context, NodeStore, EdgeStore, Selection, History, GraphDocument, createDocService } from '@plume-canvas/canvas-data'
import { CommandRegistry } from '@plume-canvas/kernel'
import { NodeFactory, NodeRegistry, ThemeRegistry, resolveSegment } from '@plume-canvas/canvas-data'
import { nodeVideoPlugin, VIDEO_NODE_TYPE } from '../nodeVideoPlugin'
import { isClipping, isCropping } from '../videoSession'

function boot(
  opts: {
    toolbarStub?: { enter(nodeId: string, modeId: string): void; exit(nodeId: string): void }
    /** 假的视频元数据读取（null = 读不到）；不给就用真实浏览器端口（node 下返回 null） */
    videoMeta?: { width: number; height: number; duration: number } | null
  } = {},
) {
  const ctx = new Context()
  const nodeStore = new NodeStore()
  const edgeStore = new EdgeStore()
  const selection = new Selection()
  ctx.inject('selection', selection)
  const history = new History({
    snapshot: () => ({
      nodes: JSON.parse(JSON.stringify(nodeStore.getNodes())),
      edges: JSON.parse(JSON.stringify(edgeStore.getEdges())),
    }),
    restore: (g: { nodes: unknown[]; edges: unknown[] }) => {
      nodeStore.replaceAll(g.nodes as never)
      edgeStore.replaceAll(g.edges as never)
    },
  })
  // 5c：数据那一格只有 doc 一个名字（四个老服务名已下线）
  ctx.inject('doc', createDocService({ nodeStore, edgeStore, graph: new GraphDocument(nodeStore, edgeStore, selection, history), history }))
  ctx.inject('command', new CommandRegistry())
  ctx.inject('nodeFactory', new NodeFactory())
  ctx.inject('nodeRegistry', new NodeRegistry())
  ctx.inject('themeRegistry', new ThemeRegistry())
  ctx.inject('settings', { get: () => undefined })
  // 可选的 nodeToolbar 桩：要在装插件**之前**上架（apply 里当场取用，晚注入就取不到）
  if (opts.toolbarStub) {
    ctx.provide('nodeToolbar', {
      registerMode: () => {},
      enter: opts.toolbarStub.enter,
      exit: opts.toolbarStub.exit,
    })
  }
  // 资源库（内存版）：上传命令要把字节存进来、并拿回可用地址 —— 与真实宿主同一条路
  const resourceBlobs = new Map<string, Blob>()
  let resSeq = 0
  ctx.inject('resources', {
    async put(blob: Blob) {
      resSeq += 1
      const ref = 'res-' + resSeq
      resourceBlobs.set(ref, blob)
      return ref
    },
    async resolve(ref: string) {
      return resourceBlobs.has(ref) ? 'blob:resolved-' + ref : undefined
    },
  })
  if ('videoMeta' in opts) {
    // 只替换读元数据这一个端口，服务其它行为保持真实
    ctx.provide('videoTransform', { readMeta: async () => opts.videoMeta ?? null })
  }
  ctx.plugin(nodeVideoPlugin)
  return { ctx, nodeStore }
}

describe('node-video 装配 smoke', () => {
  /**
   * 用户 2026-11-11：从资源面板拖入视频，节点先按默认 480×320 画出来，
   * 上下留黑边；要平移缩放一次才恢复。拖入路径必须在**建节点时**就带上真实宽高。
   */
  it('addVideoNodeWithMeta：建节点即带真实宽高与等比卡片尺寸（一次撤销退干净）', async () => {
    const { ctx, nodeStore } = boot({ videoMeta: { width: 1280, height: 720, duration: 10 } })
    await ctx.start()
    const svc = ctx.get<{ addVideoNodeWithMeta(p: { x: number; y: number }, url: string, name?: string): Promise<string> }>('video')
    const id = await svc.addVideoNodeWithMeta({ x: 10, y: 20 }, '/api/assets/files/a.mp4', '视频 A.mp4')
    const node = nodeStore.getNode(id)!
    expect(node.data.videoWidth).toBe(1280)
    expect(node.data.videoHeight).toBe(720)
    expect(node.data.videoName).toBe('视频 A.mp4')
    // 1280×720 → 560×315：卡片一建出来就是视频比例，不用等内容组件补
    expect(node.size).toEqual({ w: 560, h: 315 })
    expect('cardWidth' in node.data).toBe(false)
    ctx.stop()
  })

  it('addVideoNodeWithMeta：元数据读不到 → 只写地址，不猜尺寸', async () => {
    const { ctx, nodeStore } = boot({ videoMeta: null })
    await ctx.start()
    const svc = ctx.get<{ addVideoNodeWithMeta(p: { x: number; y: number }, url: string, name?: string): Promise<string> }>('video')
    const id = await svc.addVideoNodeWithMeta({ x: 0, y: 0 }, '/api/assets/files/b.mp4')
    const node = nodeStore.getNode(id)!
    expect(node.data.url).toBe('/api/assets/files/b.mp4')
    expect(node.data.videoWidth).toBeUndefined()
    // 元数据读不出 → 保持类型默认尺寸，不猜
    expect(node.size).toEqual({ w: 480, h: 320 })
    ctx.stop()
  })

  it('插件可装配启动；video 服务上架、节点类型注册、可经 factory 建节点', async () => {
    const { ctx, nodeStore } = boot()
    await ctx.start()
    expect(ctx.get('video')).toBeTruthy()
    expect(nodeStore.types.has(VIDEO_NODE_TYPE)).toBe(true)
    const factory = ctx.get<{ create(t: string, p: { x: number; y: number }): string }>('nodeFactory')
    const id = factory.create(VIDEO_NODE_TYPE, { x: 5, y: 6 })
    expect(id).toBeTruthy()
    const node = nodeStore.getNode(id)!
    expect(node.type).toBe('video')
    expect(node.position).toEqual({ x: 5, y: 6 })
    ctx.stop()
  })

  it('展示段注册：in + over:inset；上栏改由 nodeToolbar 的默认模式提供', async () => {
    const { ctx } = boot()
    await ctx.start()
    const registry = ctx.get<NodeRegistry>('nodeRegistry')
    expect(resolveSegment(registry, VIDEO_NODE_TYPE, 'in')).toBeTruthy()
    expect(resolveSegment(registry, VIDEO_NODE_TYPE, 'over:inset')).toBeTruthy()
    // 2026-10-29 重构：上栏不再走节点类型的 out:top 段，改注册成 nodeToolbar 的默认模式
    // （与裁剪/扩展共用同一条解析链路，避免同一位置出现两套栏）。
    expect(resolveSegment(registry, VIDEO_NODE_TYPE, 'out:top')).toBeUndefined()
    expect(resolveSegment(registry, VIDEO_NODE_TYPE, 'out:bottom')).toBeUndefined()
    // 壳没注册的区域不该凭空多出来
    expect(resolveSegment(registry, VIDEO_NODE_TYPE, 'title')).toBeUndefined()
    ctx.stop()
  })

  it('十一条视频命令都注册（按钮与命令共用同一批实现）', async () => {
    const { ctx } = boot()
    await ctx.start()
    const ids = ctx.get<{ list(): Array<{ id: string }> }>('command').list().map((c) => c.id)
    for (const id of [
      'video:upload',
      'video:crop',
      'video:crop-confirm',
      'video:crop-cancel',
      'video:reset-crop',
      'video:clip',
      'video:clip-confirm',
      'video:clip-cancel',
      'video:reset-clip',
      'video:capture-frame',
      'video:download',
    ]) {
      expect(ids).toContain(id)
    }
    ctx.stop()
  })

  it('缺 nodeId / rect 的节点级命令安全 no-op（不崩、不误写）', async () => {
    const { ctx } = boot()
    await ctx.start()
    const command = ctx.get<{ execute(id: string, ...payload: unknown[]): unknown }>('command')
    expect(await command.execute('video:upload', {})).toBe(false)
    expect(command.execute('video:crop', {})).toBe(false)
    // crop-confirm 现在会先问后台能否真裁剪（异步）→ 必须 await 才拿得到布尔值
    expect(await command.execute('video:crop-confirm', {})).toBe(false)
    expect(await command.execute('video:crop-confirm', { nodeId: 'x' })).toBe(false)
    expect(command.execute('video:clip', {})).toBe(false)
    // clip-confirm 现在会先问后台能否真剪辑（异步）→ 必须 await 才拿得到布尔值
    expect(await command.execute('video:clip-confirm', { nodeId: 'x', start: 0 })).toBe(false)
    // 截图命令是 async（要解码视频取帧）→ 返回 Promise，故 await 后判值
    expect(await command.execute('video:capture-frame', {})).toBe(false)
    // 下载命令改成 async（要先按 resourceId 解析地址）→ await 后判值
    expect(await command.execute('video:download', {})).toBe(false)
    expect(command.execute('video:reset-crop', {})).toBe(false)
    ctx.stop()
  })

  it('video.upload 命令与按钮同一条路：给 file 时字节进资源库、节点写 resolve 出来的地址', async () => {
    const { ctx, nodeStore } = boot()
    await ctx.start()
    const factory = ctx.get<{ create(t: string, p: { x: number; y: number }): string }>('nodeFactory')
    const id = factory.create(VIDEO_NODE_TYPE, { x: 0, y: 0 })
    const command = ctx.get<{ execute(id: string, payload?: unknown): unknown }>('command')
    const file = new File(['x'], 'clip.mp4', { type: 'video/mp4' })
    // 命令路径直接给 file（不开系统选文件框）；transform 不注入 = 用真实实现，非浏览器环境读元数据安全返回 null
    expect(await command.execute('video:upload', { nodeId: id, file })).toBe(true)
    const data = nodeStore.getNode(id)!.data
    expect(data.url).toBe('blob:resolved-res-1')
    expect(data.resourceId).toBe('res-1')
    expect(data.videoName).toBe('clip.mp4')
    ctx.stop()
  })

  it('裁剪/剪辑会话命令开关一致：open 置位、cancel 复位', async () => {
    const { ctx } = boot()
    await ctx.start()
    const command = ctx.get<{ execute(id: string, ...payload: unknown[]): unknown }>('command')
    expect(command.execute('video:crop', { nodeId: 'n1' })).toBe(true)
    expect(isCropping('n1')).toBe(true)
    expect(command.execute('video:crop-cancel', { nodeId: 'n1' })).toBe(true)
    expect(isCropping('n1')).toBe(false)

    expect(command.execute('video:clip', { nodeId: 'n1' })).toBe(true)
    expect(isClipping('n1')).toBe(true)
    // 进入剪辑会自动退掉裁剪（一个节点同时只有一种覆盖层）
    expect(isCropping('n1')).toBe(false)
    expect(command.execute('video:clip-cancel', { nodeId: 'n1' })).toBe(true)
    expect(isClipping('n1')).toBe(false)
    ctx.stop()
  })

  it('剪辑会话把底栏切到 video/clip 模式（顶栏点「剪辑时长」后能看到胶片条）', async () => {
    const entered: Array<{ nodeId: string; modeId: string }> = []
    const exited: string[] = []
    const { ctx } = boot({
      toolbarStub: {
        enter: (nodeId: string, modeId: string) => void entered.push({ nodeId, modeId }),
        exit: (nodeId: string) => void exited.push(nodeId),
      },
    })
    await ctx.start()
    const command = ctx.get<{ execute(id: string, ...payload: unknown[]): unknown }>('command')
    command.execute('video:clip', { nodeId: 'n1' })
    // onOverlayModeChange 走 Vue 的 watch（默认 pre 刷新），等一拍微任务
    await Promise.resolve()
    await Promise.resolve()
    expect(entered.at(-1)).toEqual({ nodeId: 'n1', modeId: 'video/clip' })
    command.execute('video:clip-cancel', { nodeId: 'n1' })
    await Promise.resolve()
    await Promise.resolve()
    expect(exited.at(-1)).toBe('n1')
    ctx.stop()
  })

  it('本包 Config 声明进 settings 单一数据源：最短边 / 最长边 + 最短剪辑时长', async () => {
    const { ctx } = boot()
    await ctx.start()
    const settings = ctx.get<{
      has(key: string): boolean
      get(key: string): unknown
      groupOf(group: string): Array<{ key: string }>
      set(key: string, value: number): boolean
    }>('settings')
    // 键名带本包前缀（内核 settings 全局同一张表、先声明者独占，通用名会跟别的插件打架）
    expect(settings.has('videoCardMinShortSide')).toBe(true)
    expect(settings.has('videoCardMaxLongSide')).toBe(true)
    expect(settings.has('videoFitMaxWidth')).toBe(false)
    expect(settings.has('videoMinClipDuration')).toBe(true)
    expect(settings.get('videoCardMinShortSide')).toBe(120)
    expect(settings.get('videoCardMaxLongSide')).toBe(560)
    // 分组落在既有一级分类下（布局 / 节点），不新立无主分类
    expect(settings.groupOf('布局/视频节点尺寸').map((i) => i.key).sort()).toEqual([
      'videoCardMaxLongSide',
      'videoCardMinShortSide',
      'videoDefaultHeight',
      'videoDefaultWidth',
      'videoLoadingResetSize',
    ])
    expect(settings.groupOf('节点/视频剪辑').map((i) => i.key)).toEqual([
      'videoMinClipDuration',
      'videoClipSnapStep',
      'videoClipSnapRadius',
      'videoClipLoop',
    ])
    ctx.stop()
  })

  it('设置里的最短边 / 最长边一改，画布上已有视频节点立刻重算（实时生效）', async () => {
    const { ctx, nodeStore } = boot()
    await ctx.start()
    const id = nodeStore.addNode(VIDEO_NODE_TYPE, { x: 0, y: 0 })
    nodeStore.updateNode(id, { data: { videoWidth: 1920, videoHeight: 1080 }, size: { w: 560, h: 315 } })
    expect(nodeStore.getNode(id)!.size).toEqual({ w: 560, h: 315 })
    ctx.settings.set('videoCardMaxLongSide', 400)
    expect(nodeStore.getNode(id)!.size).toEqual({ w: 400, h: 225 })
    ctx.settings.set('videoCardMinShortSide', 300)
    // 16:9 的短边撑到 300 → 533×300（最长边允许超 400）
    expect(nodeStore.getNode(id)!.size).toEqual({ w: 533, h: 300 })
    ctx.stop()
  })

  it('卸载后类型与区域一起回收（无残留）', async () => {
    const { ctx, nodeStore } = boot()
    await ctx.start()
    expect(nodeStore.types.has(VIDEO_NODE_TYPE)).toBe(true)
    const registry = ctx.get<NodeRegistry>('nodeRegistry')
    ctx.uninstallPlugin('video')
    expect(nodeStore.types.has(VIDEO_NODE_TYPE)).toBe(false)
    expect(resolveSegment(registry, VIDEO_NODE_TYPE, 'in')).toBeUndefined()
    expect(ctx.get('video')).toBeFalsy()
    ctx.stop()
  })

  it('连接约束：输出口产 video，输入口收文本、音频、图片、视频（供生成参考素材）', async () => {
    const { ctx, nodeStore } = boot()
    await ctx.start()
    const def = nodeStore.types.get(VIDEO_NODE_TYPE)!
    expect(def.outputs?.[0]?.contentType).toBe('video')
    expect(def.inputs?.[0]?.acceptsTypes).toEqual(
      expect.arrayContaining(['text', 'audio', 'image', 'video']),
    )
    ctx.stop()
  })

  it('类型级能力：保留卡片边框（不再 frameless）+ 不支持 resize（与 v1 一致）', async () => {
    const { ctx, nodeStore } = boot()
    await ctx.start()
    const def = nodeStore.types.get(VIDEO_NODE_TYPE)!
    // 2026-10-12 用户口径：空视频 / 白底画面与画布背景糊在一起，必须靠外壳的 1px 边框看出节点边界。
    // 以前这里声明 frameless: true（画面铺满、去掉那圈缝），现在不声明 = 走 BaseNode 的默认边框。
    // 别改回 true：改了视频节点就又变成"看不见边界的一块白"。
    expect(def.frameless).toBeFalsy()
    // 视频卡片尺寸由画面比例决定（进视频/裁剪/恢复各改一次），不提供手动拖柄：
    // 与 v1 VideoNodePlugin 的 `resizable: false` 对齐，别改回去。
    expect(def.resizable).toBe(false)
    ctx.stop()
  })
})
