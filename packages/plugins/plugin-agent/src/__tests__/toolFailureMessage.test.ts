import { describe, expect, it } from 'vitest'
import { parseToolFailure } from '../model/toolFailure.js'

describe('agent failure rendering', () => {
  it('parses model request failure as inline error', () => {
    const text = '模型请求失败：Connection error.: fetch failed: connect ECONNREFUSED 127.0.0.1:3000（重试已耗尽）'
    expect(parseToolFailure(text).failed).toBe(true)
    expect(parseToolFailure(text).message).toBe(text)
  })
})
