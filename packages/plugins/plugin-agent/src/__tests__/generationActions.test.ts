import { describe, expect, it } from 'vitest'
import {
  actionById,
  choiceItemsFromActions,
  defaultValuesOfAction,
  loadCanvasNodeKind,
  type GenerationActionView,
} from '../model/generationActions.js'

const ACTIONS: GenerationActionView[] = [
  {
    id: 'img-a',
    title: 'Seedream 4.5',
    description: '高清图片',
    group: '图片',
    providerIcon: '<svg></svg>',
    fields: [
      { key: 'ratio', label: '比例', type: 'select', default: '1:1', options: [{ label: '1:1', value: '1:1' }] },
      { key: 'count', label: '数量', type: 'number', default: 1 },
    ],
    hasSelectLabel: true,
    hasSendLabel: true,
  },
  {
    id: 'video-a',
    title: 'Seedance 2.0',
    description: '视频模型',
    group: '视频',
    fields: [],
  },
]

describe('生成动作', () => {
  it('把动作清单转成卡片 / 分栏选择器条目', () => {
    expect(choiceItemsFromActions(ACTIONS)).toEqual([
      {
        id: 'img-a',
        title: 'Seedream 4.5',
        subtitle: '图片',
        group: '图片',
        desc: '高清图片',
        note: '2 个参数',
        svg: '<svg></svg>',
      },
      {
        id: 'video-a',
        title: 'Seedance 2.0',
        subtitle: '视频',
        group: '视频',
        desc: '视频模型',
        note: '无额外参数',
      },
    ])
  })

  it('按 id 找动作，并取默认参数', () => {
    expect(actionById(ACTIONS, 'img-a')?.title).toBe('Seedream 4.5')
    expect(defaultValuesOfAction(ACTIONS[0]!)).toEqual({ ratio: '1:1', count: 1 })
  })

  it('从画布节点读取类型，给默认模型兜底', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      json: async () => ({ nodes: [{ id: 'n1', type: 'audio' }], edges: [] }),
    })) as unknown as typeof fetch
    await expect(loadCanvasNodeKind('c1', 'n1', '', fetchImpl)).resolves.toBe('audio')
  })
})
