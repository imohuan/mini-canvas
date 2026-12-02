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
  it('图片只有 GPT 系列，且音频动作全部移除', async () => {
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
    expect(p.actions.filter((a) => a.nodeTypes?.includes('audio'))).toEqual([])
  })

  it('视频包含 magi-2 / Seedance 2.0 / 2.5 / 两个 chaofen', async () => {
    const p = await loadProvider()
    const videos = p.actions.filter((a) => a.nodeTypes?.includes('video'))
    expect(videos.map((a) => a.model).sort()).toEqual([
      'Doubao-Seedance-2.0',
      'Doubao-Seedance-2.5',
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
    for (const key of ['size', 'quality', 'strict_reference', 'n']) {
      expect(imageKeys, image.id + ' 缺参数 ' + key).toContain(key)
    }
  })
})

describe('token01 请求体拼装', () => {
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
        values: { size: '2K', quality: 'high', strict_reference: true },
      })
      expect(r).toEqual({ done: true, urls: ['https://img.test/a.png'] })
      expect(stub.calls[0].url.endsWith('/v1/images/generations')).toBe(true)
      expect(stub.calls[0].body).toMatchObject({
        model: 'gpt-image-2.6',
        prompt: '一只橘猫',
        size: '2K',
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
        values: { size: '1024x1536' },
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

