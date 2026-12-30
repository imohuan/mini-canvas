import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { fileURLToPath } from 'node:url'

// plugin-node-3d-preview —— lib 打包（UMD）供"第三方已打包 js"场景。
// vue / 内核 external（宿主只允许一份）；three 必须内联：宿主没有暴露 THREE 全局
// （sharedGlobals 里没有它），external 出去加载时会直接 ReferenceError。css 内联进单份 js。
export default defineConfig({
  plugins: [vue(), cssInjectedByJs()],
  // 内联的第三方库可能自带 process.env.NODE_ENV；浏览器没有 process，不替换会 ReferenceError。
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  build: {
    lib: {
      entry: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      name: 'PlumePluginNode3dPreview',
      formats: ['umd'],
      fileName: () => 'plugin-node-3d-preview.js',
    },
    rollupOptions: {
      external: ['vue', '@plume-canvas/canvas-data', '@plume-canvas/plugin-sdk', '@plume-canvas/canvas-render'],
      output: {
        globals: {
          vue: 'Vue',
          '@plume-canvas/canvas-data': 'PlumeCore',
          '@plume-canvas/plugin-sdk': 'PlumeBase',
          '@plume-canvas/canvas-render': 'PlumeRender',
        },
      },
    },
    cssCodeSplit: false,
    sourcemap: true,
  },
})
