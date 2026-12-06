// @vitest-environment happy-dom
/**
 * 视频 / 可视化节点 / 加载态三套分档共用 TierTrack 后，仍要确认：
 * - 档位标签真的在轨道里，选中唯一；
 * - 只有中间 / 右侧两个手柄；
 * - 详情会跟着选中的档位换；
 * - 恢复默认写到各自真实的 settings key。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import type { SettingEntry, SettingsPanelSource } from '@plume-canvas/canvas-render'
import TierTimelineSettings from '../TierTimelineSettings.vue'
import RasterTierSettings from '../RasterTierSettings.vue'
import LoadingTierSettings from '../LoadingTierSettings.vue'

const GROUP = '节点/测试'

function settingsWith(values: Record<string, unknown>): SettingsPanelSource {
  const entries = (): SettingEntry[] =>
    Object.entries(values).map(([key, value]) => ({
      group: GROUP,
      key,
      schema: {
        type: typeof value === 'number' ? 'number' : 'select',
        default: value as number | string,
        label: key,
        ...(typeof value === 'number' ? {} : { options: [{ value: String(value) }] }),
      },
      value: value as string | number | boolean,
    }))
  return {
    groups: () => [GROUP],
    groupOf: (group: string) => (group === GROUP ? entries() : []),
    set: (key: string, value: unknown) => {
      values[key] = value
      return true
    },
    onChange: () => ({ dispose() {} }),
  }
}

const VIDEO_VALUES: Record<string, unknown> = {
  videoTier3Width: 160,
  videoTier3Height: 160,
  videoTier2Width: 512,
  videoTier2Height: 512,
  videoTier3Zoom: 0.3,
  videoTier2Zoom: 0.45,
  videoThumbQuality: 80,
  minZoom: 0.2,
}

const RASTER_VALUES: Record<string, unknown> = {
  uiNodeRasterTier1Scale: '1',
  uiNodeRasterTier2Zoom: 0.45,
  uiNodeRasterTier2Scale: '2',
  uiNodeRasterTier3Zoom: 0.3,
  uiNodeRasterTier3Scale: '4',
  uiNodeAllowNetwork: true,
  minZoom: 0.2,
}

const LOADING_VALUES: Record<string, unknown> = {
  nodeLoadingTier2Zoom: 0.6,
  nodeLoadingTier3Zoom: 0.35,
  minZoom: 0.2,
}

let app: App | undefined

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.innerHTML = ''
})

function mount(component: unknown, sectionId: string, values: Record<string, unknown>) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () =>
      h(component as never, {
        group: GROUP,
        sectionId,
        settings: settingsWith(values),
      }),
  })
  app.mount(host)
  return host
}

function segmentTexts(host: HTMLElement): string[] {
  return [...host.querySelectorAll('.tier-seg__name')].map((el) => el.textContent?.trim() ?? '')
}

describe('视频分档复用通用轨道', () => {
  it('三段标签在轨道里，第一档是原生帧且没有尺寸滑块', async () => {
    const host = mount(
      TierTimelineSettings,
      'section/canvas/node/video-tiers',
      { ...VIDEO_VALUES },
    )
    await nextTick()

    expect(segmentTexts(host)).toEqual(['低清', '中清', '原生'])
    expect(host.querySelectorAll('.tier-seg')).toHaveLength(3)
    expect(host.querySelectorAll('.tier-handle')).toHaveLength(2)

    host.querySelector<HTMLButtonElement>('.tier-seg.is-high')?.click()
    await nextTick()
    expect(host.textContent).toContain('原生帧')
    expect(host.textContent).toContain('原生尺寸，不额外缩放')
    expect(host.querySelector('[aria-label="最大帧尺寸"]')).toBeFalsy()
  })
})

describe('可视化节点分档复用通用轨道', () => {
  it('轨道显示 4× / 2× / 1×，点低档切到三档详情', async () => {
    const host = mount(
      RasterTierSettings,
      'section/canvas/node/content',
      { ...RASTER_VALUES },
    )
    await nextTick()

    expect(segmentTexts(host)).toEqual(['4×', '2×', '1×'])
    expect(host.querySelectorAll('.tier-handle')).toHaveLength(2)

    host.querySelector<HTMLButtonElement>('.tier-seg.is-low')?.click()
    await nextTick()
    expect(host.querySelector('.tier-seg.is-low')?.classList.contains('is-selected')).toBe(true)
    expect(host.textContent).toContain('三档 · 最清晰')
  })

  it('恢复默认写回五个 uiNodeRaster 字段', async () => {
    const values: Record<string, unknown> = {
      ...RASTER_VALUES,
      uiNodeRasterTier1Scale: '8',
      uiNodeRasterTier2Scale: '4',
      uiNodeRasterTier3Scale: '2',
      uiNodeRasterTier3Zoom: 0.1,
    }
    const host = mount(RasterTierSettings, 'section/canvas/node/content', values)
    await nextTick()

    host.querySelector<HTMLButtonElement>('.tier-panel__reset')?.click()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(values.uiNodeRasterTier1Scale).toBe('1')
    expect(values.uiNodeRasterTier2Zoom).toBe(0.45)
    expect(values.uiNodeRasterTier2Scale).toBe('2')
    expect(values.uiNodeRasterTier3Zoom).toBe(0.3)
    expect(values.uiNodeRasterTier3Scale).toBe('4')
  })
})

describe('加载态分档复用通用轨道', () => {
  it('三段是极简 / 精简 / 完整，只有两个阈值手柄', async () => {
    const host = mount(
      LoadingTierSettings,
      'section/canvas/node/loading-tiers',
      { ...LOADING_VALUES },
    )
    await nextTick()

    expect(segmentTexts(host)).toEqual(['极简', '精简', '完整'])
    expect(host.querySelectorAll('.tier-handle')).toHaveLength(2)
    expect(host.querySelector('.tier-seg.is-selected')?.classList.contains('is-high')).toBe(true)
  })

  it('恢复默认写回 0.6 / 0.35', async () => {
    const values: Record<string, unknown> = {
      ...LOADING_VALUES,
      nodeLoadingTier2Zoom: 0.2,
      nodeLoadingTier3Zoom: 0.1,
    }
    const host = mount(LoadingTierSettings, 'section/canvas/node/loading-tiers', values)
    await nextTick()

    host.querySelector<HTMLButtonElement>('.tier-panel__reset')?.click()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(values.nodeLoadingTier2Zoom).toBe(0.6)
    expect(values.nodeLoadingTier3Zoom).toBe(0.35)
  })
})

describe('轨道高度', () => {
  it('比旧版更矮：轨道 32px、色块 26px', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync('src/components/settings/TierTrack.vue', 'utf8')
    expect(source).toMatch(/\.tier-track__rail\s*\{[^}]*height:\s*32px/s)
    expect(source).toMatch(/\.tier-track__fill\s*\{[^}]*height:\s*26px/s)
  })
})
