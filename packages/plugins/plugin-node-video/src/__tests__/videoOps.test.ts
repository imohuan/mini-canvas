/**
 * videoOps 的行为契约（真实内核服务 + 假视频加工端口）。
 *
 * 为什么用真实内核：这些操作的要害在"写回"——必须走 graph 唯一写入口、必须**一次写完**
 * （一次操作 = 一条撤销记录）、必须真的落进 nodeStore。用假 store 就验不到这些。
 * 视频解码/截图是浏览器专属，故经 VideoTransform 端口注入假实现。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  Context,
  createDocService,
  EdgeStore,
  GraphDocument,
  History,
  NodeStore,
  Selection,
  type CanvasEdge,
} from '@plume-canvas/canvas-data'
import { CommandRegistry } from '@plume-canvas/kernel'
import {
  captureFrameNode,
  clipVideo,
  createVideoOps,
  cropVideo,
  displaySizeOf,
  videoTitleExtra,
  downloadVideoNode,
  loadVideo,
  readVideoSummary,
  resetClip,
  resetCrop,
  uploadVideo,
  type ServiceGetter,
  type VideoTransform,
} from '../videoOps'

/**
 * 空服务表：模拟"什么服务都没注入"的极简宿主。
 * 这里的断言是"读写都安全降级、不抛"，所以取什么服务都必须拿不到。
 */
const noServices: ServiceGetter = {
  get: (() => undefined) as ServiceGetter['get'],
  tryGet: (() => undefined) as ServiceGetter['tryGet'],
}

/**
 * 起一个带真实内核服务的 ctx（含 video/image 两个类型）。
 * @param opts.withResources 是否注入内存版资源库（默认注入）；false = 极简宿主（上传该回落 objectURL）
 */
function makeCtx(opts: { withResources?: boolean; withImage?: boolean } = {}) {
  const ctx = new Context()
  const nodeStore = new NodeStore()
  nodeStore.registerType({ type: 'video', label: '视频', defaultSize: { w: 480, h: 320 } })
  nodeStore.registerType({ type: 'image', label: '图片', defaultSize: { w: 320, h: 240 } })
  const edgeStore = new EdgeStore()
  const selection = new Selection()
  ctx.inject('selection', selection)
  const history = new History({
    snapshot: () => ({
      nodes: JSON.parse(JSON.stringify(nodeStore.getNodes())),
      edges: JSON.parse(JSON.stringify(edgeStore.getEdges())) as CanvasEdge[],
    }),
    restore: (g: { nodes: unknown[]; edges: unknown[] }) => {
      nodeStore.replaceAll(g.nodes as never)
      edgeStore.replaceAll(g.edges as never)
    },
  })
  const graph = new GraphDocument(nodeStore, edgeStore, selection, history)
  // 5c：数据那一格只有 doc 一个名字（四个老服务名已下线）
  ctx.inject('doc', createDocService({ nodeStore, edgeStore, graph, history }))
  ctx.inject('command', new CommandRegistry())
  ctx.inject('settings', { get: () => undefined })
  /**
   * 图片节点插件（简化版）：只实现“按资源引用建节点”这一条公开入口。
   *
   * 截图不再自己往 image 的 data 里写字段 —— 它只递位置 + 引用 + 元数据，
   * 由图片类型决定写什么。这个桩就是那条契约的对端。
   */
  if (opts.withImage !== false) {
    ctx.inject('image', {
      addImageNodeFromResource(
        position: { x: number; y: number },
        resourceId: string,
        meta?: { name?: string; width?: number; height?: number },
      ): string {
        const doc = ctx.get<{
          transaction<T>(reason: string, fn: (tx: {
            createNode(t: string, p: { x: number; y: number }, d?: Record<string, unknown>): string
          }) => T): T
        }>('doc')
        const data: Record<string, unknown> = { resourceId }
        if (meta?.name) data.imageName = meta.name
        if (meta?.width) data.imageWidth = meta.width
        if (meta?.height) data.imageHeight = meta.height
        return doc.transaction('add-image-node', (tx) => tx.createNode('image', position, data))
      },
    })
  }
  if (opts.withResources !== false) {
    // 资源库（内存版）：上传/截图要把字节存进来、并拿回可用地址 —— 与真实宿主同一条路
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
  }
  return { ctx, nodeStore, edgeStore, history, graph }
}

/** 假视频端口：确定性，不碰 DOM */
function fakeTransform(over: Partial<VideoTransform> = {}): VideoTransform {
  return {
    readMeta: async () => ({ width: 1280, height: 720, duration: 12 }),
    captureFrame: async () => ({ dataUrl: 'data:image/png;base64,AAAA', width: 640, height: 360 }),
    download: () => true,
    pickFile: async () => null,
    objectUrl: () => 'blob:video-1',
    ...over,
  }
}

/** 建一个 video 节点并返回 id */
function makeNode(nodeStore: NodeStore, data: Record<string, unknown> = {}): string {
  nodeStore.addNodes([{ id: 'v1', type: 'video', position: { x: 100, y: 100 }, data }])
  return 'v1'
}

let env: ReturnType<typeof makeCtx>
beforeEach(() => {
  env = makeCtx()
})

describe('loadVideo：载入视频', () => {
  it('写 url + 名字 + 尺寸 + 时长 + 大小，并让卡片跟视频比例', async () => {
    const id = makeNode(env.nodeStore)
    const ops = createVideoOps(env.ctx)
    const ok = await loadVideo(ops, id, 'blob:v', { name: 'a.mp4', size: 2048 }, undefined, fakeTransform())
    expect(ok).toBe(true)
    const data = env.nodeStore.getNode(id)!.data
    expect(data.url).toBe('blob:v')
    expect(data.videoName).toBe('a.mp4')
    expect(data.videoSize).toBe(2048)
    expect(data.videoWidth).toBe(1280)
    expect(data.videoHeight).toBe(720)
    expect(data.videoDuration).toBe(12)
    // 1280×720 → 560×315（等比 + 封顶 560×360）
    expect(env.nodeStore.getNode(id)!.size).toEqual({ w: 560, h: 315 })
    expect('cardWidth' in data).toBe(false)
  })

  it('换视频会清掉旧的裁剪框与剪辑范围（它们属于上一段视频）', async () => {
    const id = makeNode(env.nodeStore, {
      url: 'blob:old',
      cropRect: { x: 10, y: 10, width: 100, height: 100 },
      clipStart: 2,
      clipEnd: 5,
    })
    const ops = createVideoOps(env.ctx)
    await loadVideo(ops, id, 'blob:new', undefined, undefined, fakeTransform())
    const data = env.nodeStore.getNode(id)!.data
    expect(data.cropRect).toBeUndefined()
    expect(data.clipStart).toBeUndefined()
    expect(data.clipEnd).toBeUndefined()
  })

  it('元数据读不出来 → 只写 url、不写尺寸（不猜一个数字）', async () => {
    const id = makeNode(env.nodeStore)
    const ops = createVideoOps(env.ctx)
    await loadVideo(ops, id, 'blob:v', undefined, undefined, fakeTransform({ readMeta: async () => null }))
    const data = env.nodeStore.getNode(id)!.data
    expect(data.url).toBe('blob:v')
    expect(data.videoWidth).toBeUndefined()
    // 元数据读不出 → 尺寸保持建节点时的类型默认，不猜
    expect(env.nodeStore.getNode(id)!.size).toEqual({ w: 480, h: 320 })
  })

  it('整个载入只记一条撤销记录（一次撤销退干净）', async () => {
    const id = makeNode(env.nodeStore)
    const ops = createVideoOps(env.ctx)
    const before = env.history.canUndo()
    expect(before).toBe(false)
    await loadVideo(ops, id, 'blob:v', { name: 'a.mp4' }, undefined, fakeTransform())
    expect(env.history.canUndo()).toBe(true)
    env.history.undo()
    // 一次撤销把 url / 名字 / 尺寸全部退回 —— 不是"退半步"
    expect(env.nodeStore.getNode(id)!.data.url).toBeUndefined()
    expect(env.nodeStore.getNode(id)!.size).toEqual({ w: 480, h: 320 })
  })

  it('节点不存在 / 地址为空 → false，且不写库', async () => {
    const ops = createVideoOps(env.ctx)
    expect(await loadVideo(ops, 'missing', 'blob:v', undefined, undefined, fakeTransform())).toBe(false)
    const id = makeNode(env.nodeStore)
    expect(await loadVideo(ops, id, '', undefined, undefined, fakeTransform())).toBe(false)
    expect(env.nodeStore.getNode(id)!.data.url).toBeUndefined()
  })
})

describe('uploadVideo：文件 → 资源库地址 → 载入', () => {
  /*
   * 用户 2026-12-04：上传期间视频卡片上下多出黑边。
   * 根因是那一刻还拿不到宽高，卡片停在类型默认 480×320（3:2），而视频是 16:9；
   * 现在上传一开始就用**本地文件**量一次，卡片当场就是画面比例。
   */
  it('★ 上传一开始就按本地文件的宽高定卡片尺寸（不留黑边）', async () => {
    const id = makeNode(env.nodeStore)
    const ops = createVideoOps(env.ctx)
    // 本地读到的尺寸故意与"资源库地址"不同，验证用的是本地那份
    const transform = fakeTransform({
      readMeta: async (url: string) =>
        url === 'blob:video-1' ? { width: 640, height: 360, duration: 3 } : { width: 1280, height: 720, duration: 12 },
    })
    let firstSizeSeen: { w: number; h: number } | undefined
    const baseMeasured = ops.writeMeasured
    ops.writeMeasured = (nodeId, data, size) => {
      baseMeasured?.(nodeId, data, size)
      if (firstSizeSeen === undefined && size) firstSizeSeen = size
    }
    await uploadVideo(ops, id, new File(['x'], 'clip.mp4', { type: 'video/mp4' }), transform)
    // 640×360 按最长边 560 → 560×315（16:9）
    expect(firstSizeSeen).toEqual({ w: 560, h: 315 })
    expect(env.nodeStore.getNode(id)!.data.videoWidth).toBe(1280)
  })

  it('上传分两段：先“上传中”，再“加载中”，成功后清掉加载态', async () => {
    const id = makeNode(env.nodeStore)
    const ops = createVideoOps(env.ctx)
    const frames: Array<Record<string, unknown>> = []
    const base = ops.writeRuntime
    ops.writeRuntime = (nodeId: string, data: Record<string, unknown>) => {
      if (data.runState) frames.push(data.runState as Record<string, unknown>)
      base?.(nodeId, data)
    }
    await uploadVideo(ops, id, new File(['x'], 'clip.mp4', { type: 'video/mp4' }), fakeTransform())
    expect(frames.map((f) => f.label)).toEqual(['上传中', '加载中', undefined])
    expect((env.nodeStore.getNode(id)!.data.runState as { status?: string }).status).toBe('done')
  })
  it('有资源库时节点里写 resolve 出来的地址（不是 blob: 临时地址），文件信息一次写完', async () => {
    const id = makeNode(env.nodeStore)
    const ops = createVideoOps(env.ctx)
    const file = new File(['x'], 'clip.mp4', { type: 'video/mp4' })
    const ok = await uploadVideo(ops, id, file, fakeTransform())
    expect(ok).toBe(true)
    const data = env.nodeStore.getNode(id)!.data
    // 资源库地址（本地是资源库重建的地址、云端是同源 URL）；**不是** transform.objectUrl 的 blob: 兜底
    expect(data.url).toBe('blob:resolved-res-1')
    expect(data.url).not.toBe('blob:video-1')
    expect(data.videoName).toBe('clip.mp4')
    expect(data.resourceId).toBe('res-1')
    /*
     * 一次撤销退回上传前：resourceId 与画面尺寸一起退。
     * url 可能还留着上传第一步写的本地预览地址（blob:，运行态写入、不进历史）——
     * 那是用户 2026-12-04 要求的"先显示本地资源"，不代表作品内容。
     */
    env.history.undo()
    expect(env.nodeStore.getNode(id)!.data.resourceId).toBeUndefined()
    /*
     * videoWidth 不断言为空：上传第一步会用**本地文件**量一次宽高（用户 2026-12-04 要求
     * 上传期间卡片就是画面比例），那份是 measured 写入、不进历史，撤销后仍在。
     * 作品内容的退步看 resourceId。
     */
  })

  it('没有资源库服务（极简宿主）→ 回落 objectURL，不崩、不写 resourceId', async () => {
    const bare = makeCtx({ withResources: false })
    bare.nodeStore.addNodes([{ id: 'v1', type: 'video', position: { x: 0, y: 0 }, data: {} }])
    const ops = createVideoOps(bare.ctx)
    const ok = await uploadVideo(ops, 'v1', new File(['x'], 'a.mp4'), fakeTransform())
    expect(ok).toBe(true)
    const data = bare.nodeStore.getNode('v1')!.data
    expect(data.url).toBe('blob:video-1')
    expect(data.resourceId).toBeUndefined()
  })

  it('拿不到任何地址（无资源库且 objectURL 也拿不到）→ false，不写库', async () => {
    const bare = makeCtx({ withResources: false })
    bare.nodeStore.addNodes([{ id: 'v1', type: 'video', position: { x: 0, y: 0 }, data: {} }])
    const ops = createVideoOps(bare.ctx)
    const ok = await uploadVideo(ops, 'v1', new File(['x'], 'a.mp4'), fakeTransform({ objectUrl: () => '' }))
    expect(ok).toBe(false)
    expect(bare.nodeStore.getNode('v1')!.data.url).toBeUndefined()
  })

  it('上传成功换回资源库地址后释放本地 objectURL', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      const id = makeNode(env.nodeStore)
      const ops = createVideoOps(env.ctx)
      const ok = await uploadVideo(ops, id, new File(['x'], 'clip.mp4'), fakeTransform({ objectUrl: () => 'blob:local-video' }))
      expect(ok).toBe(true)
      expect(env.nodeStore.getNode(id)!.data.url).toBe('blob:resolved-res-1')
      expect(revoke).toHaveBeenCalledWith('blob:local-video')
    } finally {
      revoke.mockRestore()
    }
  })

  it('无资源库回落时复用同一个 localUrl（不重复创建 objectURL）', async () => {
    const bare = makeCtx({ withResources: false })
    bare.nodeStore.addNodes([{ id: 'v1', type: 'video', position: { x: 0, y: 0 }, data: {} }])
    let created = 0
    const ops = createVideoOps(bare.ctx)
    const ok = await uploadVideo(ops, 'v1', new File(['x'], 'a.mp4'), fakeTransform({
      objectUrl: () => { created += 1; return 'blob:local-only' },
    }))
    expect(ok).toBe(true)
    expect(created).toBe(1)
    expect(bare.nodeStore.getNode('v1')!.data.url).toBe('blob:local-only')
  })

  it('上传报错时释放本地 objectURL 并写失败态', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      const id = makeNode(env.nodeStore)
      const ops = createVideoOps(env.ctx)
      ops.persistVideo = async () => { throw new Error('boom') }
      const ok = await uploadVideo(ops, id, new File(['x'], 'a.mp4'), fakeTransform({ objectUrl: () => 'blob:local-video' }))
      expect(ok).toBe(false)
      expect(revoke).toHaveBeenCalledWith('blob:local-video')
      expect((env.nodeStore.getNode(id)!.data.runState as { status?: string }).status).toBe('error')
    } finally {
      revoke.mockRestore()
    }
  })
})

describe('cropVideo / resetCrop：取景式裁剪', () => {
  it('写进 cropRect，并让卡片跟裁框比例', () => {
    const id = makeNode(env.nodeStore, { url: 'blob:v', videoWidth: 1280, videoHeight: 720 })
    const ops = createVideoOps(env.ctx)
    expect(cropVideo(ops, id, { x: 100, y: 50, width: 640, height: 360 })).toBe(true)
    const data = env.nodeStore.getNode(id)!.data
    expect(data.cropRect).toEqual({ x: 100, y: 50, width: 640, height: 360 })
    // 640×360 → 560×315
    expect(env.nodeStore.getNode(id)!.size).toEqual({ w: 560, h: 315 })
  })

  it('裁框夹进原画面内（脏数据不该写进库）', () => {
    const id = makeNode(env.nodeStore, { url: 'blob:v', videoWidth: 1000, videoHeight: 500 })
    const ops = createVideoOps(env.ctx)
    cropVideo(ops, id, { x: 990, y: 490, width: 500, height: 500 })
    const rect = env.nodeStore.getNode(id)!.data.cropRect as { x: number; y: number; width: number; height: number }
    expect(rect.x).toBeLessThanOrEqual(999)
    expect(rect.y).toBeLessThanOrEqual(499)
    expect(rect.width).toBeLessThanOrEqual(1000)
    expect(rect.height).toBeLessThanOrEqual(500)
  })

  it('没有视频尺寸 → false（没画面可裁）', () => {
    const id = makeNode(env.nodeStore, { url: 'blob:v' })
    const ops = createVideoOps(env.ctx)
    expect(cropVideo(ops, id, { x: 0, y: 0, width: 100, height: 100 })).toBe(false)
  })

  it('resetCrop 清掉裁框并把卡片回到原始比例', () => {
    const id = makeNode(env.nodeStore, {
      url: 'blob:v',
      videoWidth: 1280,
      videoHeight: 720,
      cropRect: { x: 0, y: 0, width: 400, height: 400 },
    })
    env.nodeStore.updateNode(id, { size: { w: 400, h: 400 } })
    const ops = createVideoOps(env.ctx)
    expect(resetCrop(ops, id)).toBe(true)
    const data = env.nodeStore.getNode(id)!.data
    expect(data.cropRect).toBeUndefined()
    expect(env.nodeStore.getNode(id)!.size).toEqual({ w: 560, h: 315 })
  })

  it('resetCrop 用 dataUnset 真正删除 cropRect 键（浅合并删不掉键）', () => {
    const id = makeNode(env.nodeStore, {
      url: 'blob:v',
      videoWidth: 1280,
      videoHeight: 720,
      cropRect: { x: 10, y: 10, width: 100, height: 100 },
    })
    const ops = createVideoOps(env.ctx)
    expect(resetCrop(ops, id)).toBe(true)
    const data = env.nodeStore.getNode(id)!.data
    // 键必须不存在（而不是留一个值为 undefined 的键 —— 那会随快照/落盘语义漂移）
    expect('cropRect' in data).toBe(false)
  })
})

describe('clipVideo / resetClip：剪辑范围', () => {
  it('写进 clipStart/clipEnd（经 clamp 收敛）', async () => {
    const id = makeNode(env.nodeStore, { url: 'blob:v', videoDuration: 12 })
    const ops = createVideoOps(env.ctx)
    expect(await clipVideo(ops, id, 3, 8)).toBe(true)
    expect(env.nodeStore.getNode(id)!.data.clipStart).toBe(3)
    expect(env.nodeStore.getNode(id)!.data.clipEnd).toBe(8)
  })

  it('越界范围被夹住（播放器不会拿到越界的 currentTime）', async () => {
    const id = makeNode(env.nodeStore, { url: 'blob:v', videoDuration: 10 })
    const ops = createVideoOps(env.ctx)
    await clipVideo(ops, id, -5, 99)
    expect(env.nodeStore.getNode(id)!.data.clipStart).toBe(0)
    expect(env.nodeStore.getNode(id)!.data.clipEnd).toBe(10)
  })

  it('没有视频 → false', async () => {
    const id = makeNode(env.nodeStore)
    const ops = createVideoOps(env.ctx)
    expect(await clipVideo(ops, id, 1, 2)).toBe(false)
  })

  it('时长未知 → 拒绝写入（不落 0–0.1 秒的坏范围）', async () => {
    const id = makeNode(env.nodeStore, { url: 'blob:v' })
    const ops = createVideoOps(env.ctx)
    expect(await clipVideo(ops, id, 1, 2)).toBe(false)
    expect(env.nodeStore.getNode(id)!.data.clipStart).toBeUndefined()
    expect(env.nodeStore.getNode(id)!.data.clipEnd).toBeUndefined()
  })

  it('只有 resourceId（没有 data.url）的节点经 resolveSrc 解析后也能剪辑', async () => {
    const ref = await env.ctx.get<{ put(b: Blob): Promise<string> }>('resources').put(new Blob(['x']))
    const id = makeNode(env.nodeStore, { resourceId: ref, videoDuration: 10 })
    const ops = createVideoOps(env.ctx)
    expect(await clipVideo(ops, id, 2, 5)).toBe(true)
    expect(env.nodeStore.getNode(id)!.data.clipStart).toBe(2)
    expect(env.nodeStore.getNode(id)!.data.clipEnd).toBe(5)
  })

  it('resetClip 清掉范围（回到整段）', async () => {
    const id = makeNode(env.nodeStore, { url: 'blob:v', videoDuration: 12, clipStart: 2, clipEnd: 4 })
    const ops = createVideoOps(env.ctx)
    expect(resetClip(ops, id)).toBe(true)
    expect(env.nodeStore.getNode(id)!.data.clipStart).toBeUndefined()
    expect(env.nodeStore.getNode(id)!.data.clipEnd).toBeUndefined()
  })
})

describe('captureFrameNode：截图建图片节点', () => {
  it('在视频节点右侧建一个 image 节点，只写资源引用与真实像素尺寸（不写 base64、不写显示地址）', async () => {
    const id = makeNode(env.nodeStore, { url: 'blob:v', videoName: 'clip.mp4', cardWidth: 560 })
    const ops = createVideoOps(env.ctx)
    const newId = await captureFrameNode(ops, id, 65, fakeTransform())
    expect(newId).toBeTruthy()
    const node = env.nodeStore.getNode(newId!)!
    expect(node.type).toBe('image')
    // 截图是**新的一张图**：必须走资源库 —— 节点里只留引用与尺寸，
    // 显示地址由图片节点按当前环境 resolve（不许把 base64 / 临时地址写进 data）。
    expect(node.data.url).toBeUndefined()
    expect(typeof node.data.resourceId).toBe('string')
    expect(String(node.data.resourceId)).toMatch(/^res-/)
    expect(node.data.imageName).toBe('clip_1-05.png')
    expect(node.data.imageWidth).toBe(640)
    expect(node.data.imageHeight).toBe(360)
  })

  it('新节点摆在视频节点右边（不叠在一起）', async () => {
    const id = makeNode(env.nodeStore, { url: 'blob:v', cardWidth: 560 })
    const ops = createVideoOps(env.ctx)
    const newId = await captureFrameNode(ops, id, 0, fakeTransform())
    const node = env.nodeStore.getNode(newId!)!
    expect(node.position.x).toBeGreaterThan(100)
    expect(node.position.y).toBe(100)
  })

  it('图片类型没注册（图片插件没装）→ null，不留孤儿节点', async () => {
    const { ctx, nodeStore } = makeCtx()
    nodeStore.unregisterType('image')
    nodeStore.addNodes([{ id: 'v1', type: 'video', position: { x: 0, y: 0 }, data: { url: 'blob:v' } }])
    const ops = createVideoOps(ctx)
    expect(await captureFrameNode(ops, 'v1', 0, fakeTransform())).toBeNull()
  })

  it('没装图片插件（image 服务与 media 能力都取不到）→ null，且一条节点都不多', async () => {
    // 用不带图片桩的宿主：截图必须“明确失败”，不能自己 createNode 写出孤儿 image 节点。
    const { ctx, nodeStore } = makeCtx({ withImage: false })
    nodeStore.addNodes([{ id: 'v1', type: 'video', position: { x: 0, y: 0 }, data: { url: 'blob:v' } }])
    const ops = createVideoOps(ctx)
    expect(await captureFrameNode(ops, 'v1', 0, fakeTransform())).toBeNull()
    expect(nodeStore.getNodes()).toHaveLength(1)
  })

  it('没有视频 → null（截不到帧，不建空节点）', async () => {
    const id = makeNode(env.nodeStore)
    const ops = createVideoOps(env.ctx)
    expect(await captureFrameNode(ops, id, 0, fakeTransform())).toBeNull()
  })

  it('取帧失败 → null（不建半成品节点）', async () => {
    const id = makeNode(env.nodeStore, { url: 'blob:v' })
    const ops = createVideoOps(env.ctx)
    expect(await captureFrameNode(ops, id, 0, fakeTransform({ captureFrame: async () => null }))).toBeNull()
    expect(env.nodeStore.getNodes()).toHaveLength(1)
  })

  /**
   * 用户 2026-12-02 实测：画布里的视频节点只存持久引用 `resourceId`（没有 `data.url`），
   * 菜单点了「截取当前帧」什么都不发生。截图必须**先把引用解析成可解码地址**再截帧。
   */
  it('节点只有 resourceId（没有 data.url）→ 先解析引用再截帧，仍然建出图片节点', async () => {
    // 先把一段字节登记进资源库（拿一个真实存在的引用），再让节点只带这个引用
    const ref = await env.ctx.get<{ put(b: Blob): Promise<string> }>('resources').put(new Blob(['x']))
    const id = makeNode(env.nodeStore, { resourceId: ref })
    const ops = createVideoOps(env.ctx)
    let seen = ''
    const transform = fakeTransform({
      captureFrame: async (url) => {
        seen = url
        return { dataUrl: 'data:image/png;base64,AAAA', width: 640, height: 360 }
      },
    })
    const newId = await captureFrameNode(ops, id, 3, transform)
    expect(seen).toBe('blob:resolved-' + ref)
    expect(newId).toBeTruthy()
    expect(env.nodeStore.getNode(newId!)!.type).toBe('image')
  })
})

describe('downloadVideoNode', () => {
  it('把清洗过的文件名交给下载实现', async () => {
    const id = makeNode(env.nodeStore, { url: 'blob:v', videoName: 'clip.mov' })
    const ops = createVideoOps(env.ctx)
    let seen = ''
    const ok = await downloadVideoNode(
      ops,
      id,
      fakeTransform({
        download: (_u, name) => {
          seen = name
          return true
        },
      }),
    )
    expect(ok).toBe(true)
    expect(seen).toBe('clip.mp4')
  })

  it('没有视频 → false（不去下载空地址）', async () => {
    const id = makeNode(env.nodeStore)
    expect(await downloadVideoNode(createVideoOps(env.ctx), id, fakeTransform())).toBe(false)
  })
})

describe('displaySizeOf / readVideoSummary：展示读值', () => {
  it('裁过就按裁框算显示比例（卡片该跟裁出来的那块一致）', () => {
    expect(
      displaySizeOf({ videoWidth: 1280, videoHeight: 720, cropRect: { x: 0, y: 0, width: 400, height: 800 } }),
    ).toEqual({ width: 400, height: 800 })
  })

  it('没裁就按整幅画面', () => {
    expect(displaySizeOf({ videoWidth: 1280, videoHeight: 720 })).toEqual({ width: 1280, height: 720 })
  })

  it('readVideoSummary：名字缺失回落文案；尺寸/时长缺失按 0（状态栏据此不出那一段）', () => {
    expect(readVideoSummary({ videoName: 'a.mp4', videoWidth: 100, videoHeight: 50, videoDuration: 3 })).toEqual({
      name: 'a.mp4',
      width: 100,
      height: 50,
      duration: 3,
    })
    expect(readVideoSummary({}).name).toBe('未命名视频')
    expect(readVideoSummary(undefined).duration).toBe(0)
  })
})

describe('服务缺失时的安全降级（极简宿主 / 单测桩）', () => {
  it('没有 nodeStore/graph 时读写都不抛', async () => {
    const bare = createVideoOps(noServices)
    expect(bare.read('x')).toBeUndefined()
    expect(() => bare.write('x', {})).not.toThrow()
    expect(await loadVideo(bare, 'x', 'blob:v')).toBe(false)
    expect(cropVideo(bare, 'x', { x: 0, y: 0, width: 1, height: 1 })).toBe(false)
    expect(await clipVideo(bare, 'x', 0, 1)).toBe(false)
    expect(await downloadVideoNode(bare, 'x')).toBe(false)
  })

  it('settings 缺失时 fitLimits 回落最短边 120 / 最长边 560', () => {
    const bare = createVideoOps(noServices)
    expect(bare.fitLimits?.()).toEqual({ minShortSide: 120, maxLongSide: 560 })
  })

  it('没有资源库服务时 persistVideo/persistImage 返回 undefined（调用方各自兜底）', async () => {
    const bare = createVideoOps(noServices)
    expect(await bare.persistVideo?.(new Blob(['x']), 'a.mp4')).toBeUndefined()
    expect(await bare.persistImage?.(new Blob(['x']), 'a.png')).toBeUndefined()
  })

  it('资源库 put 抛错时 persistVideo 也返回 undefined（不把上传整条路炸掉）', async () => {
    const ctx = new Context()
    ctx.inject('resources', {
      async put() {
        throw new Error('后端不可用')
      },
      async resolve() {
        return 'blob:never'
      },
    })
    const ops = createVideoOps(ctx)
    expect(await ops.persistVideo?.(new Blob(['x']), 'a.mp4')).toBeUndefined()
  })
})
