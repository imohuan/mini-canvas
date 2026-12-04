/**
 * 启动画面 = 「墨光呼吸」（用户 2026-12-04 选定）。
 *
 * 要钉住三件事：
 * 1. 启动页（RenderProvider）与打开画布（App.vue）用的是**同一个组件**，
 *    不是各写一套 —— 两套皮肤会让人以为出了两个系统；
 * 2. 画面里只有字标 + 细线 + 一行说明，没有转圈/进度条那套；
 * 3. SSR 能直接渲染（首屏没有内核、没有主题插件时也要能出画面）。
 */
import { describe, it, expect } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { BootGlow } from '@plume-canvas/vue-render'

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

describe('BootGlow：墨光呼吸', () => {
  it('SSR 渲染出字标、流动细线与说明文字', async () => {
    const html = await renderToString(createSSRApp({ render: () => h(BootGlow, { message: '正在打开画布…' }) }))
    expect(html).toContain('boot-glow')
    expect(html).toContain('word-ch')
    expect(html).toContain('bg-glow--cyan')
    expect(html).toContain('rule')
    expect(html).toContain('正在打开画布…')
    // 旧的转圈/进度条不该再出现
    expect(html).not.toContain('boot-track')
    expect(html).not.toContain('boot-ring')
  })

  it('启动页与打开画布都复用同一个组件', () => {
    const provider = read('../../../../packages/engine/vue-render/src/RenderProvider.vue')
    const app = read('../App.vue')
    expect(provider).toContain("import BootGlow from './components/BootGlow.vue'")
    expect(provider).toContain('<BootGlow')
    expect(app).toContain("import { BootGlow } from '@plume-canvas/vue-render'")
    expect(app).toContain('<BootGlow')
    expect(app).toContain('正在打开画布…')
  })
})
