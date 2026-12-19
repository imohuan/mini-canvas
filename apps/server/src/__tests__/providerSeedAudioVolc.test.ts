/**
 * 火山引擎（方舟）Seed Audio 1.5 provider —— 锁住 1.5 的接口形态。
 *
 * 和 1.0 的区别（不是“换个地址”那么简单）：
 *   - 路径是 /api/v3/contents/generations（不是 openspeech 的 /api/v3/tts/create）；
 *   - 正文和素材统一放 content[]，每段素材必须带 role（reference_audio / reference_video）；
 *   - 鉴权是 Authorization: Bearer（不是 X-Api-Key）；
 *   - 返回是 content.audios[]，可能多条，不再有 base64 音频。
 * 这几条错一条就是“看起来成功、其实是空的”。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Provider } from '../providers/types'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PROVIDERS_DIR = path.resolve(HERE, '../../providers')
const REPO_ROOT = path.resolve(HERE, '../../../..')
const DEPLOYED_DIR = path.join(REPO_ROOT, '.plume', 'providers')

/** 装载时注入伪造的账号配置（与官方装载器同一手法：源码前面拼一个常量） */
async function load(values: Record<string, unknown> = { apiKey: 'k-test' }): Promise<Provider> {
  const text = await fs.readFile(path.join(PROVIDERS_DIR, 'seed-audio-volc.js'), 'utf8')
  const cfg = Object.keys(values).length
    ? 'const __mcProviderConfig = ' +
      JSON.stringify({
        accounts: [{ id: 'main', values }],
        values,
        byId: { main: values },
        defaultId: 'main',
      }) +
      ';\n'
    : ''
  const mod = (await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(cfg + text))) as {
    default?: Provider
  }
  if (!mod.default) throw new Error('seed-audio-volc.js 没有 default 导出')
  return mod.default
}

function stubFetch(body: unknown = { content: { audios: [{ url: 'https://cdn.example.com/a.mp3' }] }, usage: { duration_ms: 3200 } }) {
  const globalAny = globalThis as unknown as { fetch: typeof fetch }
  const original = globalAny.fetch
  const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, any> }> = []
  globalAny.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: (init?.headers || {}) as Record<string, string>,
      body: JSON.parse(String(init?.body ?? '{}')),
    })
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return {
    calls,
    restore() {
      globalAny.fetch = original
    },
  }
}

const PROMPT = [{ type: 'prompt' as const, value: '女声清晰自然地说道：欢迎体验音频生成。' }]
const HAS_FFMPEG = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0

function tinyWav(): Buffer {
  const sampleRate = 8000
  const samples = 800
  const data = Buffer.alloc(samples * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

describe('seed-audio-volc provider（Seed Audio 1.5）', () => {
  afterEach(() => {
    delete (globalThis as { __mcProviderConfig?: unknown }).__mcProviderConfig
  })

  it('部署副本与仓库源文件内容一致', async () => {
    const src = await fs.readFile(path.join(PROVIDERS_DIR, 'seed-audio-volc.js'), 'utf8')
    let deployed: string
    try {
      deployed = await fs.readFile(path.join(DEPLOYED_DIR, 'seed-audio-volc.js'), 'utf8')
    } catch {
      return
    }
    expect(deployed.trimEnd()).toBe(src.trimEnd())
  })

  it('导出 id / actions / submit，图标是豆包官方 SVG', async () => {
    const p = await load()
    expect(p.id).toBe('seed-audio-volc')
    expect(p.actions).toHaveLength(1)
    const a = p.actions[0]!
    expect(a.id).toBe('seed-audio-volc:generate')
    expect(a.title).toBe('Seed Audio 1.5')
    expect(a.title).not.toContain('官方')
    expect(a.model).toBe('doubao-seed-audio-1-5-261128')
    expect(a.nodeTypes).toEqual(['audio'])
    expect(a.pollTimeoutMs).toBeGreaterThan(0)
    expect(String(p.icon)).toMatch(/^<svg[\s>]/)
    expect(String(p.icon)).toContain('viewBox="0 0 24 24"')
    expect(String(p.icon)).toContain('#1E37FC')
  })

  it('声明 caps：收 1 段视频 + 6 段音频，不收图片', async () => {
    const p = await load()
    const caps = p.actions[0]!.caps as Record<string, unknown>
    expect(caps.maxReferenceVideos).toBe(1)
    expect(caps.maxReferenceAudios).toBe(6)
    expect(caps.maxReferenceImages).toBe(0)
  })

  it('没填 API Key 时直接说清楚（要方舟 Key，不是 openspeech），不发请求', async () => {
    const stub = stubFetch()
    try {
      const p = await load({})
      const action = p.actions[0]!
      const r = await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id, prompts: PROMPT, resources: [],
      })
      expect('error' in r).toBe(true)
      if ('error' in r) {
        expect(r.error).toContain('方舟 API Key')
        expect(r.error).toContain('API Key 管理')
      }
      expect(stub.calls).toHaveLength(0)
    } finally {
      stub.restore()
    }
  })

  it('接口与鉴权：contents/generations + Bearer + content[]', async () => {
    const stub = stubFetch()
    try {
      const p = await load()
      const action = p.actions[0]!
      const r = await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id,
        prompts: PROMPT,
        values: { format: 'wav', sampleRate: 48000, speechRate: 10, pitchRate: 2, loudnessRate: 0 },
        resources: [],
      })
      expect(r).toEqual({ done: true, urls: ['https://cdn.example.com/a.mp3'] })
      const call = stub.calls[0]!
      expect(call.url).toBe('https://ark.cn-beijing.volces.com/api/v3/contents/generations')
      expect(call.headers.Authorization).toBe('Bearer k-test')
      expect(call.headers['X-Api-Key']).toBeUndefined()
      expect(call.body.model).toBe('doubao-seed-audio-1-5-261128')
      // 1.0 的老字段不能再出现
      expect(call.body.text_prompt).toBeUndefined()
      expect(call.body.references).toBeUndefined()
      expect(call.body.content).toEqual([{ type: 'text', text: '女声清晰自然地说道：欢迎体验音频生成。' }])
      expect(call.body.output_format).toBe('wav')
      expect(call.body.audio_config).toEqual({
        sample_rate: 48000, speech_rate: 10, pitch_rate: 2, loudness_rate: 0,
      })
      expect(call.body.watermark).toBe(false)
    } finally {
      stub.restore()
    }
  })

  it('老配置里存的 openspeech 地址会被忽略（两代接口不通用）', async () => {
    const stub = stubFetch()
    try {
      const p = await load({ apiKey: 'k-test', baseUrl: 'https://openspeech.bytedance.com' })
      const action = p.actions[0]!
      await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id, prompts: PROMPT, resources: [],
      })
      expect(stub.calls[0]!.url).toContain('ark.cn-beijing.volces.com')
    } finally {
      stub.restore()
    }
  })

  it('新配置键 arkBaseUrl 优先，只给域名时补 /api/v3', async () => {
    const stub = stubFetch()
    try {
      const p = await load({ apiKey: 'k-test', arkBaseUrl: 'https://ark.cn-beijing.volces.com' })
      const action = p.actions[0]!
      await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id, prompts: PROMPT, resources: [],
      })
      expect(stub.calls[0]!.url).toBe('https://ark.cn-beijing.volces.com/api/v3/contents/generations')
    } finally {
      stub.restore()
    }
  })

  it('参考音频进 content[]，role=reference_audio，@音频N 编号与顺序一致', async () => {
    const stub = stubFetch()
    try {
      const p = await load()
      const action = p.actions[0]!
      await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id,
        prompts: [
          { type: 'prompt', value: '照着' },
          { type: 'tag', value: 'nB' },
          { type: 'prompt', value: '的声音说你好，然后' },
          { type: 'tag', value: 'nA' },
          { type: 'prompt', value: '接着说再见' },
        ],
        resources: [
          { id: 'nA', kind: 'audio', name: '甲', url: 'data:audio/mp3;base64,AAA' },
          { id: 'nB', kind: 'audio', name: '乙', url: 'data:audio/mp3;base64,BBB' },
        ],
      })
      const body = stub.calls[0]!.body
      expect(body.content.slice(1)).toEqual([
        { type: 'audio_url', audio_url: { url: 'data:audio/mp3;base64,AAA' }, role: 'reference_audio' },
        { type: 'audio_url', audio_url: { url: 'data:audio/mp3;base64,BBB' }, role: 'reference_audio' },
      ])
      expect(body.content[0].text).toBe('照着@音频2的声音说你好，然后@音频1接着说再见')
    } finally {
      stub.restore()
    }
  })

  it.skipIf(!HAS_FFMPEG)('参考音频先用 ffmpeg 预处理成方舟接受的 WAV，再提交', async () => {
    const stub = stubFetch()
    try {
      const p = await load()
      const action = p.actions[0]!
      // 模拟画布资源的真实形态：MP3 被 host 解析成 audio/mpeg，方舟会拒绝这个子类型。
      const input = 'data:audio/mpeg;base64,' + tinyWav().toString('base64')
      await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id,
        prompts: PROMPT,
        resources: [{ id: 'nA', kind: 'audio', name: '参考.mp3', url: input }],
      })
      const content = stub.calls[0]!.body.content as Array<{ audio_url?: { url?: string } }>
      const sent = String(content[1]?.audio_url?.url || '')
      expect(sent).toMatch(/^data:audio\/wav;base64,/)
      expect(sent).not.toContain('audio/mpeg')
      const out = Buffer.from(sent.slice(sent.indexOf(',') + 1), 'base64')
      expect(out.subarray(0, 4).toString('ascii')).toBe('RIFF')
      expect(out.subarray(8, 12).toString('ascii')).toBe('WAVE')
    } finally {
      stub.restore()
    }
  })

  it('没写 @音频N 但连了音频时自动补引用', async () => {
    const stub = stubFetch()
    try {
      const p = await load()
      const action = p.actions[0]!
      await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id,
        prompts: [{ type: 'prompt', value: '你好呀' }],
        resources: [{ id: 'nA', kind: 'audio', url: 'data:audio/mp3;base64,AAA' }],
      })
      const text = String(stub.calls[0]!.body.content[0].text)
      expect(text).toContain('@音频1')
      expect(text).toContain('你好呀')
    } finally {
      stub.restore()
    }
  })

  it('音视频参考（TAV2A）：1 段视频 + 音频，公开地址直接用', async () => {
    const stub = stubFetch()
    try {
      const p = await load()
      const action = p.actions[0]!
      const r = await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id,
        prompts: [{ type: 'prompt', value: '@音频1 给视频配音' }],
        values: { format: 'mp3', speechRate: 0 },
        resources: [
          { id: 'v', kind: 'video', name: '片段', url: 'https://cdn.example.com/clip.mp4' },
          { id: 'a', kind: 'audio', name: '音色', url: 'data:audio/mp3;base64,AAA' },
        ],
      })
      expect('done' in r).toBe(true)
      const content = stub.calls[0]!.body.content as Array<Record<string, unknown>>
      expect(content[1]).toEqual({
        type: 'video_url', video_url: { url: 'https://cdn.example.com/clip.mp4' }, role: 'reference_video',
      })
      expect(content[2]).toEqual({
        type: 'audio_url', audio_url: { url: 'data:audio/mp3;base64,AAA' }, role: 'reference_audio',
      })
    } finally {
      stub.restore()
    }
  })

  it('本地视频：有上传地址时先上传换公网 url，带 Bearer token', async () => {
    const globalAny = globalThis as unknown as { fetch: typeof fetch }
    const original = globalAny.fetch
    const calls: Array<{ url: string; headers: Record<string, string>; body: unknown }> = []
    globalAny.fetch = (async (url: string, init?: RequestInit) => {
      const headers = (init?.headers || {}) as Record<string, string>
      if (String(url).startsWith('https://upload.example.com')) {
        calls.push({ url: String(url), headers, body: init?.body })
        return new Response(JSON.stringify({ url: 'https://cdn.example.com/uploaded.mp4' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      calls.push({ url: String(url), headers, body: JSON.parse(String(init?.body ?? '{}')) })
      return new Response(JSON.stringify({ content: { audios: [{ url: 'https://cdn.example.com/out.mp3' }] } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    try {
      const p = await load({
        apiKey: 'k-test',
        videoUploadUrl: 'https://upload.example.com/v',
        videoUploadToken: 't-1',
      })
      const action = p.actions[0]!
      await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id,
        prompts: [{ type: 'prompt', value: '给这个视频配音' }],
        resources: [{ id: 'v', kind: 'video', name: '本地片段', url: 'data:video/mp4;base64,AAAA' }],
      })
      expect(calls).toHaveLength(2)
      expect(calls[0]!.headers.Authorization).toBe('Bearer t-1')
      const body = calls[1]!.body as { content: Array<Record<string, any>> }
      expect(body.content[1].video_url.url).toBe('https://cdn.example.com/uploaded.mp4')
    } finally {
      globalAny.fetch = original
    }
  })

  it('本地视频且没配上传地址：给一句能照做的错误，不发请求', async () => {
    const globalAny = globalThis as unknown as { fetch: typeof fetch }
    const original = globalAny.fetch
    let called = false
    globalAny.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as typeof fetch
    try {
      const p = await load({ apiKey: 'k-test' })
      const action = p.actions[0]!
      const r = await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id,
        prompts: [{ type: 'prompt', value: '给这个视频配音' }],
        resources: [{ id: 'v', kind: 'video', name: '本地片段', url: 'data:video/mp4;base64,AAAA' }],
      })
      expect('error' in r).toBe(true)
      if ('error' in r) expect(r.error).toContain('视频公网上传地址')
      expect(called).toBe(false)
    } finally {
      globalAny.fetch = original
    }
  })

  it('最多 6 段参考音频，图片被跳过', async () => {
    const stub = stubFetch()
    try {
      const p = await load()
      const action = p.actions[0]!
      await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id,
        prompts: [{ type: 'prompt', value: '@音频1 说话' }],
        resources: [
          { id: 'i1', kind: 'image', url: 'data:image/png;base64,IMG' },
          ...[1, 2, 3, 4, 5, 6, 7].map((i) => ({ id: 'a' + i, kind: 'audio', url: 'data:audio/mp3;base64,A' + i })),
        ],
      })
      const content = stub.calls[0]!.body.content as Array<Record<string, unknown>>
      const audios = content.filter((c) => c.type === 'audio_url')
      expect(audios).toHaveLength(6)
      expect(JSON.stringify(content)).not.toContain('IMG')
    } finally {
      stub.restore()
    }
  })

  it('OGG 强制 48 kHz（官方限制）', async () => {
    const stub = stubFetch()
    try {
      const p = await load()
      const action = p.actions[0]!
      await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id,
        prompts: PROMPT,
        values: { format: 'ogg_opus', sampleRate: 24000 },
        resources: [],
      })
      expect(stub.calls[0]!.body.audio_config.sample_rate).toBe(48000)
    } finally {
      stub.restore()
    }
  })

  it('多条音轨都收下，并去重', async () => {
    const stub = stubFetch({
      content: { audios: [{ url: 'https://a/1.wav' }, { url: 'https://a/2.wav' }, { url: 'https://a/1.wav' }] },
      usage: { final_duration_ms: 12000 },
    })
    try {
      const p = await load()
      const action = p.actions[0]!
      const r = await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id, prompts: PROMPT, resources: [],
      })
      expect('done' in r).toBe(true)
      if ('done' in r) expect(r.urls).toEqual(['https://a/1.wav', 'https://a/2.wav'])
    } finally {
      stub.restore()
    }
  })

  it('方舟错误对象被翻成人话，并带 logid', async () => {
    const globalAny = globalThis as unknown as { fetch: typeof fetch }
    const original = globalAny.fetch
    globalAny.fetch = (async () =>
      new Response(JSON.stringify({ error: { code: 'AuthenticationError', message: 'invalid api key' } }), {
        status: 401,
        headers: { 'content-type': 'application/json', 'x-request-id': 'REQ-1' },
      })) as typeof fetch
    try {
      const p = await load()
      const action = p.actions[0]!
      const r = await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id, prompts: PROMPT, resources: [],
      })
      expect('error' in r).toBe(true)
      if ('error' in r) {
        expect(r.error).toContain('API Key')
        expect(r.error).toContain('REQ-1')
      }
    } finally {
      globalAny.fetch = original
    }
  })

  it('提示词为空 → 直接报错，不浪费一次调用', async () => {
    const stub = stubFetch()
    try {
      const p = await load()
      const action = p.actions[0]!
      const r = await p.submit(action, {
        canvasId: 'c1', nodeId: 'n1', actionId: action.id, prompts: [], resources: [],
      })
      expect('error' in r).toBe(true)
      expect(stub.calls).toHaveLength(0)
    } finally {
      stub.restore()
    }
  })

  it('价格：带视频参考按 6 元/分钟，不带按 1 元/分钟，都带「约」', async () => {
    const p = await load()
    const action = p.actions[0]!
    const text = '这是一段用于报价测试的旁白文字，长度大概六十个字左右，用来估算生成音频的时长和价格，差不多就这样了。'
    const plain = action.sendLabel!({
      actionId: action.id, values: {}, labels: {}, summary: '', promptText: text,
      resources: { image: 0, video: 0, audio: 0, text: 0 },
    })
    const video = action.sendLabel!({
      actionId: action.id, values: {}, labels: {}, summary: '', promptText: text,
      resources: { image: 0, video: 1, audio: 1, text: 0 },
    })
    expect(plain).toMatch(/^约 ¥/)
    expect(video).toMatch(/^约 ¥/)
    const n1 = Number(plain.replace('约 ¥', ''))
    const n2 = Number(video.replace('约 ¥', ''))
    expect(n2).toBeGreaterThan(n1 * 5)
    expect(n2).toBeLessThan(n1 * 7)
  })

  it('selectLabel 写清格式 / 采样率 / 模式', async () => {
    const p = await load()
    const action = p.actions[0]!
    const label = action.selectLabel!({
      actionId: action.id, values: { format: 'wav', sampleRate: 48000 }, labels: {}, summary: '',
      resources: { image: 0, video: 1, audio: 2, text: 0 },
    })
    expect(label).toBe('WAV · 48kHz · 视频配音')

    // 44.1 kHz 不能被四舍五入成 44kHz（那是个不存在的档位）
    const cd = action.selectLabel!({
      actionId: action.id, values: { format: 'mp3', sampleRate: 44100 }, labels: {}, summary: '',
      resources: { image: 0, video: 0, audio: 0, text: 0 },
    })
    expect(cd).toBe('MP3 · 44.1kHz · 文生音频')
  })
})

