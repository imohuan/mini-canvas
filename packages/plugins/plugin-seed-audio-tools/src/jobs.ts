/**
 * jobs —— 分轨 / 翻译的业务实现（不含 UI）。
 *
 * 每个函数只做一件事：把画布上的节点变成一次方舟调用，再把结果写回画布。
 * 节点写入统一走 doc.updateNode / doc.transaction，因此进历史、可撤销、自动落盘。
 *
 * 用户口径（2026-12-03）：
 * - 音频分轨要能手动指定分离哪几条轨道（用提示词里的句子描述，文档只接受这种输入方式）；
 * - 视频翻译返回的字幕要能直接进画布（所以另建文本节点，而不是只留在后台）。
 */
import type { ArkConfig, ArkGeneration, ArkInclude } from './arkClient'
import { blobToDataUrl, callArk, includesOf, mimeOfAudioName } from './arkClient'
import { placeAdjacent } from '@plume-canvas/canvas-render'
import {
  audioFileName,
  fetchBlob,
  fetchText,
  preparePublicVideo,
  saveMedia,
  subtitleFileName,
  trackLabel,
} from './mediaSource'

/** 分轨的轨道类型（文档里的 type） */
export type StemKind = 'speaker' | 'bgm' | 'sfx'

export const STEM_LABELS: Record<StemKind, string> = {
  speaker: '人声',
  bgm: '背景音乐',
  sfx: '音效',
}

/** 分轨输入的客户端限制（与文档 / 方舟报错口径一致：2 秒～6 分钟、≤ 90 MB） */
export const MAX_SEPARATE_BYTES = 90 * 1024 * 1024
export const MIN_SEPARATE_SECONDS = 2
export const MAX_SEPARATE_SECONDS = 6 * 60

/**
 * 在把音频转 base64 上传前做本地限制检查，超限直接给一句能照做的中文。
 * 字节数或时长未知时跳过对应项（后台仍会校验）。
 */
export function assertSeparateAudioLimits(input: { bytes?: number; duration?: number }): void {
  if (typeof input.bytes === 'number' && Number.isFinite(input.bytes) && input.bytes > MAX_SEPARATE_BYTES) {
    const mb = (input.bytes / 1024 / 1024).toFixed(1)
    throw new Error('音频文件太大（' + mb + ' MB），分轨最多支持 ' + (MAX_SEPARATE_BYTES / 1024 / 1024) + ' MB')
  }
  if (typeof input.duration === 'number' && Number.isFinite(input.duration) && input.duration > 0) {
    if (input.duration < MIN_SEPARATE_SECONDS) {
      throw new Error('音频太短（' + input.duration.toFixed(1) + ' 秒），分轨至少需要 ' + MIN_SEPARATE_SECONDS + ' 秒')
    }
    if (input.duration > MAX_SEPARATE_SECONDS) {
      throw new Error('音频太长（' + Math.round(input.duration) + ' 秒），分轨最长支持 6 分钟')
    }
  }
}

/** 协作式取消检查：每个耗时步骤之间调用，卸载取消后尽快停手 */
function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('已取消')
}

/** 画布服务最小面 */
export interface OpsCtx {
  tryGet<T = unknown>(name: string): T | undefined
  get<T = unknown>(name: string): T
}

interface DocNode {
  id: string
  type: string
  position: { x: number; y: number }
  data: Record<string, unknown>
}

interface DocLike {
  getNode(id: string): DocNode | undefined
  getNodes(): DocNode[]
  updateNode(id: string, patch: { data: Record<string, unknown> }): void
  transaction<T>(reason: string, fn: (tx: {
    createNode(type: string, position: { x: number; y: number }, data?: Record<string, unknown>): string
    connectEdge(input: { source: string; target: string; sourceHandle?: string; targetHandle?: string }): { status: string }
  }) => T): T
  types: ReadonlyMap<string, { defaultSize?: { w: number; h: number } }>
}

export interface Progress {
  label: string
  message?: string
}

function docOf(ctx: OpsCtx): DocLike | undefined {
  return ctx.tryGet<DocLike>('doc')
}

/** 节点上的可播放地址：优先 url，其次 resourceId 经资源服务解析 */
export async function nodeMediaUrl(ctx: OpsCtx, node: DocNode): Promise<string> {
  const url = typeof node.data.url === 'string' ? node.data.url : ''
  if (url) return url
  const ref = typeof node.data.resourceId === 'string' ? node.data.resourceId : ''
  if (!ref) return ''
  const store = ctx.tryGet<{ resolve(ref: string): Promise<string | undefined> }>('resources')
  return (await store?.resolve(ref)) ?? ''
}

/** 节点上的显示名（音频 / 视频各自的字段，最后回落到节点标题） */
function mediaNameOf(node: DocNode, fallback: string): string {
  const candidates = [node.data.audioName, node.data.videoName, node.data.label]
  for (const v of candidates) if (typeof v === 'string' && v.trim()) return v.trim()
  return fallback
}

/** 把「选中的轨道」拼成方舟认的提示词 */
export function buildSeparatePrompt(stems: StemKind[], extra?: string): string {
  const wanted = stems.length > 0 ? stems : (['speaker', 'bgm', 'sfx'] as StemKind[])
  const parts = wanted.map((s) => STEM_LABELS[s])
  const tail = extra && extra.trim() ? '\n' + extra.trim() : ''
  return '帮我分轨：' + parts.join('一轨，') + '一轨。' + tail
}

/** 分轨输出开关：不产出字幕（文档里分轨只返回音轨） */
const SEPARATE_INCLUDE: ArkInclude = {}

/**
 * 音频分轨。
 *
 * @param onProgress 进度文案（结果写进节点状态层，用户能看到「正在分轨」）
 * @returns 新建的音频节点 id 列表
 */
export async function separateAudio(
  ctx: OpsCtx,
  cfg: ArkConfig,
  input: {
    nodeId: string
    stems: StemKind[]
    extraPrompt?: string
    signal?: AbortSignal
    onProgress?: (p: Progress) => void
  },
): Promise<{ nodeIds: string[]; generation: ArkGeneration }> {
  const doc = docOf(ctx)
  const node = doc?.getNode(input.nodeId)
  if (!doc || !node) throw new Error('找不到这个音频节点')
  input.onProgress?.({ label: '正在分轨', message: '读取音频…' })
  const knownDuration = typeof node.data.audioDuration === 'number' ? node.data.audioDuration : undefined
  assertSeparateAudioLimits({ duration: knownDuration })
  const src = await nodeMediaUrl(ctx, node)
  if (!src) throw new Error('这个音频节点还没有音频')
  const blob = await fetchBlob(src, input.signal)
  assertSeparateAudioLimits({ bytes: blob.size, duration: knownDuration })
  throwIfAborted(input.signal)
  const name = mediaNameOf(node, 'audio')
  const dataUrl = await blobToDataUrl(blob, mimeOfAudioName(name))
  throwIfAborted(input.signal)

  input.onProgress?.({ label: '正在分轨', message: '方舟处理中，最长 6 分钟…' })
  const generation = await callArk(
    cfg,
    {
      content: [
        { type: 'text', text: buildSeparatePrompt(input.stems, input.extraPrompt) },
        {
          type: 'audio_url',
          audio_url: { url: dataUrl },
          role: 'separate_audio',
        },
      ],
      output_format: 'wav',
      audio_config: { sample_rate: 44100 },
      watermark: false,
      ...(includesOf(SEPARATE_INCLUDE).length > 0 ? { include: includesOf(SEPARATE_INCLUDE) } : {}),
    },
    10 * 60 * 1000,
    input.signal,
  )
  if (generation.audios.length === 0) throw new Error('方舟没有返回任何音轨')

  input.onProgress?.({ label: '正在分轨', message: '保存音轨…' })
  const baseName = name.replace(/\.[^.]+$/, '') || '音频'
  const nodeIds: string[] = []
  for (let i = 0; i < generation.audios.length; i++) {
    throwIfAborted(input.signal)
    const track = generation.audios[i]
    const label = trackLabel(track, i)
    const blobTrack = await fetchBlob(track.url, input.signal)
    const fileName = audioFileName(label, track.url)
    const saved = await saveMedia(ctx, blobTrack, 'audio', fileName)
    throwIfAborted(input.signal)
    const created = createDownstream(ctx, input.nodeId, 'audio', {
      ...(saved.resourceId ? { resourceId: saved.resourceId } : {}),
      url: saved.url,
      audioName: baseName + ' · ' + label,
    }, i)
    if (created) nodeIds.push(created)
  }
  if (nodeIds.length === 0 && generation.audios[0]) {
    // 没有音频节点插件（media 创建器缺失）：至少把第一条音轨的地址挂回原节点，避免「做完没结果」
    const first = generation.audios[0]
    const saved = await saveMedia(ctx, await fetchBlob(first.url, input.signal), 'audio', audioFileName(trackLabel(first, 0), first.url))
    doc.updateNode(input.nodeId, { data: { ...node.data, ...(saved.resourceId ? { resourceId: saved.resourceId } : {}), url: saved.url } })
  }
  return { nodeIds, generation }
}

/**
 * 在源节点旁边建一个下游节点并连一条线（同一事务 = 一次撤销退干净）。
 *
 * 版面用 placeAdjacent（与视频转音频同一条算法）：右 → 下 → 左 → 上找空位，
 * 不会把几条分轨全堆在同一个坐标上。
 */
function createDownstream(
  ctx: OpsCtx,
  sourceId: string,
  type: 'audio' | 'text' | 'video',
  data: Record<string, unknown>,
  order = 0,
): string | undefined {
  const doc = docOf(ctx)
  if (!doc) return undefined
  const source = doc.getNode(sourceId)
  const size = doc.types.get(type)?.defaultSize ?? { w: 320, h: 120 }
  const nodes = doc.getNodes()
  const rectOf = (n: DocNode & { size?: { w: number; h: number } }) => ({
    id: n.id,
    x: n.position.x,
    y: n.position.y,
    w: n.size?.w ?? doc.types.get(n.type)?.defaultSize?.w ?? 320,
    h: n.size?.h ?? doc.types.get(n.type)?.defaultSize?.h ?? 120,
  })
  const position = source
    ? placeAdjacent({
        size,
        source: rectOf(source as DocNode & { size?: { w: number; h: number } }),
        obstacles: nodes.map(rectOf),
        gap: 40 + order * 10,
      })
    : { x: order * 60, y: order * 80 }
  try {
    return doc.transaction('seed-audio-downstream', (tx) => {
      const created = tx.createNode(type, position, data)
      tx.connectEdge({ source: sourceId, target: created, sourceHandle: 'source', targetHandle: 'target' })
      return created
    })
  } catch {
    return undefined
  }
}

/** 目标语言（文档里翻配支持 30 种；界面只列常用的，够用且不难选） */
export const DUBBING_LANGUAGES: Array<{ value: string; label: string }> = [
  { value: 'zh', label: '中文' },
  { value: 'en', label: '英语' },
  { value: 'ja', label: '日语' },
  { value: 'ko', label: '韩语' },
  { value: 'fr', label: '法语' },
  { value: 'de', label: '德语' },
  { value: 'es-ES', label: '西班牙语' },
  { value: 'es-MX', label: '墨西哥西班牙语' },
  { value: 'pt-BR', label: '巴西葡萄牙语' },
  { value: 'pt-PT', label: '葡萄牙语' },
  { value: 'ru', label: '俄语' },
  { value: 'it', label: '意大利语' },
  { value: 'ar', label: '阿拉伯语' },
  { value: 'th', label: '泰语' },
  { value: 'vi', label: '越南语' },
  { value: 'id', label: '印尼语' },
  { value: 'ms', label: '马来语' },
  { value: 'hi', label: '印地语' },
  { value: 'tr', label: '土耳其语' },
  { value: 'nl', label: '荷兰语' },
  { value: 'pl', label: '波兰语' },
  { value: 'sv', label: '瑞典语' },
  { value: 'fi', label: '芬兰语' },
  { value: 'da', label: '丹麦语' },
  { value: 'no', label: '挪威语' },
  { value: 'cs', label: '捷克语' },
  { value: 'hu', label: '匈牙利语' },
  { value: 'el', label: '希腊语' },
  { value: 'ro', label: '罗马尼亚语' },
  { value: 'fil', label: '菲律宾语' },
]

/** 人声增强档位（文档 off / low / medium / high） */
export type DialogueEnhancement = 'off' | 'low' | 'medium' | 'high'

/**
 * 视频翻译（翻配）。
 *
 * @param output 要哪些产物：音频一定产出；视频 / 字幕各一个开关
 */
export async function dubVideo(
  ctx: OpsCtx,
  cfg: ArkConfig,
  input: {
    nodeId: string
    targetLanguage: string
    enhancement: DialogueEnhancement
    includeVideo: boolean
    includeSubtitles: boolean
    includeSourceSubtitles: boolean
    upload: { url: string; token: string }
    signal?: AbortSignal
    onProgress?: (p: Progress) => void
  },
): Promise<{ videoNodeId?: string; audioNodeIds: string[]; subtitleNodeIds: string[]; generation: ArkGeneration }> {
  const doc = docOf(ctx)
  const node = doc?.getNode(input.nodeId)
  if (!doc || !node) throw new Error('找不到这个视频节点')
  input.onProgress?.({ label: '正在翻译', message: '读取视频…' })
  throwIfAborted(input.signal)
  const src = await nodeMediaUrl(ctx, node)
  if (!src) throw new Error('这个视频节点还没有视频')
  const name = mediaNameOf(node, 'video')
  const blob = await fetchBlob(src, input.signal)
  throwIfAborted(input.signal)
  input.onProgress?.({ label: '正在翻译', message: '准备公网地址…' })
  const publicUrl = await preparePublicVideo(src, blob, name, {
    url: input.upload.url,
    token: input.upload.token,
    signal: input.signal,
  })

  const include: ArkInclude = {
    ...(input.includeVideo ? { video: true } : {}),
    ...(input.includeSubtitles ? { subtitles: true } : {}),
    ...(input.includeSourceSubtitles ? { subtitlesSource: true } : {}),
  }
  input.onProgress?.({ label: '正在翻译', message: '方舟处理中，最长约 10 分钟…' })
  const generation = await callArk(
    cfg,
    {
      content: [
        {
          type: 'video_url',
          video_url: { url: publicUrl.url },
          role: 'dubbing_video',
        },
      ],
      dubbing_config: {
        target_language: input.targetLanguage,
        dialogue_enhancement: input.enhancement,
      },
      output_format: 'wav',
      audio_config: { sample_rate: 44100 },
      watermark: false,
      ...(includesOf(include).length > 0 ? { include: includesOf(include) } : {}),
    },
    20 * 60 * 1000,
    input.signal,
  )

  input.onProgress?.({ label: '正在翻译', message: '保存结果…' })
  throwIfAborted(input.signal)
  const baseName = name.replace(/\.[^.]+$/, '') || '视频'
  const langLabel = DUBBING_LANGUAGES.find((l) => l.value === input.targetLanguage)?.label ?? input.targetLanguage
  let videoNodeId: string | undefined
  const audioNodeIds: string[] = []
  const subtitleNodeIds: string[] = []

  if (generation.videoUrl) {
    throwIfAborted(input.signal)
    const videoBlob = await fetchBlob(generation.videoUrl, input.signal)
    throwIfAborted(input.signal)
    const saved = await saveMedia(ctx, videoBlob, 'video', baseName + ' · ' + langLabel + '.mp4')
    videoNodeId = createDownstream(ctx, input.nodeId, 'video', {
      ...(saved.resourceId ? { resourceId: saved.resourceId } : {}),
      url: saved.url,
      videoName: baseName + ' · ' + langLabel + '.mp4',
    })
  }
  for (let i = 0; i < generation.audios.length; i++) {
    throwIfAborted(input.signal)
    const track = generation.audios[i]
    const blobAudio = await fetchBlob(track.url, input.signal)
    throwIfAborted(input.signal)
    const fileName = audioFileName(baseName + ' · ' + langLabel, track.url)
    const saved = await saveMedia(ctx, blobAudio, 'audio', fileName)
    const id = createDownstream(ctx, videoNodeId ?? input.nodeId, 'audio', {
      ...(saved.resourceId ? { resourceId: saved.resourceId } : {}),
      url: saved.url,
      audioName: baseName + ' · ' + langLabel + '.wav',
      ...(generation.durationMs ? { audioDuration: generation.durationMs / 1000 } : {}),
    }, i)
    if (id) audioNodeIds.push(id)
  }

  const subs: Array<{ sub: typeof generation.subtitles[number]; tag: string }> = [
    ...generation.subtitles.map((sub) => ({ sub, tag: langLabel })),
    ...generation.subtitlesSource.map((sub) => ({ sub, tag: '原文' })),
  ]
  for (let i = 0; i < subs.length; i++) {
    throwIfAborted(input.signal)
    const { sub, tag } = subs[i]
    const text = await fetchText(sub.url, input.signal)
    throwIfAborted(input.signal)
    if (!text.trim()) continue
    const id = createDownstream(ctx, input.nodeId, 'text', {
      text: '【' + baseName + ' · ' + tag + '字幕 · ' + sub.format.toUpperCase() + '】\n' + text,
      label: baseName + ' · ' + tag + '字幕',
    }, i)
    if (id) subtitleNodeIds.push(id)
    // 再把原文存一份到画布资源：文本节点可能被删，资源仍在（.txt 在白名单里）
    try {
      await saveMedia(ctx, new Blob([text], { type: 'text/plain' }), 'text', subtitleFileName(baseName + ' · ' + tag + '字幕', sub))
    } catch {
      /* 资源库都不是必需项：文本节点已经带着内容 */
    }
  }
  return { ...(videoNodeId ? { videoNodeId } : {}), audioNodeIds, subtitleNodeIds, generation }
}

/** 顶部提示：一条成功 / 一条失败，文案短 */
export function toast(ctx: OpsCtx, kind: 'success' | 'error', text: string): void {
  notifyUser(ctx, kind, text)
}

/**
 * 给用户一条**看得见**的提示（成功 / 失败）。
 *
 * 为什么不能只写 `tryGet('notify')?.[kind]?.()`（用户 2026-12-12「点了没反应」同类问题）：
 * `notify` 由主题插件提供 —— 主题组件没装 / 没装载时 `?.` 直接把结果**静默吞掉**，
 * 用户点了按钮什么都没发生，连失败原因都看不到。
 * 这里两条路都走：全局通知优先，拿不到就退到画布浮字（跟随鼠标）。
 */
export function notifyUser(
  ctx: OpsCtx,
  kind: 'success' | 'error' | 'warning',
  text: string,
  opts?: unknown,
): void {
  const svc = ctx.tryGet<Record<string, (msg: string, opts?: unknown) => void>>('notify')
  const fn = svc?.[kind]
  if (typeof fn === 'function') {
    fn.call(svc, text, opts)
    return
  }
  ctx
    .tryGet<{ notify(m: string, o?: { source?: string; followPointer?: boolean; durationMs?: number }): unknown }>('canvas')
    ?.notify(text, { source: 'seed-audio-tools', followPointer: true, durationMs: kind === 'error' ? 8000 : 4000 })
}

