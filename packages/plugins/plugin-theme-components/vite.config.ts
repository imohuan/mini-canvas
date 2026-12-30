import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { fileURLToPath } from 'node:url'

// plugin-theme-components —— 默认主题的「通用组件」半边。
//   pnpm build → lib 打包（UMD），供"已打包 js 主题插件"场景；
//   cssInjectedByJs：样式随 js 一起注入（宿主不一定有单独加载 css 的入口）。
export default defineConfig({
  plugins: [vue(), cssInjectedByJs()],
  // 第三方依赖（reka-ui / @vuelor/picker）内联后自带 process.env.NODE_ENV，
  // 不替换就会在浏览器里 ReferenceError: process is not defined。
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  build: {
    lib: {
      entry: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      name: 'PlumePluginThemeComponents',
      formats: ['umd'],
      fileName: () => 'plugin-theme-components.js',
    },
    rollupOptions: {
      // 宿主共享运行时只此一份（apps/web/src/sharedGlobals.ts 挂到 window，插件靠全局取件）。
      // 内联 kernel / plugin-sdk / ui-kit 会各带一份 EventBus / componentConfig / reka-ui 上下文，
      // 宿主注册的事件名与组件配置状态在插件里都读不到。
      external: [
        'vue',
        '@plume-canvas/canvas-data',
        '@plume-canvas/canvas-render',
        '@plume-canvas/kernel',
        '@plume-canvas/plugin-sdk',
        '@plume-canvas/ui-kit',
        '@plume-canvas/ui-kit/componentConfig',
        '@plume-canvas/ui-kit/theme/fonts',
      ],
      output: {
        globals: {
          vue: 'Vue',
          '@plume-canvas/canvas-data': 'PlumeCore',
          '@plume-canvas/canvas-render': 'PlumeRender',
          '@plume-canvas/kernel': 'PlumeKernel',
          '@plume-canvas/plugin-sdk': 'PlumeBase',
          '@plume-canvas/ui-kit': 'PlumeUiKit',
          '@plume-canvas/ui-kit/componentConfig': 'PlumeUiKit',
          '@plume-canvas/ui-kit/theme/fonts': 'PlumeUiKit',
        },
      },
    },
    cssCodeSplit: false,
    sourcemap: true,
  },
})
