import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { A2UI_RUNTIME_ID } from '../../packages/plugins/plugin-agent/vite.a2ui'

export default defineConfig({
  plugins: [
    vue(),
    {
      name: 'plume-a2ui-runtime-stub',
      enforce: 'pre',
      resolveId(id) {
        return id === A2UI_RUNTIME_ID ? '\0' + A2UI_RUNTIME_ID : undefined
      },
      /**
       * 单测里不需要真的把 iframe 运行时打出来（那要跑一次完整 vite build，很慢），
       * 只要这个虚拟模块**能解析**、拿到一个字符串占位即可 —— 用到它的只有
       * HtmlCardFrame 的 srcdoc 拼装，单测不会真去渲染那个 iframe。
       *
       * 不挂这个的话，5 个 suite 会在**加载阶段**就炸
       * （Failed to load url virtual:a2ui-runtime），连测试都跑不到。
       */
      load(id) {
        return id === '\0' + A2UI_RUNTIME_ID ? 'export default ""' : undefined
      },
    },
  ],
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // ui 包以"装配壳"身份存在：唯一测试目标是 src/__tests__/nodePluginsAssembly.test.ts
    // （多插件同时装载的整装仲裁，内核包不能反向依赖插件，只能在这一层验）。保留 passWithNoTests
    // 以便清空该目录时仍可按装配壳对待。
    passWithNoTests: true,
  },
})

