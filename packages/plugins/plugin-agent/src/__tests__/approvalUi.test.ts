import { describe, expect, it } from 'vitest'
import {
  actionToFields,
  generationEditArgs,
  mergeApprovalFields,
  schemaToFields,
} from '../model/approvalUi.js'

describe('审批卡字段转换', () => {
  it('把 MCP inputSchema 的顶层简单字段转成参数组件定义', () => {
    const form = schemaToFields({
      type: 'object',
      properties: {
        ratio: {
          type: 'string',
          title: '画面比例',
          description: '竖屏或横屏',
          enum: ['1:1', '16:9'],
          default: '1:1',
        },
        strength: {
          type: 'number',
          title: '强度',
          minimum: 0,
          maximum: 1,
          multipleOf: 0.1,
        },
        enhance: { type: 'boolean', title: '增强提示词' },
      },
    })

    expect(form.unsupported).toBe(false)
    expect(form.complexKeys).toEqual([])
    expect(form.fields).toEqual([
      {
        key: 'ratio',
        label: '画面比例',
        description: '竖屏或横屏',
        type: 'select',
        options: [
          { label: '1:1', value: '1:1' },
          { label: '16:9', value: '16:9' },
        ],
        default: '1:1',
      },
      {
        key: 'strength',
        label: '强度',
        type: 'number',
        min: 0,
        max: 1,
        step: 0.1,
      },
      {
        key: 'enhance',
        label: '增强提示词',
        type: 'boolean',
      },
    ])
  })

  it('嵌套 object / array 标记为复杂字段，交给 JSON 编辑器兜底', () => {
    const form = schemaToFields({
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        options: { type: 'object', properties: { seed: { type: 'number' } } },
        references: { type: 'array', items: { type: 'string' } },
      },
    })

    expect(form.unsupported).toBe(true)
    expect(form.complexKeys).toEqual(['options', 'references'])
    expect(form.fields.map((f) => f.key)).toEqual(['prompt'])
  })

  it('把用户改过的顶层字段合并回原始工具参数，不丢其它字段', () => {
    const next = mergeApprovalFields(
      JSON.stringify({ canvasId: 'c1', nodeId: 'n1', values: { ratio: '1:1' }, prompt: '猫' }),
      { ratio: '16:9', enhance: true },
    )

    expect(JSON.parse(next)).toEqual({
      canvasId: 'c1',
      nodeId: 'n1',
      values: { ratio: '16:9' },
      prompt: '猫',
      enhance: true,
    })
  })

  it('生成动作字段转成同一套参数定义', () => {
    const fields = actionToFields({
      fields: [
        { key: 'ratio', kind: 'ratio', label: '比例', type: 'select', options: [{ label: '1:1', value: '1:1' }] },
        { key: 'duration', label: '时长', type: 'number', min: 1, max: 10, unit: '秒' },
        { key: 'style', label: '风格', type: 'grid', options: [{ label: '写实', value: 'real' }], columns: 2 },
      ],
    })

    expect(fields).toEqual([
      {
        key: 'ratio',
        kind: 'ratio',
        label: '比例',
        type: 'select',
        options: [{ label: '1:1', value: '1:1' }],
      },
      {
        key: 'duration',
        label: '时长',
        type: 'number',
        min: 1,
        max: 10,
        unit: '秒',
      },
      {
        key: 'style',
        label: '风格',
        type: 'grid',
        options: [{ label: '写实', value: 'real' }],
        columns: 2,
      },
    ])
  })

  it('生成卡确认时覆盖 model / prompt / values，并保留画布和节点', () => {
    const next = generationEditArgs(
      JSON.stringify({
        canvasId: 'c1',
        nodeId: 'n1',
        actionId: 'old',
        prompt: '旧提示词',
        values: { ratio: '1:1', old: true },
      }),
      {
        actionId: 'new',
        prompt: '新提示词',
        values: { ratio: '16:9' },
      },
    )

    expect(JSON.parse(next)).toEqual({
      canvasId: 'c1',
      nodeId: 'n1',
      actionId: 'new',
      prompt: '新提示词',
      values: { ratio: '16:9' },
    })
  })
})
