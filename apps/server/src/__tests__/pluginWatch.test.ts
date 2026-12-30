import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pluginsDirSignature, watchPluginDirs, pluginWatchRoutes } from '../plugins/pluginWatch'

/** 造一个插件目录：<root>/<pkg>/dist/<file>.js */
async function makePlugin(root: string, pkg: string, file: string, content: string, mtimeMs?: number): Promise<void> {
  const dist = path.join(root, pkg, 'dist')
  await mkdir(dist, { recursive: true })
  const f = path.join(dist, file)
  await writeFile(f, content, 'utf8')
  if (mtimeMs !== undefined) {
    const sec = mtimeMs / 1000
    await utimes(f, sec, sec)
  }
}

describe('pluginsDirSignature', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'plume-plugin-watch-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('没 dist 的插件不参与签名（改源码不算）', async () => {
    await mkdir(path.join(root, 'plugin-no-dist', 'src'), { recursive: true })
    await writeFile(path.join(root, 'plugin-no-dist', 'src', 'index.ts'), 'export const name = "x"', 'utf8')
    expect(await pluginsDirSignature(root)).toBe('')
  })

  it('有 dist 的插件进签名；产物内容一变签名就变', async () => {
    await makePlugin(root, 'plugin-a', 'plugin-a.js', 'v1', 1_000_000)
    const s1 = await pluginsDirSignature(root)
    expect(s1).toContain('plugin-a=')

    await makePlugin(root, 'plugin-a', 'plugin-a.js', 'v2-longer', 2_000_000)
    const s2 = await pluginsDirSignature(root)
    expect(s2).not.toBe(s1)
  })

  it('碰一下文件但内容与 mtime 都没变 → 签名不变（不白通知）', async () => {
    await makePlugin(root, 'plugin-a', 'plugin-a.js', 'v1', 1_000_000)
    const s1 = await pluginsDirSignature(root)
    const s2 = await pluginsDirSignature(root)
    expect(s2).toBe(s1)
  })

  it('_ 与 . 开头的插件目录不参与', async () => {
    await makePlugin(root, '_hidden', '_hidden.js', 'x', 1_000_000)
    await makePlugin(root, '.temp', '.temp.js', 'x', 1_000_000)
    expect(await pluginsDirSignature(root)).toBe('')
  })

  it('目录不存在 → 空签名（不抛）', async () => {
    expect(await pluginsDirSignature(path.join(root, 'nope'))).toBe('')
  })
})

describe('watchPluginDirs', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'plume-plugin-watch-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('第一趟只取基准（不报变更），产物变了才报', async () => {
    await makePlugin(root, 'plugin-a', 'plugin-a.js', 'v1', 1_000_000)
    const w = watchPluginDirs(root, () => {}, 50)
    try {
      const first = await w.check() // 取基准
      expect(first).toEqual([])

      // 产物变了（换个 mtime）
      await makePlugin(root, 'plugin-a', 'plugin-a.js', 'v2', 3_000_000)
      const second = await w.check()
      expect(second).toHaveLength(1)
      expect(second[0]!.id).toBe('plugin-a')
      expect(second[0]!.name).toBe('plugin-a') // 没有 package.json 时回落目录名

      // 再查一次：没变 → 空
      expect(await w.check()).toEqual([])
    } finally {
      w.stop()
    }
  })

  it('读得到 package.json 的 plume.pluginName（报的是运行时名）', async () => {
    await makePlugin(root, 'plugin-style-library', 'plugin-style-library.js', 'v1', 1_000_000)
    await writeFile(
      path.join(root, 'plugin-style-library', 'package.json'),
      JSON.stringify({ name: '@plume-canvas/plugin-style-library', plume: { pluginName: 'style-library' } }),
      'utf8',
    )
    const w = watchPluginDirs(root, () => {}, 50)
    try {
      await w.check() // 基准
      await makePlugin(root, 'plugin-style-library', 'plugin-style-library.js', 'v2', 3_000_000)
      const changes = await w.check()
      expect(changes[0]!.name).toBe('style-library')
      expect(changes[0]!.id).toBe('plugin-style-library')
    } finally {
      w.stop()
    }
  })

  it('定时器到点会自动回调变更', async () => {
    await makePlugin(root, 'plugin-a', 'plugin-a.js', 'v1', 1_000_000)
    const seen: Array<{ id: string }> = []
    const w = watchPluginDirs(root, (cs) => { for (const c of cs) seen.push(c) }, 40)
    try {
      await new Promise((r) => setTimeout(r, 90)) // 让基准先取到
      await makePlugin(root, 'plugin-a', 'plugin-a.js', 'v2', 5_000_000)
      await new Promise((r) => setTimeout(r, 160)) // 等一两个 tick
      expect(seen.map((s) => s.id)).toContain('plugin-a')
    } finally {
      w.stop()
    }
  })
})

describe('pluginWatchRoutes SSE', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'plume-plugin-sse-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('保活帧是真实换行（: ping\\n\\n），不是字面反斜杠', async () => {
    const app = pluginWatchRoutes(root, 10_000, { pingIntervalMs: 15 })
    const res = await app.fetch(new Request('http://x/api/plugin-events'))
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    const deadline = Date.now() + 1000
    while (!text.includes(': ping\n\n') && Date.now() < deadline) {
      const read = reader.read()
      const timeout = new Promise<{ value?: undefined; done: true }>((r) => setTimeout(() => r({ done: true }), 300))
      const { value, done } = await Promise.race([read, timeout])
      if (done || !value) break
      text += decoder.decode(value, { stream: true })
    }
    await reader.cancel().catch(() => {})
    expect(text).toContain(': ping\n\n')
    expect(text).not.toContain('\\n')
  })

  it('慢客户端队列有上限：一次变更潮只保留最新事件', async () => {
    for (let i = 0; i < 5; i++) {
      await makePlugin(root, `plugin-${i}`, `plugin-${i}.js`, 'v1', 1_000_000)
    }
    const app = pluginWatchRoutes(root, 30, { maxQueue: 2, pingIntervalMs: 60_000 })
    const res = await app.fetch(new Request('http://x/api/plugin-events'))
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    const events: Array<{ id?: string }> = []
    const reading = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buf += decoder.decode(value, { stream: true })
          for (;;) {
            const cut = buf.indexOf('\n\n')
            if (cut < 0) break
            const frame = buf.slice(0, cut)
            buf = buf.slice(cut + 2)
            for (const line of frame.split('\n')) {
              if (!line.startsWith('data:')) continue
              const payload = line.slice('data:'.length).trim()
              if (payload) events.push(JSON.parse(payload) as { id?: string })
            }
          }
        }
      } catch {
        /* 取消订阅 */
      }
    })()
    // 等 watcher 取完基准
    await new Promise((r) => setTimeout(r, 150))
    for (let i = 0; i < 5; i++) {
      await makePlugin(root, `plugin-${i}`, `plugin-${i}.js`, 'v2-longer-' + i, 5_000_000 + i * 1000)
    }
    await new Promise((r) => setTimeout(r, 300))
    await reader.cancel().catch(() => {})
    await reading
    // 队列上限是「待发队列」的不变量，不是「整个会话最多收到几条」：
    // 客户端一边读、轮询一边再报，收到的总数可以超过 maxQueue。
    // 这里只断言慢客户端没有把最新变更弄丢；上限本身的严格断言见 BoundedSseQueue 单测。
    expect(events.length).toBeGreaterThan(0)
    expect(events.some((e) => e.id === 'plugin-4')).toBe(true)
  })

  it('BoundedSseQueue：超过上限只保留最新的 N 条', async () => {
    const { BoundedSseQueue } = await import('../serverFramework/sseQueue.js')
    const q = new BoundedSseQueue<number>(3)
    for (let i = 1; i <= 10; i++) q.push(i)
    expect(q.length).toBe(3)
    expect([q.shift(), q.shift(), q.shift()]).toEqual([8, 9, 10])
    expect(q.shift()).toBeUndefined()
  })
})

