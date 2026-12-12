import { describe, expect, it } from 'vitest'
import {
  buildSeparatePrompt,
  currentCanvasId,
  isPublicHttpUrl,
  parseGeneration,
  separateAudio,
  translateArkError,
  DUBBING_LANGUAGES,
} from '../index'
import { notifyUser, type OpsCtx } from '../jobs'
import { fetchBlob, fetchText } from '../mediaSource'

describe('分轨提示词', () => {
  it('按勾选的轨道拼成一句能照做的话', () => {
    expect(buildSeparatePrompt(['speaker'])).toBe('帮我分轨：人声一轨。')
    expect(buildSeparatePrompt(['speaker', 'bgm', 'sfx'])).toBe('帮我分轨：人声一轨，背景音乐一轨，音效一轨。')
  })

  it('没勾任何轨道时按三条全要处理，额外说明另起一行', () => {
    expect(buildSeparatePrompt([], '不要把雨声当成人声')).toBe(
      '帮我分轨：人声一轨，背景音乐一轨，音效一轨。\n不要把雨声当成人声',
    )
  })
})

describe('方舟响应解析', () => {
  it('分轨：读出每条音轨的 type / description / 时长', () => {
    const gen = parseGeneration({
      content: {
        audios: [
          { url: 'https://a/1.wav', type: 'speaker', description: '人声' },
          { url: 'https://a/2.wav', type: 'bgm' },
          { nope: true },
        ],
      },
      usage: { duration_ms: 90120 },
    })
    expect(gen.audios).toHaveLength(2)
    expect(gen.audios[0]).toMatchObject({ type: 'speaker', description: '人声' })
    expect(gen.durationMs).toBe(90120)
    expect(gen.videoUrl).toBeUndefined()
  })

  it('翻配：同时读出视频、译文 / 原文两类字幕', () => {
    const gen = parseGeneration({
      content: {
        video_url: 'https://a/out.mp4',
        audios: [{ url: 'https://a/out.wav' }],
        subtitles: [
          { format: 'srt', url: 'https://a/t.srt' },
          { format: 'jsonl', url: 'https://a/t.jsonl' },
          { format: 'vtt', url: 'https://a/t.vtt' },
        ],
        subtitles_source: [{ format: 'srt', url: 'https://a/s.srt' }],
      },
    })
    expect(gen.videoUrl).toBe('https://a/out.mp4')
    expect(gen.subtitles.map((s) => s.format)).toEqual(['srt', 'jsonl'])
    expect(gen.subtitlesSource).toHaveLength(1)
  })

  it('空响应不抛错，交给上层报「没返回音轨」', () => {
    expect(parseGeneration(null)).toMatchObject({ audios: [], subtitles: [], subtitlesSource: [] })
  })
})

describe('错误翻译', () => {
  it('Key 无效 / 没开通 / 视频下载不到，都给能照做的中文', () => {
    expect(translateArkError(401, { error: { message: 'invalid api key' } }).message).toContain('API Key 无效')
    expect(translateArkError(403, { error: { message: 'model not open' } }).message).toContain('没权限')
    expect(translateArkError(400, { error: { message: 'failed to download video url' } }).message).toContain('公网')
  })

  it('未知错误保留原话，并附 logid 方便找客服', () => {
    const err = translateArkError(500, { error: { message: 'boom' } }, 'abc')
    expect(err.message).toBe('boom（logid abc）')
  })
})

describe('视频地址与画布', () => {
  it('只认公网 http(s)', () => {
    expect(isPublicHttpUrl('https://x/a.mp4')).toBe(true)
    expect(isPublicHttpUrl('/api/canvases/default/resources/abc.mp4')).toBe(false)
  })

  it('没有画布参数时回落到 default', () => {
    expect(currentCanvasId()).toBe('default')
  })

  it('目标语言表里没有重复值', () => {
    const values = DUBBING_LANGUAGES.map((l) => l.value)
    expect(new Set(values).size).toBe(values.length)
  })

  it('语言表覆盖文档里 30 种翻配目标语言', () => {
    const expected = [
      'zh', 'en', 'ja', 'ko', 'de', 'fr', 'pt-BR', 'th', 'id', 'vi', 'ms', 'fil',
      'it', 'ru', 'nl', 'pl', 'tr', 'sv', 'es-ES', 'es-MX', 'ar', 'pt-PT', 'fi',
      'da', 'no', 'cs', 'hu', 'el', 'ro', 'hi',
    ]
    const values = new Set(DUBBING_LANGUAGES.map((l) => l.value))
    expect(expected.filter((code) => !values.has(code))).toEqual([])
  })
})

describe('分轨业务：节点不存在要有清晰错误', () => {
  it('拿不到 doc 时报「找不到音频节点」，而不是静默无反应', async () => {
    const ctx = { tryGet: () => undefined, get: () => undefined } as unknown as OpsCtx
    await expect(
      separateAudio(ctx, { apiKey: 'k', baseUrl: '', model: '' }, { nodeId: 'n1', stems: ['speaker'] }),
    ).rejects.toThrow('找不到这个音频节点')
  })
})

/**
 * 失败必须**看得见**（用户 2026-12-12「点了没反应，失败也不弹任何提示」同类问题）。
 *
 * 旧写法只有 `tryGet('notify')?.[kind]?.()` 一条路，而 notify 由主题插件提供 ——
 * 主题组件没装/没装载时 `?.` 直接把结果静默吞掉。
 */
describe('通知降级：notify 缺失时也不能静默', () => {
  it('有 notify 服务时走 notify', () => {
    const calls: Array<[string, string, unknown]> = []
    const notify = {
      success: (m: string, o?: unknown) => calls.push(['success', m, o]),
      error: (m: string, o?: unknown) => calls.push(['error', m, o]),
      warning: (m: string, o?: unknown) => calls.push(['warning', m, o]),
    }
    const ctx = {
      tryGet: (name: string) => (name === 'notify' ? notify : undefined),
    } as unknown as OpsCtx
    notifyUser(ctx, 'error', '处理失败：boom')
    expect(calls).toEqual([['error', '处理失败：boom', undefined]])
  })

  it('★ 没有 notify 服务时退到画布浮字，而不是什么都不发生', () => {
    const notes: Array<[string, unknown]> = []
    const canvas = { notify: (m: string, o?: unknown) => notes.push([m, o]) }
    const ctx = {
      tryGet: (name: string) => (name === 'canvas' ? canvas : undefined),
    } as unknown as OpsCtx
    notifyUser(ctx, 'error', '处理失败：boom')
    expect(notes).toHaveLength(1)
    expect(notes[0][0]).toBe('处理失败：boom')
    expect(notes[0][1]).toMatchObject({ source: 'seed-audio-tools', followPointer: true })
  })

  it('两种服务都没有时也不抛错（调用方不必到处 try）', () => {
    const ctx = { tryGet: () => undefined } as unknown as OpsCtx
    expect(() => notifyUser(ctx, 'error', 'x')).not.toThrow()
  })
})

/**
 * 下载结果文件要有自己的超时（上游 CDN 挂住时，顶栏会永远停在「正在翻译视频…」）。
 */
describe('下载超时：上游挂住不能永久卡住', () => {
  it('fetchBlob 超时后抛人话，而不是永远 pending', async () => {
    const original = globalThis.fetch
    globalThis.fetch = ((_url: string, init?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
      })) as typeof fetch
    try {
      await expect(fetchBlob('https://x/a.mp4', undefined, 30)).rejects.toThrow('下载结果超时')
    } finally {
      globalThis.fetch = original
    }
  })

  it('fetchText 超时后抛人话', async () => {
    const original = globalThis.fetch
    globalThis.fetch = ((_url: string, init?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
      })) as typeof fetch
    try {
      await expect(fetchText('https://x/a.srt', undefined, 30)).rejects.toThrow('下载字幕超时')
    } finally {
      globalThis.fetch = original
    }
  })

  it('用户手动取消时说的是「已取消」，不是超时', async () => {
    const original = globalThis.fetch
    globalThis.fetch = ((_url: string, init?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
      })) as typeof fetch
    const ac = new AbortController()
    try {
      const p = fetchBlob('https://x/a.mp4', ac.signal, 60_000)
      ac.abort()
      await expect(p).rejects.toThrow('已取消')
    } finally {
      globalThis.fetch = original
    }
  })
})

