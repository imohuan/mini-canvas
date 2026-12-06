// @vitest-environment happy-dom
/**
 * 图片分档真的能挂进设置页：
 * - 三档切换卡都在，尺寸和区间能直接看到；
 * - 轨道上只有中 / 高两条阈值手柄；
 * - 点中档卡片后，属性面板跟着换。
 *
 * 只测模型挡不住“组件一挂载就报错”，所以这里用真实 DOM 挂一遍。
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import type { SettingEntry, SettingsPanelSource } from '@plume-canvas/canvas-render'
import TierTimelineSettings from '../TierTimelineSettings.vue'

const GROUP = '节点/缩略图'

function settingsWith(values: Record<string, unknown>): SettingsPanelSource {
  const entries = (): SettingEntry[] =>
    Object.entries(values).map(([key, value]) => ({
      group: GROUP,
      key,
      schema: { type: 'number', default: value as number, label: key },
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

const VALUES: Record<string, unknown> = {
  imageTier3Width: 160,
  imageTier3Height: 160,
  imageTier2Width: 512,
  imageTier2Height: 512,
  imageDisplayMaxSide: 1080,
  imageTier3Zoom: 0.3,
  imageTier2Zoom: 0.45,
  imageThumbQuality: 80,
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

describe('图片分档时间轴', () => {
  it('挂载后三档标签在轨道里，另有两条阈值手柄', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp({
      render: () =>
        h(TierTimelineSettings, {
          group: GROUP,
          sectionId: 'section/canvas/node/image-tiers',
          settings: settingsWith({ ...VALUES }),
        }),
    })
    app.mount(host)
    await nextTick()

    expect(host.querySelector('[data-tier-section="section/canvas/node/image-tiers"]')).toBeTruthy()
    expect(host.querySelectorAll('.tier-seg')).toHaveLength(3)
    expect(host.querySelectorAll('.tier-seg__name')).toHaveLength(3)
    expect(host.querySelectorAll('.tier-handle')).toHaveLength(2)
    expect(host.querySelectorAll('.tier-seg.is-selected')).toHaveLength(1)

    const text = host.textContent ?? ''
    expect(text).toContain('低清')
    expect(text).toContain('中清')
    expect(text).toContain('高清')
    expect(text).not.toContain('Tier2Width')

    const accessible = [...host.querySelectorAll('.tier-seg')]
      .map((el) => el.getAttribute('aria-label') ?? '')
      .join(' ')
    expect(accessible).toContain('160px')
    expect(accessible).toContain('512px')
    expect(accessible).toContain('1080px')
  })

  it('点中档色块，选中区间高亮且属性面板切到中清档', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp({
      render: () =>
        h(TierTimelineSettings, {
          group: GROUP,
          sectionId: 'section/canvas/node/image-tiers',
          settings: settingsWith({ ...VALUES }),
        }),
    })
    app.mount(host)
    await nextTick()

    const midCard = host.querySelector<HTMLButtonElement>('.tier-seg.is-mid')
    expect(midCard).toBeTruthy()
    midCard?.click()
    await nextTick()

    expect(host.querySelector('.tier-seg.is-mid')?.classList.contains('is-selected')).toBe(true)
    expect(midCard?.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('.tier-detail__name')?.textContent).toContain('中清档')
  })

  it('点恢复默认，把尺寸、阈值、质量一起写回默认值', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const values: Record<string, unknown> = {
      ...VALUES,
      imageTier3Zoom: 2,
      imageTier2Zoom: 2,
      imageDisplayMaxSide: 400,
      imageThumbQuality: 40,
      imageTier3Width: 320,
    }
    app = createApp({
      render: () =>
        h(TierTimelineSettings, {
          group: GROUP,
          sectionId: 'section/canvas/node/image-tiers',
          settings: settingsWith(values),
        }),
    })
    app.mount(host)
    await nextTick()

    host.querySelector<HTMLButtonElement>('.tier-panel__reset')?.click()
    await new Promise((resolve) => setTimeout(resolve, 260))

    expect(values.imageTier3Zoom).toBe(0.3)
    expect(values.imageTier2Zoom).toBe(0.45)
    expect(values.imageDisplayMaxSide).toBe(1080)
    expect(values.imageThumbQuality).toBe(80)
    expect(values.imageTier3Width).toBe(160)
    expect(values.imageTier3Height).toBe(160)
  })

  it('阈值手柄不用 resize 光标', () => {
    const sources = [
      readFileSync('src/components/settings/TierTimelineSettings.vue', 'utf8'),
      readFileSync('src/components/settings/TierTrack.vue', 'utf8'),
    ].join('\n')
    expect(sources).not.toContain('ew-resize')
    expect(sources).not.toContain('col-resize')
  })
})
