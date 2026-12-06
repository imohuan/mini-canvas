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
  it('挂载后有三档切换卡和两条阈值手柄', async () => {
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
    expect(host.querySelectorAll('.tier-tab')).toHaveLength(3)
    expect(host.querySelectorAll('.tier-seg')).toHaveLength(3)
    expect(host.querySelectorAll('.tier-handle')).toHaveLength(2)

    const text = host.textContent ?? ''
    expect(text).toContain('160px')
    expect(text).toContain('512px')
    expect(text).toContain('1080px')
    expect(text).not.toContain('Tier2Width')
  })

  it('点中档切换卡，属性面板切到中清档', async () => {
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

    const midCard = host.querySelector<HTMLButtonElement>('.tier-tab.is-mid')
    expect(midCard).toBeTruthy()
    midCard?.click()
    await nextTick()

    expect(host.querySelector('.tier-tab.is-mid')?.classList.contains('is-selected')).toBe(true)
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

    host.querySelector<HTMLButtonElement>('.tier-timeline__reset')?.click()
    await new Promise((resolve) => setTimeout(resolve, 260))

    expect(values.imageTier3Zoom).toBe(0.3)
    expect(values.imageTier2Zoom).toBe(0.45)
    expect(values.imageDisplayMaxSide).toBe(1080)
    expect(values.imageThumbQuality).toBe(80)
    expect(values.imageTier3Width).toBe(160)
    expect(values.imageTier3Height).toBe(160)
  })

  it('阈值手柄不用 resize 光标', () => {
    const source = readFileSync('src/components/settings/TierTimelineSettings.vue', 'utf8')
    expect(source).not.toContain('ew-resize')
    expect(source).not.toContain('col-resize')
  })
})
