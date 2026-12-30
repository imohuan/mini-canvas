import { describe, expect, it } from 'vitest'
import { hash32, makeMediaRef, sourceKeyOf, thumbSizeQualityParam } from '../refKey'

describe('hash32 / sourceKeyOf', () => {
  it('hash32 确定性且为 8 位十六进制', () => {
    expect(hash32('hello')).toBe(hash32('hello'))
    expect(hash32('hello')).toMatch(/^[0-9a-f]{8}$/)
    expect(hash32('hello')).not.toBe(hash32('world'))
  })

  it('sourceKeyOf 优先取文件名（去查询串/锚点），取不到时用哈希', () => {
    expect(sourceKeyOf('/api/canvases/c1/resources/9f2c1a77b3d45e10.png?v=2#x')).toBe('9f2c1a77b3d45e10.png')
    const long = '/x/' + 'a'.repeat(80) + '.mp4'
    expect(sourceKeyOf(long)).toBe(hash32(long))
    expect(sourceKeyOf(long)).toBe(sourceKeyOf(long))
    expect(sourceKeyOf('')).toBe(hash32('empty'))
  })

  it('sourceKeyOf 的尾巴长度上限可配置', () => {
    expect(sourceKeyOf('/x/abcdef.png', 3)).toBe(hash32('/x/abcdef.png'))
    expect(sourceKeyOf('/x/abcdef.png', 20)).toBe('abcdef.png')
  })
})

describe('makeMediaRef：参数化长度上限与短哈希兜底', () => {
  it('正常拼名：prefix-srcKey-param，并清洗非法字符（点号也换成 -）', () => {
    expect(makeMediaRef('img', '/a/b.png', 't2w512h512q80', { maxLength: 120 })).toBe('img-b-png-t2w512h512q80')
    expect(makeMediaRef('img', '/a/b.png', 't2.w=5/0', { maxLength: 120 })).toBe('img-b-png-t2w50')
  })

  it('参数为空 → undefined', () => {
    expect(makeMediaRef('img', '/a/b.png', '', { maxLength: 120 })).toBeUndefined()
    expect(makeMediaRef('img', '/a/b.png', '...', { maxLength: 120 })).toBeUndefined()
  })

  it('未开启短哈希兜底：超长直接 undefined（图片口径 120）', () => {
    // 超长文件名会先被 sourceKeyOf 折成 8 位哈希，所以这里用超长参数触发总长上限
    expect(makeMediaRef('img', '/a/b.png', 'p'.repeat(130), { maxLength: 120 })).toBeUndefined()
    expect(makeMediaRef('img', '/a/b.png', 'p', { maxLength: 4 })).toBeUndefined()
  })

  it('开启短哈希兜底：超长时用 hash32(srcKey) 替换源名，仍受上限约束', () => {
    // 源名尾巴 59 字（未触发 sourceKeyOf 折哈希），加上前缀和参数后 65 字超过 64 → 走短哈希兜底
    const long = '/x/' + 'a'.repeat(55) + '.mp4'
    expect(sourceKeyOf(long)).toBe('a'.repeat(55) + '.mp4')
    expect(('vid-' + 'a'.repeat(55) + '.mp4' + '-p').length).toBeGreaterThan(64)
    const ref = makeMediaRef('vid', long, 'p', { maxLength: 64, fallbackToShortHash: true })
    expect(ref).toBe('vid-' + hash32(sourceKeyOf(long)) + '-p')
    expect(ref!.length).toBeLessThanOrEqual(64)
    expect(makeMediaRef('vid', long, 'p', { maxLength: 64, fallbackToShortHash: true })).toBe(ref)
    expect(makeMediaRef('vid', long, 'p', { maxLength: 5, fallbackToShortHash: true })).toBeUndefined()
  })

  it('名字字符集只含 [A-Za-z0-9_-]', () => {
    const ref = makeMediaRef('img', '/api/canvases/c1/resources/abcd1234.png', 't2w512h512q80', { maxLength: 120 })!
    expect(ref).toMatch(/^[A-Za-z0-9_-]+$/)
  })
})

describe('thumbSizeQualityParam', () => {
  it('档位 + 目标尺寸 + 质量都进参数串', () => {
    expect(thumbSizeQualityParam(2, 512, 512, 0.8)).toBe('t2w512h512q80')
    expect(thumbSizeQualityParam(2, 1024, 512, 0.8)).not.toBe(thumbSizeQualityParam(2, 512, 512, 0.8))
    expect(thumbSizeQualityParam(2, 512, 300, 0.8)).not.toBe(thumbSizeQualityParam(2, 512, 512, 0.8))
    expect(thumbSizeQualityParam(2, 512, 512, 0.5)).not.toBe(thumbSizeQualityParam(2, 512, 512, 0.8))
    expect(thumbSizeQualityParam(3, 512, 512, 0.8)).not.toBe(thumbSizeQualityParam(2, 512, 512, 0.8))
  })

  it('非法尺寸 / 质量按 0 记', () => {
    expect(thumbSizeQualityParam(1, NaN, -3, 0)).toBe('t1w0h0q0')
    expect(thumbSizeQualityParam(1, 512.4, 300.6, 0.805)).toBe('t1w512h301q81')
  })
})
