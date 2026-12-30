/**
 * snapIntoBoard —— 发布到分镜组时的吸附写入契约。
 *
 * 1. 没有可吸附的节点时必须返回 false（不再谎报成功）；
 * 2. `_storyboardSize` 必须是节点进组前的真实尺寸（保留已有记录或当前 size），
 *    不能写死 320×240，否则拖出分镜组后尺寸恢复错。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@plume-canvas/plugin-sdk'
import { publishCells, snapIntoBoard, type PublishDeps } from '../publish'

interface N {
  id: string
  type?: string
  parentId?: string
  position?: { x: number; y: number }
  size?: { w: number; h: number }
  data?: Record<string, unknown>
}

function makeCtx(nodes: Map<string, N>) {
  const updates: Array<{ id: string; patch: Record<string, unknown> }> = []
  const reasons: string[] = []
  const doc = {
    getNode: (id: string) => nodes.get(id),
    updateNode: (id: string, patch: Record<string, unknown>) => {
      const n = nodes.get(id)
      if (!n) return
      const next: N = { ...n, ...patch } as N
      if (patch.data && n.data) next.data = { ...n.data, ...(patch.data as Record<string, unknown>) }
      nodes.set(id, next)
      updates.push({ id, patch })
    },
    transaction: <T>(reason: string, fn: () => T): T => {
      reasons.push(reason)
      return fn()
    },
  }
  const ctx = {
    tryGet: (name: string) => (name === 'doc' ? doc : undefined),
  } as unknown as Context
  return { ctx, updates, reasons, nodes }
}

describe('snapIntoBoard', () => {
  it('没有任何可吸附节点 → 返回 false，不写槽位表', () => {
    const nodes = new Map<string, N>([
      ['board', { id: 'board', type: 'storyboard', position: { x: 0, y: 0 }, size: { w: 400, h: 300 }, data: { rows: 1, cols: 1, slots: [null] } }],
    ])
    const { ctx, updates } = makeCtx(nodes)
    expect(snapIntoBoard(ctx, 'board', new Map([[0, 'missing']]), 1, 1)).toBe(false)
    expect(updates).toHaveLength(0)
  })

  it('保留节点当前实际尺寸作为脱离时恢复尺寸，不写死 320×240', () => {
    const nodes = new Map<string, N>([
      ['board', { id: 'board', type: 'storyboard', position: { x: 0, y: 0 }, size: { w: 400, h: 300 }, data: { rows: 1, cols: 1, slots: [null] } }],
      ['img', { id: 'img', type: 'image', position: { x: 0, y: 0 }, size: { w: 360, h: 270 }, data: { imageWidth: 16, imageHeight: 9 } }],
    ])
    const { ctx, reasons } = makeCtx(nodes)
    expect(snapIntoBoard(ctx, 'board', new Map([[0, 'img']]), 1, 1)).toBe(true)
    expect(reasons).toContain('storyboard-publish-snap')
    const img = nodes.get('img')!
    expect(img.parentId).toBe('board')
    expect(img.data?._storyboardSize).toEqual({ w: 360, h: 270 })
    expect(img.data?._storyboardSlot).toBe(0)
    expect(nodes.get('board')!.data?.slots).toEqual(['img'])
  })

  it('已有 _storyboardSize 记录时优先保留它', () => {
    const nodes = new Map<string, N>([
      ['board', { id: 'board', type: 'storyboard', position: { x: 0, y: 0 }, size: { w: 400, h: 300 }, data: { rows: 1, cols: 1, slots: [null] } }],
      ['img', {
        id: 'img', type: 'image', position: { x: 0, y: 0 }, size: { w: 100, h: 100 },
        data: { imageWidth: 16, imageHeight: 9, _storyboardSize: { w: 500, h: 400 } },
      }],
    ])
    const { ctx } = makeCtx(nodes)
    expect(snapIntoBoard(ctx, 'board', new Map([[0, 'img']]), 1, 1)).toBe(true)
    expect(nodes.get('img')!.data?._storyboardSize).toEqual({ w: 500, h: 400 })
  })
})

describe('publishCells（分镜组）：一张图片都没建出来不留空分镜组', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('cells 为空时清理刚建的分镜组，返回失败并带原因', async () => {
    vi.stubGlobal(
      'Image',
      class {
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        naturalWidth = 10
        naturalHeight = 10
        set src(_v: string) {
          this.onload?.()
        }
      },
    )
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        if (tag !== 'canvas') return {}
        return {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: () => {} }),
          toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['x'])),
        }
      },
    })

    const removed: string[] = []
    const boardId = 'board-new'
    const deps: PublishDeps = {
      ctx: {} as never,
      getNodeData: () => ({ imageWidth: 10, imageHeight: 10, url: 'https://x/a.png' }),
      getNodeRect: () => undefined,
      putBlob: async () => 'ref-1',
      resolveRef: async () => undefined,
      addImageNodeFromResource: () => null,
      createGroup: () => null,
      createNode: () => boardId,
      setNodeSize: () => {},
      connectEdge: () => {},
      transaction: (_reason, fn) => fn(),
      removeNodes: (ids) => { removed.push(...ids) },
    }
    const res = await publishCells(deps, 'src-node', 1, 1, [0], 'storyboard')
    expect(res.ok).toBe(false)
    expect(res.reason).toContain('建图片节点失败')
    expect(removed).toEqual([boardId])
  })
})
