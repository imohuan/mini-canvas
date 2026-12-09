import { describe, expect, it } from 'vitest'
import {
  mergeGenerationValues,
  normalizeGenerationDefaults,
  valuesForAction,
} from '../model/generationDefaults.js'
import { GenerationDefaultsStore } from '../server/agent/generationDefaultsStore.js'
import type { AgentKvPort } from '../server/ports.js'

function fakeKv(): AgentKvPort {
  const data = new Map<string, unknown>()
  return {
    async get<T>(type: string, key: string): Promise<T | undefined> {
      return data.get(type + '/' + key) as T | undefined
    },
    async set(type: string, key: string, value: unknown): Promise<void> {
      data.set(type + '/' + key, value)
    },
  }
}

describe('生成默认参数', () => {
  it('归一化只保留合法类型与对象 values', () => {
    const d = normalizeGenerationDefaults({
      byType: {
        image: { actionId: 'img', values: { ratio: '16:9' } },
        video: { actionId: 'video', values: null },
        bad: { actionId: 'x', values: {} },
      },
      byAction: {
        img: { values: { quality: 'high' } },
      },
    })
    expect(d.byType.image).toEqual({ actionId: 'img', values: { ratio: '16:9' } })
    expect(d.byType.video).toEqual({ actionId: 'video', values: {} })
    expect('bad' in d.byType).toBe(false)
    expect(d.byAction.img).toEqual({ values: { quality: 'high' } })
  })

  it('按动作类型 + 动作 id 取默认值，动作自己的优先', () => {
    const d = normalizeGenerationDefaults({
      byType: { video: { actionId: 'v1', values: { ratio: '16:9', duration: 5 } } },
      byAction: { v1: { values: { ratio: '9:16' } } },
    })
    expect(valuesForAction(d, 'video', 'v1')).toEqual({ ratio: '9:16', duration: 5 })
  })

  it('换了一个动作时，不把另一个模型的类型默认参数串过去', () => {
    const d = normalizeGenerationDefaults({
      byType: { video: { actionId: 'v1', values: { ratio: '16:9', duration: 5 } } },
      byAction: { v2: { values: { ratio: '9:16' } } },
    })
    expect(valuesForAction(d, 'video', 'v2')).toEqual({ ratio: '9:16' })
  })

  it('合并顺序：默认 < 节点已存 < AI 明确给', () => {
    const d = normalizeGenerationDefaults({
      byType: { image: { actionId: 'img', values: { ratio: '1:1', count: 1 } } },
      byAction: { img: { values: { quality: 'high' } } },
    })
    expect(
      mergeGenerationValues(d, 'image', 'img', { count: 2 }, { count: 4, seed: 7 }),
    ).toEqual({ ratio: '1:1', count: 4, quality: 'high', seed: 7 })
  })
})

describe('GenerationDefaultsStore', () => {
  it('按 Agent 配置保存与读取', async () => {
    const kv = fakeKv()
    let agent = 'a'
    const store = new GenerationDefaultsStore(kv, () => agent)
    await store.save(normalizeGenerationDefaults({ byType: { image: { actionId: 'img', values: { ratio: '1:1' } } } }))
    expect((await store.get()).byType.image?.actionId).toBe('img')

    agent = 'b'
    expect((await store.get()).byType).toEqual({})
    agent = 'a'
    expect((await store.get()).byType.image?.values).toEqual({ ratio: '1:1' })
  })
})
