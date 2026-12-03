/**
 * 平台列表的分类与排序（用户 2026-12-03）。
 *
 * 锁三件事：
 * 1. 默认「全部」，但自带（无文件内置 / 随包自带 / 插件自带）排在用户自己的前面；
 * 2. 每个分类只收对应的行，数量与分类一致；
 * 3. 同一类里启用的在前、停用的在后。
 */
import { describe, it, expect } from 'vitest'
import { Context } from '@plume-canvas/canvas-data'
import { createProviderManagerService, type ProviderRow } from '../providerManagerService'

function row(patch: Partial<ProviderRow> & { id: string }): ProviderRow {
  return {
    file: patch.id + '.js',
    enabled: true,
    actions: 1,
    config: [],
    accounts: [],
    ...patch,
  } as ProviderRow
}

function setup(rows: ProviderRow[]) {
  // 不触网：关掉自动刷新，只装数据
  const ctx = new Context()
  const svc = createProviderManagerService(ctx)
  svc.state.rows = rows
  return svc
}

const ROWS: ProviderRow[] = [
  row({ id: 'mine-a', origin: 'user', title: '我的 A', enabled: true }),
  row({ id: 'mine-b', origin: 'user', title: '我的 B', enabled: false }),
  row({ id: 'shipped', origin: 'builtin', title: '随包', enabled: true }),
  row({ id: 'from-plugin', origin: 'plugin', title: '插件带来的', enabled: false, owner: { kind: 'plugin', id: 'p', title: '插件' } }),
  row({ id: 'agent-chat', file: '', builtin: true, title: 'Agent 对话', enabled: true }),
]

describe('平台的分类与排序', () => {
  it('默认显示全部，且自带排在最上面（无文件内置 → 随包 → 插件 → 我的）', () => {
    const svc = setup(ROWS)
    expect(svc.state.filter).toBe('all')
    expect(svc.visibleRows().map((r) => r.id)).toEqual(['agent-chat', 'shipped', 'from-plugin', 'mine-a', 'mine-b'])
  })

  it('同一类里启用的在前、停用的在后', () => {
    const svc = setup([
      row({ id: 'z-off', origin: 'user', title: '停用的', enabled: false }),
      row({ id: 'a-on', origin: 'user', title: '启用的', enabled: true }),
    ])
    expect(svc.visibleRows().map((r) => r.id)).toEqual(['a-on', 'z-off'])
  })

  it('各分类只收对应的行；「自带」含随包、插件与无文件内置', () => {
    const svc = setup(ROWS)
    svc.setFilter('builtin')
    expect(svc.visibleRows().map((r) => r.id)).toEqual(['agent-chat', 'shipped', 'from-plugin'])
    svc.setFilter('user')
    expect(svc.visibleRows().map((r) => r.id)).toEqual(['mine-a', 'mine-b'])
    svc.setFilter('enabled')
    expect(svc.visibleRows().map((r) => r.id)).toEqual(['agent-chat', 'shipped', 'mine-a'])
    svc.setFilter('disabled')
    expect(svc.visibleRows().map((r) => r.id)).toEqual(['from-plugin', 'mine-b'])
  })

  it('分类数量与筛选结果一致', () => {
    const svc = setup(ROWS)
    const c = svc.filterCounts()
    expect(c).toEqual({ all: 5, enabled: 3, disabled: 2, builtin: 3, user: 2 })
    for (const key of ['all', 'enabled', 'disabled', 'builtin', 'user'] as const) {
      svc.setFilter(key)
      expect(svc.visibleRows().length).toBe(c[key])
    }
  })

  it('老接口没给 origin 时按「数据目录」处理（不误判成自带）', () => {
    const svc = setup([row({ id: 'legacy', title: '老平台' })])
    expect(svc.isBuiltinRow(svc.state.rows[0]!)).toBe(false)
    expect(svc.canDelete(svc.state.rows[0]!)).toBe(true)
  })
})
