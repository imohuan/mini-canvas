import { describe, it, expect } from 'vitest'
import { createNpmClient } from '../npm/npmClient.js'

describe('npmClient 动态镜像解析', () => {
  it('resolveRegistry 每次请求重新读取（切换镜像无需重建客户端）', async () => {
    let base = 'https://mirror-a.example.com/'
    const urls: string[] = []
    const client = createNpmClient({
      resolveRegistry: () => base,
      fetchImpl: (async (input: string | URL | Request) => {
        urls.push(String(input))
        return new Response(JSON.stringify({ name: 'pkg', 'dist-tags': { latest: '1.0.0' }, versions: {}, time: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }) as typeof fetch,
    })
    await client.packument('@plume-canvas/x')
    base = 'https://mirror-b.example.com/'
    await client.packument('@plume-canvas/x')
    expect(urls[0]).toMatch(/^https:\/\/mirror-a\.example\.com\//)
    expect(urls[1]).toMatch(/^https:\/\/mirror-b\.example\.com\//)
  })

  it('镜像的搜索端点不可用时（华为云返回 {}）回退到官方搜索', async () => {
    const urls: string[] = []
    const client = createNpmClient({
      resolveRegistry: () => 'https://repo.huaweicloud.com/repository/npm',
      fetchImpl: (async (input: string | URL | Request) => {
        const url = String(input)
        urls.push(url)
        if (url.startsWith('https://repo.huaweicloud.com/')) return new Response('{}', { status: 200 })
        return new Response(JSON.stringify({
          objects: [{ package: { name: '@plume-canvas/plugin-demo', description: 'demo', version: '1.0.0', date: '2026-01-01' } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }) as typeof fetch,
    })
    const hits = await client.search('demo')
    expect(hits.map((h) => h.name)).toEqual(['@plume-canvas/plugin-demo'])
    expect(urls[0]).toContain('repo.huaweicloud.com')
    expect(urls[1]).toContain('registry.npmjs.org')
  })

  it('静态 registry 优先于 resolveRegistry（测试 / PLUME_REGISTRY 场景）', async () => {
    const urls: string[] = []
    const client = createNpmClient({
      registry: 'http://127.0.0.1:9/',
      resolveRegistry: () => 'https://mirror.example.com',
      fetchImpl: (async (input: string | URL | Request) => {
        urls.push(String(input))
        return new Response(JSON.stringify({ name: 'pkg', 'dist-tags': {}, versions: {}, time: {} }), { status: 200 })
      }) as typeof fetch,
    })
    await client.packument('pkg')
    expect(urls[0]).toBe('http://127.0.0.1:9/pkg')
  })
})
