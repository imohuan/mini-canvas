import { describe, it, expect } from 'vitest'
import sharp from 'sharp'
import {
  isWithinInputLimit,
  normalizeVariantOptions,
  renderImageVariant,
  variantCacheKey,
} from '../media/imageVariant'

describe('normalizeVariantOptions', () => {
  it('夹取非法参数', () => {
    expect(normalizeVariantOptions({ max: 'abc', q: 'abc' })).toEqual({
      maxSide: 256,
      quality: 40,
      format: 'webp',
    })
    expect(normalizeVariantOptions({ max: '99999', q: '200' })).toEqual({
      maxSide: 4096,
      quality: 95,
      format: 'webp',
    })
    expect(normalizeVariantOptions({ max: '1', q: '1' })).toEqual({
      maxSide: 256,
      quality: 40,
      format: 'webp',
    })
  })

  it('只认白名单格式', () => {
    expect(normalizeVariantOptions({ format: 'jpeg' }).format).toBe('jpeg')
    expect(normalizeVariantOptions({ format: 'png' }).format).toBe('png')
    expect(normalizeVariantOptions({ format: 'gif' }).format).toBe('webp')
  })
})

describe('variantCacheKey', () => {
  it('缓存键包含源文件版本', () => {
    const base = {
      canvasId: 'c1',
      sourceName: 'a.png',
      sourceSize: 10,
      sourceMtimeMs: 1,
      maxSide: 1080,
      quality: 82,
      format: 'webp' as const,
    }
    expect(variantCacheKey(base)).not.toBe(variantCacheKey({ ...base, sourceMtimeMs: 2 }))
    expect(variantCacheKey(base)).not.toBe(variantCacheKey({ ...base, sourceSize: 11 }))
    expect(variantCacheKey(base)).not.toBe(variantCacheKey({ ...base, maxSide: 512 }))
    expect(variantCacheKey(base)).not.toBe(variantCacheKey({ ...base, quality: 80 }))
  })
})

describe('renderImageVariant', () => {
  it('把 4000×3000 缩到最大边 1080 的 WebP', async () => {
    const png = await sharp({
      create: { width: 4000, height: 3000, channels: 3, background: '#f00' },
    })
      .png()
      .toBuffer()
    const out = await renderImageVariant(new Uint8Array(png), { maxSide: 1080, quality: 82, format: 'webp' })
    expect(out?.mime).toBe('image/webp')
    expect(Math.max(out!.width, out!.height)).toBe(1080)
    expect(out!.bytes.byteLength).toBeLessThan(png.byteLength)
  })

  it('透明 PNG 转 WebP 后仍然有 alpha', async () => {
    const png = await sharp({
      create: { width: 10, height: 10, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer()
    const out = await renderImageVariant(new Uint8Array(png), { maxSide: 512, quality: 82, format: 'webp' })
    expect(out?.mime).toBe('image/webp')
    expect((await sharp(out!.bytes).metadata()).hasAlpha).toBe(true)
  })

  it('小图不会被放大', async () => {
    const png = await sharp({
      create: { width: 200, height: 100, channels: 3, background: '#0f0' },
    })
      .png()
      .toBuffer()
    const out = await renderImageVariant(new Uint8Array(png), { maxSide: 1080, quality: 82, format: 'webp' })
    expect(out?.width).toBe(200)
    expect(out?.height).toBe(100)
  })
})

describe('isWithinInputLimit', () => {
  it('16K 全景图可以生成变体，超过 3 亿像素才拒绝', () => {
    expect(isWithinInputLimit(16114, 7741)).toBe(true)
    expect(isWithinInputLimit(4000, 3000)).toBe(true)
    expect(isWithinInputLimit(30000, 20000)).toBe(false)
  })
})
