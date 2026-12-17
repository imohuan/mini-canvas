import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    /**
     * 这些用例都要**真的起一个 cloud-server**（建数据目录、装内置插件、初始化 Agent 配置），
     * 冷启动在 Windows 上就是几秒级。默认的 5000ms 在全量并发跑时不够用 ——
     * 同一个用例单独跑能过、全量跑就随机变红（2026-12-17 实测：失败数在 18~47 之间跳）。
     *
     * 放宽到 30 秒：真出问题的时候它照样会红，只是不会因为「机器今天慢一点」就误报。
     */
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
