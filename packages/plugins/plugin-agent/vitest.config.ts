import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      'virtual:a2ui-runtime': fileURLToPath(
        new URL('./src/ui/render/a2uiRuntime.stub.ts', import.meta.url),
      ),
    },
  },
  test: { include: ['src/**/*.test.ts'], environment: 'node', passWithNoTests: true },
})
