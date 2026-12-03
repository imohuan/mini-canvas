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
import type { OpsCtx } from '../jobs'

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

