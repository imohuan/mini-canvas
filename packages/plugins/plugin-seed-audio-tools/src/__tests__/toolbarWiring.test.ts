import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { apply, name, Config } from '../index'
import { SEED_AUDIO_NAV_ID } from '../config'

interface SlotCall {
  slot: string
  req: Record<string, unknown>
}

function fakeCtx(attaches: unknown[], slots: SlotCall[]) {
  return {
    tryGet: () => undefined,
    nodes: {
      attach(...args: unknown[]) {
        attaches.push(args)
        return { dispose() {} }
      },
    },
    slots: {
      register(slot: string, req: Record<string, unknown>) {
        slots.push({ slot, req })
        return String(req.id ?? '')
      },
    },
  } as never
}

describe('顶栏接入口', () => {
  it('★ 音频 / 视频都插进现有顶栏插槽，不另挂 out:top（顶栏只能有一个外框）', () => {
    const attaches: unknown[] = []
    const slots: SlotCall[] = []
    apply(fakeCtx(attaches, slots))
    expect(attaches).toEqual([])
    const toolbar = slots.filter((s) => /^audio\.topToolbar$|^video\.topToolbar$/.test(s.slot))
    expect(toolbar.map((s) => s.slot).sort()).toEqual(['audio.topToolbar', 'video.topToolbar'])
    expect(toolbar.every((s) => typeof s.req.component === 'object')).toBe(true)
    expect(toolbar.every((s) => String(s.req.id).startsWith('seed-audio-tools/'))).toBe(true)
  })

  it('槽内条目 id 不重复（两个入口各自独立）', () => {
    const attaches: unknown[] = []
    const slots: SlotCall[] = []
    apply(fakeCtx(attaches, slots))
    const ids = slots.map((s) => String(s.req.id))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('设置里有一页「火山音频工具」', () => {
    const attaches: unknown[] = []
    const slots: SlotCall[] = []
    apply(fakeCtx(attaches, slots))
    expect(
      slots.some(
        (n) =>
          n.slot === 'settings.nav' &&
          n.req.meta &&
          (n.req.meta as Record<string, unknown>).title === SEED_AUDIO_NAV_ID,
      ),
    ).toBe(true)
  })

  it('配置里用同一个分组，面板才收得到', () => {
    const groups = new Set(Object.values(Config).map((f) => f.group))
    expect([...groups]).toEqual([SEED_AUDIO_NAV_ID])
    expect(Config.seedAudioApiKey?.label).toBe('方舟 API Key')
    // 全局 settings 表是平面命名：键必须带 seedAudio 前缀，不能再用泛化名
    expect(Object.keys(Config).sort()).toEqual([
      'seedAudioApiKey',
      'seedAudioBaseUrl',
      'seedAudioModel',
      'seedAudioTosUploadToken',
      'seedAudioTosUploadUrl',
    ])
  })

  it('插件名与包清单里的 pluginName 一致（重装按名字替换）', () => {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
    ) as { plume?: { pluginName?: string } }
    expect(pkg.plume?.pluginName).toBe(name)
  })

  it('★ 入口组件不再自套 .ntp-root（顶栏外框只有一个，由节点顶栏提供）', () => {
    const topBar = readFileSync(
      fileURLToPath(new URL('../SeedAudioToolsTopBar.vue', import.meta.url)),
      'utf8',
    )
    const template = topBar.slice(topBar.indexOf('<template>'), topBar.lastIndexOf('</template>'))
    // 只看真实 class 属性，注释里解释「为什么不能套」不算违例
    expect(template).not.toMatch(/class="[^"]*ntp-root/)
    expect(template).not.toMatch(/'ntp-root'/)
    expect(template).toContain('nodrag')
    expect(template).toContain('nopan')
  })
})
