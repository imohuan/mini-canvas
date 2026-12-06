import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { CanvasResourceStore } from '../store/canvasResources'
import { AssetStore } from '../store/assetStore'
import { makeResolveResourceBytes } from '../tasks/resourceResolver'
import { createMediaApi } from '../tasks/mediaApi'

let root: string
let canvasResources: CanvasResourceStore
let assetStore: AssetStore
let api: ReturnType<typeof createMediaApi>

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'media-api-'))
  canvasResources = new CanvasResourceStore(root)
  assetStore = new AssetStore(root)
  const resolveBytes = makeResolveResourceBytes({
    canvasResources,
    readAssetBytes: (name) => assetStore.readFile(name),
  })
  api = createMediaApi({
    canvasId: 'c1',
    resolveBytes,
    canvasResources,
    assetStore,
    dataRoot: root,
    baseUrl: () => 'http://127.0.0.1:8865',
  })
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

async function saveBigPng() {
  const png = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: '#f00' },
  })
    .png()
    .toBuffer()
  return canvasResources.save('c1', new Uint8Array(png), '.png')
}

describe('createMediaApi', () => {
  it('toDataUrl 压缩到最大边', async () => {
    const saved = await saveBigPng()
    const url = await api.toDataUrl(saved.url, { maxSide: 512, quality: 80 })
    expect(url.startsWith('data:image/webp;base64,')).toBe(true)
    const bytes = Buffer.from(url.split(',')[1], 'base64')
    expect((await sharp(bytes).metadata()).width).toBe(512)
  })

  it('不给处理参数时保留原图字节和类型', async () => {
    const saved = await saveBigPng()
    const url = await api.toDataUrl(saved.url)
    expect(url.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('toLocalPath 不处理时返回原文件路径', async () => {
    const saved = await saveBigPng()
    expect(await api.toLocalPath(saved.url)).toBe(
      path.join(root, 'canvases', 'c1', 'resources', saved.hashName),
    )
  })

  it('toLocalPath 有处理参数时写出压缩文件', async () => {
    const saved = await saveBigPng()
    const file = await api.toLocalPath(saved.url, { maxSide: 400, quality: 70 })
    expect(file).toBeTruthy()
    expect(path.extname(file!)).toBe('.webp')
    const meta = await sharp(await fs.readFile(file!)).metadata()
    expect(meta.width).toBe(400)
  })

  it('toUrl 返回相对变体地址，absolute 时拼上 baseUrl', async () => {
    const saved = await saveBigPng()
    expect(api.toUrl(saved.url, { maxSide: 512, quality: 82 })).toBe(
      saved.url + '?variant=display&max=512&q=82&format=webp',
    )
    expect(api.toUrl(saved.url, { maxSide: 512, quality: 82, absolute: true })).toBe(
      'http://127.0.0.1:8865' + saved.url + '?variant=display&max=512&q=82&format=webp',
    )
  })

  it('info 返回尺寸、字节数和 MIME', async () => {
    const saved = await saveBigPng()
    const info = await api.info(saved.url)
    expect(info?.width).toBe(1200)
    expect(info?.height).toBe(800)
    expect(info?.bytes).toBeGreaterThan(0)
    expect(info?.mime).toBe('image/png')
  })
})
