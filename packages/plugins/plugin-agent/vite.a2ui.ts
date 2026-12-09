import { build as viteBuild, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

export const A2UI_RUNTIME_ID = 'virtual:a2ui-runtime'

/**
 * 把 iframe 用的参数组件运行时打成字符串，内联进卡片 srcdoc。
 *
 * 插件包和 apps/web 都要挂这个插件：开发时页面通过 apps/web 的 Vite 加载源码，
 * 发布时插件包又走自己的 UMD 构建，两边必须解析同一个虚拟模块。
 */
export function a2uiRuntimePlugin(): Plugin {
  let cached: string | undefined
  let building: Promise<string> | undefined

  async function buildRuntime(): Promise<string> {
    const result = await viteBuild({
      configFile: false,
      root: fileURLToPath(new URL('.', import.meta.url)),
      logLevel: 'silent',
      plugins: [vue(), tailwindcss(), cssInjectedByJs()],
      define: {
        'process.env.NODE_ENV': '"production"',
      },
      build: {
        write: false,
        emptyOutDir: false,
        cssCodeSplit: false,
        minify: 'esbuild',
        lib: {
          entry: fileURLToPath(new URL('./src/ui/render/a2uiRuntime.ts', import.meta.url)),
          name: 'PlumeA2UIRuntime',
          formats: ['iife'],
          fileName: () => 'a2ui-runtime.js',
        },
      },
    })
    const outputs = Array.isArray(result) ? result : [result]
    const code = outputs
      .flatMap((item) => ('output' in item ? item.output : []))
      .filter((item) => item.type === 'chunk')
      .map((item) => item.code)
      .join('\n')
    if (!code) throw new Error('[a2ui-runtime] 运行时没有产出 JS')
    return code
  }

  return {
    name: 'plume-a2ui-runtime',
    resolveId(id) {
      if (id === A2UI_RUNTIME_ID) return '\0' + A2UI_RUNTIME_ID
      return undefined
    },
    async load(id) {
      if (id !== '\0' + A2UI_RUNTIME_ID) return undefined
      if (!cached) {
        building ??= buildRuntime()
          .then((code) => {
            cached = code
            return code
          })
          .finally(() => {
            building = undefined
          })
      }
      const code = cached ?? (await building)
      return 'export default ' + JSON.stringify(code)
    },
  }
}
