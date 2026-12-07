import { describe, it, expect } from 'vitest'
import { translateMessage, createTranslateState } from '../server/agent/translate.js'

describe('模型请求失败的可见性', () => {
  it('可恢复失败仍在重试时只提示进度，不误报最终失败', () => {
    const state = createTranslateState()
    const events = translateMessage({
      type: 'event_msg',
      payload: {
        type: 'request_end',
        status: 'retryable',
        attempt: 1,
        retry_in_ms: 1000,
        error_code: 'network',
        error_message: 'connect ECONNREFUSED 127.0.0.1:3000',
      },
    }, state)

    expect(events[0]).toEqual({
      type: 'notice',
      message: '模型请求失败，正在第 1 次尝试后自动重试（约 1000 ms）',
    })
  })

  it('重试耗尽的 retryable 是最终失败，不能降级成隐藏 notice', () => {
    const state = createTranslateState()
    const events = translateMessage({
      type: 'event_msg',
      payload: {
        type: 'request_end',
        status: 'retryable',
        error_code: 'network',
        error_message: 'connect ECONNREFUSED 127.0.0.1:3000',
      },
    }, state)

    expect(events).toHaveLength(1)
    expect(events[0]).toEqual({
      type: 'error',
      message: '模型请求失败：connect ECONNREFUSED 127.0.0.1:3000（重试已耗尽）',
    })
  })

  it('fatal 仍保留“不会重试”口径，abort 与 completed 不提示', () => {
    const state = createTranslateState()
    expect(translateMessage({
      type: 'event_msg',
      payload: { type: 'request_end', status: 'fatal', error_code: 'auth', error_message: '密钥无效' },
    }, state)[0]).toEqual({ type: 'error', message: '模型请求失败：密钥无效（不会重试，需要先改配置）' })
    expect(translateMessage({ type: 'model_msg', payload: { type: 'request_end', status: 'completed' } }, state)).toEqual([])
    expect(translateMessage({ type: 'model_msg', payload: { type: 'request_end', status: 'aborted' } }, state)).toEqual([])
  })
})
