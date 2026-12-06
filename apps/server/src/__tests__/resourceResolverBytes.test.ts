import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { CanvasResourceStore } from '../store/canvasResources'
import { AssetStore } from '../store/assetStore'
import { makeResolveResourceBytes } from '../tasks/resourceResolver'

let root: string
let canvasResources: CanvasResourceStore
let assetStore: AssetStore
let resolveBytes: ReturnType<typeof makeResolveResourceBytes>

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'resolver-bytes-'))
  canvasResources = new CanvasResourceStore(root)
  assetStore = new AssetStore(root)
  resolveBytes = makeResolveResourceBytes({
    canvasResources,
    readAssetBytes: (name) => assetStore.readFile(name),
  })
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('makeResolveResourceBytes', () => {
  it('画布资源返回字节和文件名', async () => {
    const png = await sharp({
      create: { width: 32, height: 24, channels: 3, background: '#fff' },
    })
      .png()
      .toBuffer()
    const bytes = new Uint8Array(png)
    const saved = await canvasResources.save('c1', bytes, '.png')
    const got = await resolveBytes('c1', saved.url)
    expect(got?.name).toBe(saved.hashName)
    expect(got?.bytes).toEqual(bytes)
  })

  it('上传资产返回字节和文件名', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const asset = await assetStore.saveUpload(png, 'a.png')
    const got = await resolveBytes('c1', asset.url)
    expect(got?.name).toBe(asset.url.split('/').pop())
    expect(got?.bytes).toEqual(png)
  })

  it('别的画布 / 路径穿越 / 外部域名返回 undefined', async () => {
    expect(await resolveBytes('c1', '/api/canvases/c2/resources/0123456789abcdef.png')).toBeUndefined()
    expect(await resolveBytes('c1', '/api/canvases/c1/resources/../x.png')).toBeUndefined()
    expect(await resolveBytes('c1', 'https://evil.example.com/a.png')).toBeUndefined()
  })
})
