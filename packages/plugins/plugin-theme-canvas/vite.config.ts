import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { fileURLToPath } from 'node:url'

// plugin-theme-canvas —— 默认主题的「画布外观」半边（节点壳 / 连线 / 背景）。
// 与 components 半边各自独立打包；两边互不 import，共享的启动默认值住在引擎 @plume-canvas/canvas-render。
export default defineConfig({
  plugins: [vue(), cssInjectedByJs()],
  // 内联的第三方依赖（ui-kit-shadcn → reka-ui）带 process.env.NODE_ENV，
  // 不替换浏览器里会 ReferenceError: process is not defined。
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  build: {
    lib: {
      entry: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      name: 'PlumePluginThemeCanvas',
      formats: ['umd'],
      fileName: () => 'plugin-theme-canvas.js',
    },
    rollupOptions: {
      // 宿主共享运行时只此一份（apps/web/src/sharedGlobals.ts）；内联会造出第二份 kernel / ui-kit。
      external: [
        'vue',
        '@vue-flow/core',
        '@plume-canvas/canvas-data',
        '@plume-canvas/canvas-render',
        '@plume-canvas/kernel',
        '@plume-canvas/plugin-sdk',
        '@plume-canvas/ui-kit',
      ],
      output: {
        globals: {
          vue: 'Vue',
          '@vue-flow/core': 'VueFlow',
          '@plume-canvas/canvas-data': 'PlumeCore',
          '@plume-canvas/canvas-render': 'PlumeRender',
          '@plume-canvas/kernel': 'PlumeKernel',
          '@plume-canvas/plugin-sdk': 'PlumeBase',
          '@plume-canvas/ui-kit': 'PlumeUiKit',
        },
      },
    },
    cssCodeSplit: false,
    sourcemap: true,
  },
})
