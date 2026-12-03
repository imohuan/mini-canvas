/**
 * 参考卡片「为什么不能用」的三种说法（用户 2026-12-03）。
 *
 * 用户口径：卡片标红之外，hover 要在下方给一句人话，
 * 而且「模型不收这种素材」和「这类连多了」要说不同的话。
 */
import { describe, expect, it } from 'vitest'
import { refTileIssue, refTileIssues, summarizeIssues } from '../refTileIssues'

const tile = (key: string, kind: string) => ({ key, kind })

describe('refTileIssue', () => {
  it('模型不收这种素材 → error，说明移除后才能发送', () => {
    const tiles = [tile('a', 'video')]
    const issue = refTileIssue(tiles[0], { accepts: ['image'], tiles })
    expect(issue?.level).toBe('error')
    expect(issue?.text).toContain('不支持视频')
  })

  it('模型收这种素材 → 没有问题', () => {
    const tiles = [tile('a', 'video')]
    expect(refTileIssue(tiles[0], { accepts: ['image', 'video'], tiles })).toBeNull()
  })

  it('没声明能力时一律不报错（老 provider 行为不变）', () => {
    const tiles = [tile('a', 'video')]
    expect(refTileIssue(tiles[0], { tiles })).toBeNull()
  })

  it('超出上限只标多出来的那几段，并给出总数', () => {
    const tiles = [tile('a', 'video'), tile('b', 'video'), tile('c', 'video')]
    const ctx = { accepts: ['video'], maxRefs: { video: 2 }, tiles }
    expect(refTileIssue(tiles[0], ctx)).toBeNull()
    expect(refTileIssue(tiles[1], ctx)).toBeNull()
    const third = refTileIssue(tiles[2], ctx)
    expect(third?.level).toBe('warn')
    expect(third?.text).toContain('最多 2 段')
    expect(third?.text).toContain('3 段')
  })

  it('图片论「张」，视频论「段」（说「3 张图」才像人话）', () => {
    const tiles = [tile('a', 'image'), tile('b', 'image')]
    const issue = refTileIssue(tiles[1], { accepts: ['image'], maxRefs: { image: 1 }, tiles })
    expect(issue?.level).toBe('warn')
    expect(issue?.text).toContain('最多 1 张')
    expect(issue?.text).toContain('2 张')
  })

  it('类型不收优先于数量：即使没超也说类型', () => {
    const tiles = [tile('a', 'audio')]
    const issue = refTileIssue(tiles[0], { accepts: ['video'], maxRefs: { audio: 3 }, tiles })
    expect(issue?.level).toBe('error')
  })
})

describe('refTileIssues / summarizeIssues', () => {
  it('超上限是 warn 级别：调用方据此只做提示、不拦发送', () => {
    const tiles = [tile('a', 'video'), tile('b', 'video')]
    const list = refTileIssues(tiles, { accepts: ['video'], maxRefs: { video: 1 } })
    expect(list).toHaveLength(1)
    expect(list[0].level).toBe('warn')
  })

  it('只把有问题的卡片收进列表', () => {
    const tiles = [tile('a', 'image'), tile('b', 'video')]
    const list = refTileIssues(tiles, { accepts: ['image'] })
    expect(list.map((x) => x.key)).toEqual(['b'])
  })

  it('汇总时先说发不出去的', () => {
    const text = summarizeIssues([
      { level: 'warn', text: '视频最多 2 段' },
      { level: 'error', text: '当前模型不支持音频输入' },
    ])
    expect(text.startsWith('当前模型不支持音频输入')).toBe(true)
  })

  it('「还有 N 处」只数同类的：warn 不能算进发不出去的那句里', () => {
    const text = summarizeIssues([
      { level: 'error', text: '当前模型不支持音频输入' },
      { level: 'warn', text: '视频最多 2 段' },
      { level: 'warn', text: '图片最多 1 张' },
    ])
    expect(text).toBe('当前模型不支持音频输入')
  })

  it('没有问题就返回空串', () => {
    expect(summarizeIssues([])).toBe('')
  })
})
