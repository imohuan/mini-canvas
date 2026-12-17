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
    /**
     * 进程池（2026-12-18 实测的崩溃）。
     *
     * 这套用例几乎每条都要**真起一个 cloud-server**（监听端口、装内置插件、初始化 Agent），
     * 默认进程池会按核数开满 12 个 worker 同时起服务 —— 内存与句柄一紧，worker 进程就被系统
     * 杀掉，vitest 往已死 worker 发消息时报 `Error: Channel closed`（ERR_IPC_CHANNEL_CLOSED），
     * 整套测试**没有任何结果**就挂了（实测：串行/并行都出现过，5 次里 2 次）。
     *
     * 这里把 worker 数压到 4：既保留并发（整套约 80 秒），又不再把机器压到 worker 被杀。
     * 这是修「测试自己把机器压垮」，不是放宽断言 —— 断言一条没动。
     */
    maxWorkers: 4,
    minWorkers: 1,
  },
})
