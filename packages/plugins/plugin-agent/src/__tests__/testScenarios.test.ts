/**
 * test 模型的场景表（用户口径 2026-12-01）。
 *
 * 两条要求分别钉住：
 *   ① 每个场景都是一个独立模型，**模型名就是它测的内容**；
 *   ② 通用路由模型能靠文本认出同一个场景（两边共用一张表，不会出现两套行为）。
 */
import { describe, it, expect } from 'vitest'
import {
  TEST_SCENARIOS,
  ROUTER_MODEL_ID,
  LEGACY_ROUTER_MODEL_IDS,
  scenarioOfModelId,
  scenarioOfText,
  testModelIds,
} from '../server/agent/testScenarios'

describe('场景清单', () => {
  it('每个场景有唯一 key，名字直接说明测什么', () => {
    const keys = TEST_SCENARIOS.map((s) => s.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const s of TEST_SCENARIOS) {
      expect(s.name).toContain('测试')
      expect(s.description.length).toBeGreaterThan(0)
    }
  })

  it('至少覆盖「多工具连续执行」与「读取图片」两个本次要复现的场景', () => {
    expect(TEST_SCENARIOS.some((s) => s.key === 'multi-tool')).toBe(true)
    expect(TEST_SCENARIOS.some((s) => s.key === 'image-read')).toBe(true)
  })

  it('有生成审批卡的调试场景', () => {
    expect(TEST_SCENARIOS.some((s) => s.key === 'generation-approval')).toBe(true)
  })

  it('模型清单：路由模型排第一，后面是每个场景', () => {
    const ids = testModelIds()
    expect(ids[0]).toBe(ROUTER_MODEL_ID)
    expect(ids.length).toBe(1 + TEST_SCENARIOS.length)
    expect(ids).toContain(TEST_SCENARIOS[0].name)
  })

  it('路由模型叫「路由」，不再叫 test（用户口径 2026-12-01）', () => {
    expect(ROUTER_MODEL_ID).toBe('路由')
    expect(testModelIds()).not.toContain('test模型')
    // 旧 id 要能被迁移清理掉
    expect(LEGACY_ROUTER_MODEL_IDS).toContain('test模型')
  })
})

describe('按模型名 / 文本认场景', () => {
  it('独立模型：key 和显示名都认', () => {
    const s = TEST_SCENARIOS[0]
    expect(scenarioOfModelId(s.key)?.key).toBe(s.key)
    expect(scenarioOfModelId(s.name)?.key).toBe(s.key)
    expect(scenarioOfModelId('别的模型')).toBeUndefined()
  })

  it('路由模型：一句话就能点名场景', () => {
    expect(scenarioOfText('跑一下多工具连续执行')?.key).toBe('multi-tool')
    expect(scenarioOfText('帮我看看读取图片的卡片')?.key).toBe('image-read')
    expect(scenarioOfText('模拟工具失败')?.key).toBe('tool-failure')
    expect(scenarioOfText('断流试试')?.key).toBe('stream-cut')
  })

  it('认不出场景时返回 undefined（调用方回退到 ::test 指令）', () => {
    expect(scenarioOfText('今天天气怎么样')).toBeUndefined()
    expect(scenarioOfText('')).toBeUndefined()
  })
})
