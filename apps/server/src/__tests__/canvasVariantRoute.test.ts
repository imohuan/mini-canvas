import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { Hono } from 'hono'
import { canvasesRoutes } from '../routes/canvases'
import { CanvasStore } from '../store/canvasStore'
import { CanvasResourceStore } from '../store/canvasResources'
import { CanvasDocument } from '../mcp/canvasDoc'

let root: string
let app: Hono
let statCount = 0

class CountingResourceStore extends CanvasResourceStore {
  override async stat(canvasId: string, hashName: string) {
    statCount += 1
    return await super.stat(canvasId, hashName)
  }
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'canvas-variant-'))
  const store = new CanvasStore(root)
  statCount = 0
  const resources = new CountingResourceStore(root)
  const doc = new CanvasDocument(store, resources, 'default')
  app = new Hono()
  app.route('/', canvasesRoutes(store, resources, doc))
})

afterEach(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true })
})

async function uploadPng(): Promise<{ url: string; bytes: Uint8Array }> {
  const png = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: '#f00' },
  })
    .png()
    .toBuffer()
  const bytes = new Uint8Array(png)
  const res = await app.fetch(
    new Request('http://x/api/canvases/default/resources?name=a.png', {
      method: 'POST',
      body: bytes,
    }),
  )
  expect(res.status).toBe(200)
  const body = (await res.json()) as { url: string }
  return { url: body.url, bytes }
}

describe('GET resource?variant=display', () => {
  it('返回 WebP 变体，第二次命中缓存返回 304', async () => {
    const { url } = await uploadPng()
    const first = await app.fetch(new Request('http://x' + url + '?variant=display&max=512&q=82'))
    expect(first.status).toBe(200)
    expect(first.headers.get('content-type')).toContain('image/webp')
    expect(first.headers.get('etag')).toMatch(/^"v-/)
    const variantBytes = new Uint8Array(await first.arrayBuffer())
    const meta = await sharp(variantBytes).metadata()
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(512)

    const second = await app.fetch(
      new Request('http://x' + url + '?variant=display&max=512&q=82', {
        headers: { 'if-none-match': first.headers.get('etag')! },
      }),
    )
    expect(second.status).toBe(304)
  })

  it('不带 variant 的原图路由行为不变', async () => {
    const { url, bytes } = await uploadPng()
    const before = statCount
    const res = await app.fetch(new Request('http://x' + url))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('image/png')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes)
    expect(statCount).toBe(before)
  })

  it('超大像素图回退原图并标记 x-variant-fallback', async () => {
    // 只改 PNG IHDR 里的宽高声明，避免测试真的分配 3 亿像素。
    // 60000×40000 = 24 亿像素，变体逻辑应在解码前用元信息挡下它。
    const tiny = await sharp({
      create: { width: 10, height: 10, channels: 3, background: '#00f' },
    })
      .png()
      .toBuffer()
    const big = Buffer.from(tiny)
    big.writeUInt32BE(60000, 16)
    big.writeUInt32BE(40000, 20)
    const upload = await app.fetch(
      new Request('http://x/api/canvases/default/resources?name=big.png', {
        method: 'POST',
        body: new Uint8Array(big),
      }),
    )
    const { url } = (await upload.json()) as { url: string }
    const res = await app.fetch(new Request('http://x' + url + '?variant=display'))
    expect(res.status).toBe(200)
    expect(res.headers.get('x-variant-fallback')).toBe('1')
    expect(res.headers.get('content-type')).toContain('image/png')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
})
