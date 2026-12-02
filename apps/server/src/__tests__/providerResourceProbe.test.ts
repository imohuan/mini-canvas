/**
 * 素材探测与 token 计价（用户 2026-12-02）。
 *
 * 用户口径：拖入 / 连上参考图、参考视频后，底栏价格必须跟着变 ——
 * 后台要把素材字节取回来、量出宽高与时长，再交给 provider 的 token 公式。
 *
 * 这里锁三件事：
 * 1. probe 能解析 PNG 宽高与 MP4 时长（不联网，直接给字节）；
 * 2. 文案接口把实测尺寸转进 ActionTextInput.resourceDetails；
 * 3. 素材是外部地址 / 取不到时，provider 只拿到条数，不会瞎猜尺寸。
 */
import { describe, it, expect } from 'vitest'
import { makeResourceProbe } from '../providers/resourceProbe'
import { actionLabelsRoutes } from '../routes/actionLabels'
import { ProviderRegistry } from '../providers/registry'
import type { Provider } from '../providers/types'

/** 最小 PNG（1×1）：足够让 PNG 头解析出宽高 */
function png1x1(): Uint8Array {
  // 1x1 transparent PNG
  const b64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  return new Uint8Array(Buffer.from(b64, 'base64'))
}

/** 最小 MP4：ftyp + moov/mvhd 时长 + moov/trak/tkhd 尺寸 */
function mp4(opts: { width: number; height: number; durationMs: number }): Uint8Array {
  const timescale = 1000
  const duration = opts.durationMs
  const box = (type: string, payload: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + payload.length)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, out.length)
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
    out.set(payload, 8)
    return out
  }
  const concat = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((n, p) => n + p.length, 0)
    const out = new Uint8Array(total)
    let o = 0
    for (const p of parts) {
      out.set(p, o)
      o += p.length
    }
    return out
  }
  const ftyp = box('ftyp', new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d]))
  const mvhdBody = new Uint8Array(20)
  new DataView(mvhdBody.buffer).setUint32(0, 0) // version/flags
  new DataView(mvhdBody.buffer).setUint32(12, timescale)
  new DataView(mvhdBody.buffer).setUint32(16, duration)
  const mvhd = box('mvhd', mvhdBody)
  const tkhdBody = new Uint8Array(84)
  const tdv = new DataView(tkhdBody.buffer)
  tdv.setUint32(0, 0)
  tdv.setUint32(76, opts.width * 65536)
  tdv.setUint32(80, opts.height * 65536)
  const tkhd = box('tkhd', tkhdBody)
  const trak = box('trak', tkhd)
  const moov = box('moov', concat(mvhd, trak))
  return concat(ftyp, moov)
}

describe('resourceProbe：量素材尺寸', () => {
  it('data URL 的 PNG 能读出宽高', async () => {
    const probe = makeResourceProbe({ fetchBytes: async () => undefined })
    const url = 'data:image/png;base64,' + Buffer.from(png1x1()).toString('base64')
    const r = await probe(url, 'image')
    expect(r?.kind).toBe('image')
    expect(r?.width).toBe(1)
    expect(r?.height).toBe(1)
  })

  it('视频能读出宽高与时长', async () => {
    const bytes = mp4({ width: 1280, height: 720, durationMs: 4000 })
    const probe = makeResourceProbe({ fetchBytes: async () => bytes })
    const r = await probe('/api/canvases/c/resources/x.mp4', 'video')
    expect(r?.width).toBe(1280)
    expect(r?.height).toBe(720)
    expect(Math.round((r?.durationMs ?? 0) / 1000)).toBe(4)
  })

  it('取不到字节时返回 undefined（不瞎猜）', async () => {
    const probe = makeResourceProbe({ fetchBytes: async () => undefined })
    expect(await probe('https://example.com/a.png', 'image')).toBeUndefined()
  })
})

describe('文案接口：把实测尺寸交给 provider', () => {
  it('resourceItems 进 probe，结果进 resourceDetails', async () => {
    let seen: unknown
    const provider: Provider = {
      id: 'p',
      actions: [
        {
          id: 'p:video',
          title: 'V',
          nodeTypes: ['video'],
          sendLabel(input) {
            seen = input.resourceDetails
            return '¥1.00'
          },
        },
      ],
      async submit() {
        return { done: true }
      },
    }
    const registry = new ProviderRegistry()
    registry.add(provider)
    const app = actionLabelsRoutes(registry, async () => ({
      kind: 'video',
      width: 1280,
      height: 720,
      durationMs: 4000,
      bytes: 1000,
    }))
    const res = await app.request('/api/actions/labels', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [
          {
            actionId: 'p:video',
            values: {},
            resources: { video: 1 },
            resourceItems: [{ kind: 'video', url: '/api/canvases/c/resources/x.mp4' }],
          },
        ],
      }),
    })
    const body = (await res.json()) as { items: Array<{ sendLabel?: string }> }
    expect(body.items[0].sendLabel).toBe('¥1.00')
    expect(seen).toEqual([{ kind: 'video', width: 1280, height: 720, durationMs: 4000, bytes: 1000 }])
  })

  it('没有 probe（纯框架单测）时只给条数', async () => {
    let seen: unknown
    const provider: Provider = {
      id: 'p',
      actions: [
        {
          id: 'p:image',
          title: 'I',
          nodeTypes: ['image'],
          sendLabel(input) {
            seen = input.resourceDetails
            return '¥0.05'
          },
        },
      ],
      async submit() {
        return { done: true }
      },
    }
    const registry = new ProviderRegistry()
    registry.add(provider)
    const app = actionLabelsRoutes(registry)
    await app.request('/api/actions/labels', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [
          {
            actionId: 'p:image',
            values: {},
            resources: { image: 1 },
            resourceItems: [{ kind: 'image', url: '/x.png' }],
          },
        ],
      }),
    })
    expect(seen).toBeUndefined()
  })
})

