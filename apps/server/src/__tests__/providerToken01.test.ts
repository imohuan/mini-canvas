/**
 * token01 provider 的参数口径（用户 2026-12-02）—— 直接加载数据根里的真实文件。
 *
 * 锁住三件容易写错的事：
 * 1. 图片只保留 GPT 系列（音频模型全部移除）；
 * 2. 视频模型齐全（magi-2 / Seedance 2.0 / 2.5 / 2.0-chaofen / 2.5-chaofen）；
 * 3. 请求体按定价页「支持的参数」拼：duration / size / metadata.ratio / 参考素材 / 首尾帧。
 *
 * 不联网：给 provider 注入假 fetch。
 */
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Provider } from '../providers/types'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '../../../..')
const FILE = path.join(REPO_ROOT, '.plume/providers/token01.js')

async function loadProvider(): Promise<Provider> {
  const text = await fs.readFile(FILE, 'utf8')
  // 和装载器同一手法：注入 __mcProviderConfig 后按 data: URL 导入
  const injected =
    'const __mcProviderConfig = ' +
    JSON.stringify({
      accounts: [{ id: 'main', values: { baseUrl: 'https://example.test', apiKey: 'sk-test' } }],
      values: { baseUrl: 'https://example.test', apiKey: 'sk-test' },
      byId: { main: { baseUrl: 'https://example.test', apiKey: 'sk-test' } },
      defaultId: 'main',
    }) +
    ';\n'
  const mod = (await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(injected + text)
  )) as { default?: Provider }
  if (!mod.default) throw new Error('token01.js 没有 default 导出')
  return mod.default
}

/** 装假 fetch：记录请求，按路径回固定响应 */
function stubFetch(): { calls: Array<{ url: string; body: Record<string, unknown> }>; restore: () => void } {
  const globalAny = globalThis as unknown as { fetch: typeof fetch }
  const original = globalAny.fetch
  const calls: Array<{ url: string; body: Record<string, unknown> }> = []
  globalAny.fetch = (async (url: string, init?: RequestInit) => {
    const s = String(url)
    if (s.includes('/api/canvases/')) {
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    }
    calls.push({ url: s, body: JSON.parse(String(init?.body ?? '{}')) })
    if (s.includes('/v1/images/')) {
      return new Response(JSON.stringify({ data: [{ url: 'https://img.test/a.png' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (/\/v1\/video\/generations$/.test(s)) {
      return new Response(JSON.stringify({ task_id: 't1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(
      JSON.stringify({ status: 'succeeded', content: { video_url: 'https://vid.test/a.mp4' } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch
  return { calls, restore: () => (globalAny.fetch = original) }
}

describe('token01 provider 的模型清单', () => {
  it('图片只有 GPT 系列', async () => {
    const p = await loadProvider()
    const images = p.actions.filter((a) => a.nodeTypes?.includes('image'))
    expect(images.map((a) => a.model).sort()).toEqual([
      'gpt-image-2.5',
      'gpt-image-2.5-flare',
      'gpt-image-2.5-sunburst',
      'gpt-image-2.6',
      'gpt-image-2.6-flare',
      'gpt-image-2.6-sunburst',
    ])
  })

  it('视频包含 magi-2 / Seedance 2.0 / 2.5 / 两个 chaofen / MiniMax H3 两个', async () => {
    const p = await loadProvider()
    const videos = p.actions.filter((a) => a.nodeTypes?.includes('video'))
    expect(videos.map((a) => a.model).sort()).toEqual([
      'Doubao-Seedance-2.0',
      'Doubao-Seedance-2.5',
      'MiniMax-H3',
      'MiniMax-H3-Fast',
      'Seedance2.0-chaofen',
      'Seedance2.5-chaofen',
      'magi-2',
    ])
  })

  it('动作标题 / 分组 / 轮询超时都齐全（缺了前端会显示空白或把长视频误杀）', async () => {
    const p = await loadProvider()
    for (const a of p.actions) {
      expect(a.title, a.id).toBeTruthy()
      expect(a.group, a.id).toBeTruthy()
      expect(a.pollIntervalMs, a.id).toBeGreaterThan(0)
      expect(a.pollTimeoutMs!, a.id).toBeGreaterThanOrEqual(10 * 60_000)
    }
  })

  it('每条动作都有可配置字段（视频至少有时长 / 分辨率 / 比例 / 素材用法）', async () => {
    const p = await loadProvider()
    for (const a of p.actions) {
      expect((a.fields ?? []).length, a.id).toBeGreaterThan(0)
    }
    const video = p.actions.find((a) => a.model === 'Doubao-Seedance-2.0')!
    const keys = (video.fields ?? []).map((f) => f.key)
    for (const key of ['duration', 'resolution', 'ratio', 'frameMode', 'generate_audio', 'camera_fixed', 'watermark', 'seed', 'bodyMode']) {
      expect(keys, video.id + ' 缺参数 ' + key).toContain(key)
    }
    const image = p.actions.find((a) => a.model === 'gpt-image-2.6')!
    const imageKeys = (image.fields ?? []).map((f) => f.key)
    for (const key of ['size', 'resolution', 'quality', 'strict_reference', 'output_format']) {
      expect(imageKeys, image.id + ' 缺参数 ' + key).toContain(key)
    }
    // 比例必须走「按真实宽高比画的网格」，档位 / 质量 / 格式走按钮网格（用户 2026-12-02）
    const size = image.fields!.find((f) => f.key === 'size')!
    expect(size.kind).toBe('ratio')
    expect(size.columns).toBe(4)
    for (const key of ['resolution', 'quality', 'output_format']) {
      expect(image.fields!.find((f) => f.key === key)!.type, key).toBe('grid')
    }
  })
})

describe('token01 请求体拼装', () => {
  it('图片参数下拉标题与人民币花费', async () => {
    const p = await loadProvider()
    const action = p.actions.find((a) => a.model === 'gpt-image-2.6')!
    const base = { actionId: action.id, labels: {}, summary: '', resources: { image: 0, video: 0, audio: 0, text: 0 } }
    expect(action.selectLabel?.({ ...base, values: { size: '16:9', resolution: '2K' } })).toBe('16:9 · 2K')
    // 2.6 每张 0.05 元（站点定价页），默认无手续费
    expect(action.sendLabel?.({ ...base, values: { size: '1:1', resolution: '2K' } })).toBe('¥0.05')
    /*
     * 变体（flare / sunburst）与主型号同价。以前价格表只写了主型号，
     * 变体查不到 → 发送按钮上显示成横线（用户 2026-12-02 截图）。
     */
    for (const model of ['gpt-image-2.5', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst']) {
      const one = p.actions.find((a) => a.model === model)!
      expect(one.sendLabel?.({ ...base, actionId: one.id, values: { size: '1:1', resolution: '2K' } }), model).toBe('¥0.03')
    }
    for (const model of ['gpt-image-2.6', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']) {
      const one = p.actions.find((a) => a.model === model)!
      expect(one.sendLabel?.({ ...base, actionId: one.id, values: { size: '1:1', resolution: '2K' } }), model).toBe('¥0.05')
    }
  })

  it('视频参数下拉标题与人民币预估（按站点 video_pricing）', async () => {
    const p = await loadProvider()
    const base = { values: {}, labels: {}, summary: '', resources: { image: 0, video: 0, audio: 0, text: 0 } }
    const magi = p.actions.find((a) => a.model === 'magi-2')!
    expect(magi.selectLabel?.({ ...base, actionId: magi.id, values: { duration: 8, resolution: '1080p', ratio: '16:9' } })).toBe('8s · 1080p · 16:9')
    // magi-2：每秒 0.5 × 1.37 = 0.685 元（无参考视频）
    expect(magi.sendLabel?.({ ...base, actionId: magi.id, values: { duration: 10, resolution: '1080p', ratio: '16:9' } })).toBe('¥6.85')
    // 带参考视频 → 视频生视频档：0.86 × 1.37 ≈ 1.18 元/秒
    expect(
      magi.sendLabel?.({
        ...base,
        actionId: magi.id,
        values: { duration: 5, resolution: '1080p', ratio: '16:9' },
        resources: { image: 0, video: 1, audio: 0, text: 0 },
      }),
    ).toBe('¥5.89')
    const sd25 = p.actions.find((a) => a.model === 'Doubao-Seedance-2.5')!
    // 5 秒 720p 16:9：1280×720×24×5/1024 ≈ 108000 token × 70 元/百万 ≈ ¥7.56
    expect(sd25.sendLabel?.({ ...base, actionId: sd25.id, values: { duration: 5, resolution: '720p', ratio: '16:9' } })).toBe('¥7.56')
  })

  /*
   * 用户 2026-12-02：拖入参考视频，价格必须跟着变。
   * 后台把素材实测宽高 / 时长放进 resourceDetails，provider 按官方 token 公式计入。
   */
  it('token 计价的视频：参考视频的时长与画幅计入价格', async () => {
    const p = await loadProvider()
    const sd = p.actions.find((a) => a.model === 'Doubao-Seedance-2.0')!
    const base = {
      actionId: sd.id,
      values: { duration: 5, resolution: '720p', ratio: '16:9' },
      labels: {},
      summary: '',
      resources: { image: 0, video: 0, audio: 0, text: 0 },
    }
    const plain = sd.sendLabel!(base)
    const withVideo = sd.sendLabel!({
      ...base,
      resources: {
        ...base.resources,
        video: 1,
      },
      resourceDetails: [{ kind: 'video', width: 1280, height: 720, durationMs: 4000 }],
    })
    expect(plain).toBe('¥4.97')
    // 4 秒 720p 参考视频 ≈ 86400 token，按 28 元/百万（v2v 价）≈ ¥2.42，总计约 ¥5.44
    expect(withVideo).toBe('¥5.44')
  })

  /*
   * 官方口径（火山方舟价目表）：带输入视频的任务有最低 token 用量，
   * 输入不足 4 秒按 4 秒计 —— 所以 2 秒和 4 秒的参考视频必须同价。
   */
  it('token 计价的视频：输入视频不足 4 秒按 4 秒计', async () => {
    const p = await loadProvider()
    const sd = p.actions.find((a) => a.model === 'Doubao-Seedance-2.0')!
    const base = {
      actionId: sd.id,
      values: { duration: 5, resolution: '720p', ratio: '16:9' },
      labels: {},
      summary: '',
      resources: { image: 0, video: 1, audio: 0, text: 0 },
    }
    const two = sd.sendLabel!({ ...base, resourceDetails: [{ kind: 'video', durationMs: 2000 }] })
    const four = sd.sendLabel!({ ...base, resourceDetails: [{ kind: 'video', durationMs: 4000 }] })
    const ten = sd.sendLabel!({ ...base, resourceDetails: [{ kind: 'video', durationMs: 10000 }] })
    expect(two).toBe(four)
    // 10 秒输入比 4 秒多 6 秒的输出当量，价格必须更高
    expect(Number(ten.slice(1))).toBeGreaterThan(Number(four.slice(1)))
  })

  /*
   * 用户 2026-12-02：超分按「目标分辨率 → 元/秒」花，档位越高越贵。
   * 价格取自定价接口 video_pricing（单位 per_second）× 线路折扣 0.573。
   *
   * 2026-12-03 补正：**2.5 超分只有 720p / 1080p 两档，没有 4k 输出**（站点参数表口径）。
   * 所以 4k 不再参与这档计价对比；4k 的「贵于 1080p」改由 2.0 超分来验（它支持 4k）。
   */
  it('超分视频：按目标分辨率分档计价，档位越高越贵', async () => {
    const p = await loadProvider()
    const base = { labels: {}, summary: '', resources: { image: 0, video: 0, audio: 0, text: 0 } }
    const priceOf = (action: (typeof p.actions)[number], resolution: string) =>
      Number(action.sendLabel!({ ...base, actionId: action.id, values: { duration: 5, resolution, ratio: '16:9' } }).slice(1))

    const cf25 = p.actions.find((a) => a.model === 'Seedance2.5-chaofen')!
    expect(priceOf(cf25, '1080p')).toBeCloseTo(3.7 * 0.573 * 5, 2)
    expect(priceOf(cf25, '720p')).toBeLessThan(priceOf(cf25, '1080p'))

    // 2.0 超分是真正支持「1080p 输入 → 4k 输出」的那一档：4k 必须明显更贵
    const cf20 = p.actions.find((a) => a.model === 'Seedance2.0-chaofen')!
    expect(priceOf(cf20, '4k')).toBeGreaterThan(priceOf(cf20, '1080p'))
    expect(priceOf(cf20, '1080p')).toBeGreaterThan(priceOf(cf20, '720p'))
  })

  it('2.5 超分为没有输出的 4k 档不报价（显示「—」，不是拿 720p 的钱糊弄）', async () => {
    const p = await loadProvider()
    const cf = p.actions.find((a) => a.model === 'Seedance2.5-chaofen')!
    const base = { actionId: cf.id, labels: {}, summary: '', resources: { image: 0, video: 0, audio: 0, text: 0 } }
    expect(cf.sendLabel!({ ...base, values: { duration: 5, resolution: '4k', ratio: '16:9' } })).toBe('—')
  })

  it('把参考图拖进 token 计价视频：只有图不改变价格（官方公式只算视频时长），不报错也不显示横线', async () => {
    const p = await loadProvider()
    const sd = p.actions.find((a) => a.model === 'Doubao-Seedance-2.0')!
    const base = {
      actionId: sd.id,
      values: { duration: 5, resolution: '720p', ratio: '16:9' },
      labels: {},
      summary: '',
      resources: { image: 0, video: 0, audio: 0, text: 0 },
    }
    const out = sd.sendLabel!({
      ...base,
      resources: { image: 1, video: 0, audio: 0, text: 0 },
      resourceDetails: [{ kind: 'image', width: 1024, height: 1024 }],
    })
    expect(out).toMatch(/^¥\d/)
    expect(out).toBe(sd.sendLabel!(base))
  })
  it('图片：无参考图走 generations，尺寸 / 质量 / 严格参考原样发', async () => {
    const stub = stubFetch()
    try {
      const p = await loadProvider()
      const action = p.actions.find((a) => a.model === 'gpt-image-2.6')!
      const r = await p.submit(action, {
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: action.id,
        prompts: [{ type: 'prompt', value: '一只橘猫' }],
        values: { size: '16:9', resolution: '2K', quality: 'high', strict_reference: true },
      })
      expect(r).toEqual({ done: true, urls: ['https://img.test/a.png'] })
      expect(stub.calls[0].url.endsWith('/v1/images/generations')).toBe(true)
      expect(stub.calls[0].body).toMatchObject({
        model: 'gpt-image-2.6',
        prompt: '一只橘猫',
        // 16:9 + 2K：短边 2048，另一边 3641（每边 ≤ 4096）
        size: '3641x2048',
        quality: 'high',
        strict_reference: true,
      })
    } finally {
      stub.restore()
    }
  })

  it('图片：带参考图走 edits，image 字段是 data URL；tag 变成 @图片1', async () => {
    const stub = stubFetch()
    try {
      const p = await loadProvider()
      const action = p.actions.find((a) => a.model === 'gpt-image-2.5')!
      await p.submit(action, {
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: action.id,
        prompts: [
          { type: 'prompt', value: '按' },
          { type: 'tag', value: 'r1' },
          { type: 'prompt', value: '改成夜景' },
        ],
        values: { size: '2:3', resolution: '1K' },
        resources: [{ id: 'r1', kind: 'image', name: '参考', url: '/api/canvases/c1/resources/abc.png' }],
      })
      const call = stub.calls[0]
      expect(call.url.endsWith('/v1/images/edits')).toBe(true)
      expect(call.body.prompt).toBe('按@图片1改成夜景')
      expect(String(call.body.image)).toMatch(/^data:image\/png;base64,/)
    } finally {
      stub.restore()
    }
  })

  it('视频：快捷字段按参数表拼 duration / size / metadata', async () => {
    const stub = stubFetch()
    try {
      const p = await loadProvider()
      const action = p.actions.find((a) => a.model === 'Doubao-Seedance-2.5')!
      const r = await p.submit(action, {
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: action.id,
        prompts: [{ type: 'prompt', value: '雪山上跳舞' }],
        values: {
          duration: 8,
          resolution: '720p',
          ratio: '9:16',
          frameMode: 'reference',
          generate_audio: true,
          camera_fixed: false,
          watermark: false,
        },
      })
      expect(r).toEqual({ taskId: 't1' })
      expect(stub.calls[0].url.endsWith('/v1/video/generations')).toBe(true)
      expect(stub.calls[0].body).toEqual({
        model: 'Doubao-Seedance-2.5',
        duration: 8,
        size: '720p',
        metadata: { ratio: '9:16', generate_audio: true, camera_fixed: false, watermark: false },
        prompt: '雪山上跳舞',
      })
    } finally {
      stub.restore()
    }
  })

  it('视频：首尾帧走 first_frame_url / last_frame_url，参考素材走三个数组', async () => {
    const stub = stubFetch()
    try {
      const p = await loadProvider()
      const action = p.actions.find((a) => a.model === 'magi-2')!
      await p.submit(action, {
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: action.id,
        prompts: [{ type: 'prompt', value: '镜头推进' }],
        values: { duration: 6, frameMode: 'firstLast' },
        resources: [
          { kind: 'image', url: '/api/canvases/c1/resources/a.png' },
          { kind: 'image', url: '/api/canvases/c1/resources/b.png' },
          { kind: 'video', url: '/api/canvases/c1/resources/c.mp4' },
          { kind: 'audio', url: '/api/canvases/c1/resources/d.mp3' },
        ],
      })
      const body = stub.calls[0].body
      expect(String(body.first_frame_url)).toMatch(/^data:image\/png;base64,/)
      expect(String(body.last_frame_url)).toMatch(/^data:image\/png;base64,/)
      expect(body.reference_images).toBeUndefined()
      expect(body.video_urls).toBeUndefined()
      expect(body.audio_urls).toBeUndefined()
    } finally {
      stub.restore()
    }
  })

  it('视频：官方 content 写法把文字 / 图片 / 视频 / 音频按 role 组织', async () => {
    const stub = stubFetch()
    try {
      const p = await loadProvider()
      const action = p.actions.find((a) => a.model === 'Doubao-Seedance-2.0')!
      await p.submit(action, {
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: action.id,
        prompts: [{ type: 'prompt', value: '参考角色跳舞' }],
        values: { bodyMode: 'ark', duration: 5, resolution: '1080p', ratio: '16:9', seed: 42 },
        resources: [
          { kind: 'image', url: '/api/canvases/c1/resources/a.png' },
          { kind: 'video', url: '/api/canvases/c1/resources/c.mp4' },
          { kind: 'audio', url: '/api/canvases/c1/resources/d.mp3' },
        ],
      })
      const body = stub.calls[0].body as { content: Array<{ type: string }>; resolution?: string; size?: string }
      expect(body.content.map((c) => c.type)).toEqual(['text', 'image_url', 'video_url', 'audio_url'])
      expect(body.resolution).toBe('1080p')
      expect(body.size).toBeUndefined()
    } finally {
      stub.restore()
    }
  })

  it('轮询：succeeded + content.video_url → done；failed → error', async () => {
    const p = await loadProvider()
    const action = p.actions.find((a) => a.nodeTypes?.includes('video'))!
    const globalAny = globalThis as unknown as { fetch: typeof fetch }
    const original = globalAny.fetch
    try {
      globalAny.fetch = (async () =>
        new Response(JSON.stringify({ id: 'v1', status: 'succeeded', content: { video_url: 'https://vid.test/a.mp4' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch
      const ok = await p.poll!('v1', action)
      expect(ok.status).toBe('done')
      expect(ok.urls).toEqual(['https://vid.test/a.mp4'])

      globalAny.fetch = (async () =>
        new Response(JSON.stringify({ id: 'v2', status: 'failed', error: { message: '内容不合规' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch
      const bad = await p.poll!('v2', action)
      expect(bad.status).toBe('error')
      expect(bad.error).toContain('内容不合规')
    } finally {
      globalAny.fetch = original
    }
  })
})

/*
 * 用户 2026-12-02：音频和 MiniMax H3 之前被删掉了，现在按官方文档恢复。
 * 这里锁住「参数齐全 + 请求体按文档拼 + 价格按站点口径算」三件事。
 */
describe('token01 恢复的音频与 MiniMax H3', () => {
  it('音频四个模型齐全，参数可配', async () => {
    const p = await loadProvider()
    const audios = p.actions.filter((a) => a.nodeTypes?.includes('audio'))
    expect(audios.map((a) => a.model).sort()).toEqual([
      'IndexTTS-2-Emotion',
      'seed-tts-2.0',
      'speech-2.8-hd',
      'speech-2.8-turbo',
    ])
    const minimax = audios.find((a) => a.model === 'speech-2.8-turbo')!
    const keys = (minimax.fields ?? []).map((f) => f.key)
    for (const key of ['voiceId', 'emotion', 'speed', 'pitch', 'format', 'sampleRate', 'outputMode']) {
      expect(keys, minimax.id + ' 缺参数 ' + key).toContain(key)
    }
    const indextts = audios.find((a) => a.model === 'IndexTTS-2-Emotion')!
    const emoKeys = (indextts.fields ?? []).map((f) => f.key)
    // 文档里的八维情感权重一个都不能少
    for (const key of ['emo_happy', 'emo_angry', 'emo_sad', 'emo_afraid', 'emo_disgusted', 'emo_melancholic', 'emo_surprised', 'emo_calm']) {
      expect(emoKeys, indextts.id + ' 缺情感维度 ' + key).toContain(key)
    }
    expect(emoKeys).toContain('emoControl')
  })

  it('音频报价按字数 / 秒数随文字变化（不是写死的）', async () => {
    const p = await loadProvider()
    const base = { values: {}, labels: {}, summary: '', resources: { image: 0, video: 0, audio: 0, text: 0 } }
    const turbo = p.actions.find((a) => a.model === 'speech-2.8-turbo')!
    const empty = turbo.sendLabel!({ ...base, actionId: turbo.id, promptText: '' })
    // 汉字算 2 个字符：1 万字 = 2 万字符 × 2 元/万字符… 取一段短文本验证「随字数增长」
    const short = turbo.sendLabel!({ ...base, actionId: turbo.id, promptText: '你好' })
    const long = turbo.sendLabel!({ ...base, actionId: turbo.id, promptText: '你好'.repeat(500) })
    expect(empty).toBe('—')
    expect(short).not.toBe('¥0.00')
    expect(Number(long.slice(1))).toBeGreaterThan(Number(short.slice(1)))
    // 2000 个汉字 = 4000 字符 → 0.4 万 × 2 元 = ¥0.80 量级
    expect(Number(long.slice(1))).toBeGreaterThan(0.3)

    const indextts = p.actions.find((a) => a.model === 'IndexTTS-2-Emotion')!
    const shortTts = indextts.sendLabel!({ ...base, actionId: indextts.id, promptText: '你好' })
    expect(shortTts).toMatch(/^¥/)
  })

  it('MiniMax H3：请求体按官方文档拼（size / metadata.parameters.ratio / 首帧）', async () => {
    const stub = stubFetch()
    try {
      const p = await loadProvider()
      const h3 = p.actions.find((a) => a.model === 'MiniMax-H3')!
      await p.submit(h3, {
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: h3.id,
        prompts: [{ type: 'prompt', value: '一只橘猫伸懒腰' }],
        values: { duration: 6, resolution: '768p', ratio: '9:16', frameMode: 'first', seed: 7 },
        resources: [{ kind: 'image', url: '/api/canvases/c1/resources/a.png' }],
      })
      const body = stub.calls[0].body as Record<string, unknown>
      expect(body.model).toBe('MiniMax-H3')
      expect(body.duration).toBe(6)
      expect(body.size).toBe('768p')
      expect(body.metadata).toEqual({ parameters: { ratio: '9:16' } })
      expect(String(body.first_frame_url)).toMatch(/^data:image\//)
      // 首帧模式不能带参考素材数组
      expect(body.reference_images).toBeUndefined()
      expect(body.audio_urls).toBeUndefined()
    } finally {
      stub.restore()
    }
  })

  it('MiniMax H3：参考生成走 reference_images + audio_urls', async () => {
    const stub = stubFetch()
    try {
      const p = await loadProvider()
      const h3 = p.actions.find((a) => a.model === 'MiniMax-H3')!
      await p.submit(h3, {
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: h3.id,
        prompts: [{ type: 'prompt', value: '角色说话' }],
        values: { duration: 5, resolution: '768p', ratio: '16:9', frameMode: 'reference' },
        resources: [
          { kind: 'image', url: '/api/canvases/c1/resources/a.png' },
          { kind: 'audio', url: '/api/canvases/c1/resources/b.mp3' },
        ],
      })
      const body = stub.calls[0].body as Record<string, any>
      expect(Array.isArray(body.reference_images)).toBe(true)
      expect(String(body.reference_images[0])).toMatch(/^data:image\//)
      expect(Array.isArray(body.audio_urls)).toBe(true)
      expect(body.first_frame_url).toBeUndefined()
    } finally {
      stub.restore()
    }
  })

  it('MiniMax H3 报价随分辨率 / 时长 / 参考图变化', async () => {
    const p = await loadProvider()
    const base = { labels: {}, summary: '', resources: { image: 0, video: 0, audio: 0, text: 0 } }
    const h3 = p.actions.find((a) => a.model === 'MiniMax-H3')!
    const at = (values: Record<string, unknown>, resources = base.resources) =>
      Number(h3.sendLabel!({ ...base, actionId: h3.id, values, resources }).slice(1))
    const five = at({ duration: 5, resolution: '768p' })
    expect(five).toBeCloseTo(2.5, 2)
    expect(at({ duration: 10, resolution: '768p' })).toBeGreaterThan(five)
    expect(at({ duration: 5, resolution: '2k' })).toBeGreaterThan(five)
    // 前 5 张参考图免费，第 6 张开始每张 0.2 元
    expect(at({ duration: 5, resolution: '768p' }, { ...base.resources, image: 5 })).toBeCloseTo(five, 2)
    expect(at({ duration: 5, resolution: '768p' }, { ...base.resources, image: 6 })).toBeCloseTo(five + 0.2, 2)
  })
})

