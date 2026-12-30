import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const src = (rel: string) => fileURLToPath(new URL(`./src/${rel}`, import.meta.url))

// 通用 Vue 渲染底座：Vue 与内核按 peer 处理。
//
// 每个对外子路径（canvas-render / 测试 / 外部插件按 '@plume-canvas/vue-render/...' 取件）
// 都要有真实的 dist 产物。多入口让 Rollup 产出共享 chunk —— 根入口与子路径拿到的是
// 同一份模块实例（uiCatalog / feedback 等有模块级状态的模块不能各打一份）。
export default defineConfig({
  plugins: [vue()],
  build: {
    lib: {
      entry: {
        index: src('index.ts'),
        context: src('context.ts'),
        shell: src('shell.ts'),
        'contracts/layers': src('contracts/layers.ts'),
        'contracts/feedback': src('contracts/feedback.ts'),
        'contracts/uiCatalog': src('contracts/uiCatalog.ts'),
        'components/slotComposer': src('components/slotComposer.ts'),
        'components/settingsSource': src('components/settingsSource.ts'),
        'components/settingsPanelTypes': src('components/settingsPanelTypes.ts'),
        'SlotHost.vue': src('SlotHost.vue'),
        'RenderProvider.vue': src('RenderProvider.vue'),
        'components/SettingsHost.vue': src('components/SettingsHost.vue'),
        'components/SettingsShell.vue': src('components/SettingsShell.vue'),
        'components/SlotComposer.vue': src('components/SlotComposer.vue'),
        'components/SlotAnchor.vue': src('components/SlotAnchor.vue'),
        'components/BootGlow.vue': src('components/BootGlow.vue'),
      },
      name: 'PlumeVueRender',
      formats: ['es'],
      fileName: (_format, entryName) => `${entryName}.js`,
    },
    outDir: 'dist',
    emptyOutDir: false,
    sourcemap: true,
    rollupOptions: {
      external: ['vue', '@plume-canvas/kernel'],
    },
  },
})
