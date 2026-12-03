/**
 * 调用记录的「复制给 Agent」（用户 2026-12-03）。
 *
 * 锁三件事：
 * 1. HTTP 链接是**绝对地址**、指向只读接口 `/api/provider-calls/<jobId>`；
 * 2. 整份日志文本包含下单参数、每次请求的 URL / 请求体 / 响应体，且请求体被美化；
 * 3. 记录不存在时不拼出半截文本（返回空串，按钮不会复制出「# 生成调用记录」这种空壳）。
 */
import { describe, it, expect } from 'vitest'
import type { Context } from '@plume-canvas/plugin-sdk'
import { createProviderManagerService, type ProviderCallRecord } from '../providerManagerService'

/** 极简 ctx：只实现被测代码用到的 tryGet / effect（生产里由宿主注入） */
function fakeCtx(settings?: { get(key: string): unknown }): Context {
  return {
    tryGet: (name: string) => (name === 'settings' ? settings : undefined),
    effect: () => () => undefined,
  } as unknown as Context
}

function setup(settings?: { get(key: string): unknown }) {
  return createProviderManagerService(fakeCtx(settings))
}

const RECORD: ProviderCallRecord = {
  jobId: 'job-abc',
  canvasId: 'c1',
  nodeId: 'n1',
  actionId: 'p:img',
  providerId: 'p',
  title: '图片模型',
  startedAt: '2026-12-03T08:00:00.000Z',
  finishedAt: '2026-12-03T08:00:03.000Z',
  status: 'done',
  input: { prompts: [{ type: 'prompt', value: '一只猫' }] },
  calls: [
    {
      seq: 1,
      at: '2026-12-03T08:00:00.100Z',
      method: 'POST',
      url: 'https://api.example.com/v1/images',
      status: 200,
      durationMs: 2100,
      requestBody: '{"model":"m","prompt":"cat"}',
      responseBody: '{"id":"t1","status":"done"}',
      requestHeaders: { authorization: 'sk-1…abcd（已打码）', 'content-type': 'application/json' },
    },
  ],
}

describe('调用记录的复制能力', () => {
  it('HTTP 链接是绝对地址，指向只读接口', () => {
    const svc = setup({ get: () => 'http://127.0.0.1:8865' })
    expect(svc.callLogUrl('job-abc')).toBe('http://127.0.0.1:8865/api/provider-calls/job-abc')
  })

  it('没配后台地址时用当前页面的 origin', () => {
    const svc = setup()
    // Node 里没有 location：结果至少要是「origin + 路径」的结构，不能只是相对路径
    const url = svc.callLogUrl('job-abc')
    expect(url.endsWith('/api/provider-calls/job-abc')).toBe(true)
  })

  it('jobId 会被 URL 编码（不拼出越界路径）', () => {
    const svc = setup({ get: () => 'http://h' })
    expect(svc.callLogUrl('a/b?c')).toBe('http://h/api/provider-calls/a%2Fb%3Fc')
  })

  it('整份日志文本包含下单参数与每次请求（体已美化）', () => {
    const svc = setup({ get: () => 'http://h' })
    svc.state.callDetail = RECORD
    const text = svc.callLogText()
    expect(text).toContain('# 生成调用记录')
    expect(text).toContain('- 任务：图片模型')
    expect(text).toContain('## 下单参数')
    expect(text).toContain('一只猫')
    expect(text).toContain('## #1 POST 200')
    expect(text).toContain('https://api.example.com/v1/images')
    // 请求体是压缩过的 JSON：复制出来要是能读的多行
    expect(text).toContain('"model": "m"')
    expect(text).toContain('## 请求头')
    expect(text).toContain('已打码')
  })

  it('没有记录时返回空串（不会复制一个空壳）', () => {
    const svc = setup()
    expect(svc.callLogText()).toBe('')
  })
})
