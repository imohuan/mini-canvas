import { cpSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'

// 样式源码要能被发布形态按子路径引用（`@plume-canvas/canvas-render/styles/node-theme.css`），
// 但 vite 只会把 CSS 合并成 dist/canvas-render.css，不会保留 styles/ 目录 —— 构建后补一份。
function copyStylesPlugin(): Plugin {
  return {
    name: 'plume-canvas-render-copy-styles',
    closeBundle() {
      cpSync(
        fileURLToPath(new URL('./src/styles', import.meta.url)),
        fileURLToPath(new URL('./dist/styles', import.meta.url)),
        { recursive: true },
      )
    },
  }
}

// 渲染层打成 ESM：Vue / VueFlow / 上游引擎包都按 peer 处理，不进产物。
export default defineConfig({
  plugins: [vue(), copyStylesPlugin()],
  build: {
    lib: {
      entry: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      name: 'PlumeCanvasRender',
      formats: ['es'],
      fileName: () => 'index.js',
    },
    outDir: 'dist',
    emptyOutDir: false,
    sourcemap: true,
    rollupOptions: {
      // 必须同时匹配包根与所有子路径：源码大量从 '@plume-canvas/vue-render/...' 取件，
      // 只写包根会让 Rollup 把整份 vue-render 内联进产物（运行时出现两份模块状态，
      // uiCatalog / feedbackService 各一份，宿主注册了插件却取不到）。
      external: (id: string) =>
        id === 'vue' ||
        id === '@vue-flow/core' ||
        id === '@plume-canvas/kernel' ||
        id === '@plume-canvas/canvas-data' ||
        id === '@plume-canvas/vue-render' ||
        id.startsWith('@plume-canvas/vue-render/'),
    },
  },
})
