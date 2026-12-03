import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { fileURLToPath } from 'node:url'

// plugin-seed-audio-tools —— 前端半（UMD），由插件管理 / 热重载装进画布。
// 宿主共享运行时 external（打进插件会出现双实例）；样式随 JS 内联，宿主只引一个文件。
export default defineConfig({
  plugins: [vue(), cssInjectedByJs()],
  build: {
    define: {
      'process.env.NODE_ENV': '"production"',
    },
    lib: {
      entry: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      name: 'PlumePluginSeedAudioTools',
      formats: ['umd'],
      fileName: () => 'web.js',
    },
    rollupOptions: {
      external: [
        'vue',
        '@vue-flow/core',
        '@plume-canvas/editor',
        '@plume-canvas/kernel',
        '@plume-canvas/plugin-sdk',
        '@plume-canvas/canvas-data',
        '@plume-canvas/canvas-render',
        '@plume-canvas/ui-kit',
      ],
      output: {
        globals: {
          vue: 'Vue',
          '@vue-flow/core': 'VueFlow',
          '@plume-canvas/editor': 'ProseMirrorEditorBundle',
          '@plume-canvas/kernel': 'PlumeKernel',
          '@plume-canvas/plugin-sdk': 'PlumeBase',
          '@plume-canvas/canvas-data': 'PlumeCore',
          '@plume-canvas/canvas-render': 'PlumeRender',
          '@plume-canvas/ui-kit': 'PlumeUiKit',
        },
        exports: 'named',
      },
    },
    cssCodeSplit: false,
    sourcemap: true,
  },
})
