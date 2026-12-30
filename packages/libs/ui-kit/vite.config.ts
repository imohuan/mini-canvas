import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'
import { uiKitDebugLocPlugin } from './src/vite-plugin-debug-loc'

const SRC_DIR = fileURLToPath(new URL('./src', import.meta.url))
const DIST_DIR = fileURLToPath(new URL('./dist', import.meta.url))
const src = (rel: string) => path.join(SRC_DIR, rel)

/**
 * lib 发布的样式与入口收尾：
 * - Vite 解出的 CSS（组件 scoped 样式 / vue-sonner 等）写成 components.css，并让 index.js 引入；
 * - `@plume-canvas/ui-kit/styles.css` 是宿主 Tailwind 入口用的源码 host.css
 *   （@theme / @source / 颜色映射），不能和编译后的组件 CSS 混成同一份。
 */
function uiKitLibOutputPlugin(): Plugin {
  return {
    name: 'plume-ui-kit-lib-output',
    closeBundle() {
      cpSync(path.join(SRC_DIR, 'styles', 'host.css'), path.join(DIST_DIR, 'styles.css'))
      const indexPath = path.join(DIST_DIR, 'index.js')
      const code = readFileSync(indexPath, 'utf8')
      if (!code.includes('./components.css')) {
        writeFileSync(indexPath, code + '\nimport "./components.css";\n', 'utf8')
      }
    },
  }
}

export default defineConfig(({ command, mode }) => ({
  // lib 模式：给 npm 发布产出库；其它模式仍保留组件库预览页。
  ...(mode === 'lib'
    ? {
        build: {
          lib: {
            // 发布形态按子路径 import 的几个入口都要有真实 dist 产物。
            // 多入口让 Rollup 共享 chunk：componentConfig 的响应式状态全局只有一份。
            entry: {
              index: src('index.ts'),
              componentConfig: src('componentConfig.ts'),
              shadcnFamilies: src('shadcnFamilies.ts'),
              'theme/fonts': src('theme/fonts.ts'),
              'vite-plugin-debug-loc': src('vite-plugin-debug-loc.ts'),
            },
            name: 'PlumeUiKit',
            formats: ['es'] as const,
            fileName: (_format: string, entryName: string) => `${entryName}.js`,
          },
          outDir: 'dist',
          emptyOutDir: true,
          cssCodeSplit: false,
          rollupOptions: {
            external: ['vue', 'vue/compiler-sfc', 'reka-ui', '@vueuse/core', 'vue-sonner'],
            output: { assetFileNames: 'components.css' },
          },
        },
      }
    : {}),
  plugins: [
    // 组件库自己的预览页也可以用同一套调试标记（仅 dev）。
    ...(command === 'serve' ? [uiKitDebugLocPlugin({ root: fileURLToPath(new URL('../..', import.meta.url)) })] : []),
    vue(),
    tailwindcss(),
    ...(mode === 'lib' ? [uiKitLibOutputPlugin()] : []),
  ],
  // 预览页与依赖必须共用同一份 Vue。pnpm 会把 @lucide/vue、@vuelor/picker 装到
  // 不同 peer 上下文里，各自各带一份 Vue；不统一时 Lucide 图标的 inject 会拿到
  // 另一份运行时的空上下文，表现为整页白屏。
  resolve: {
    dedupe: ['vue', 'reka-ui', '@vueuse/core'],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5295,
    strictPort: false,
    // 启动服务时不要自动弹浏览器：由人或代理手动打开页面
    open: false,
  },
}))
