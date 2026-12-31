import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createNpmMirrorStore,
  DEFAULT_ACTIVE_MIRROR_ID,
  DEFAULT_NPM_MIRRORS,
  NpmMirrorError,
} from '../npm/mirrorStore.js'

let dir: string
let file: string

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-mirror-'))
  file = path.join(dir, 'npm-mirrors.json')
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('NPM 镜像配置存储', () => {
  it('文件不存在时返回默认镜像清单，默认选中 npm 官方', async () => {
    const store = createNpmMirrorStore(file)
    const cfg = await store.read()
    expect(cfg.mirrors.map((m) => m.id)).toEqual(DEFAULT_NPM_MIRRORS.map((m) => m.id))
    expect(cfg.activeId).toBe(DEFAULT_ACTIVE_MIRROR_ID)
    expect(await store.activeUrl()).toBe('https://registry.npmjs.org')
  })

  it('增删改查并持久化到文件；新实例能读到同样配置', async () => {
    const store = createNpmMirrorStore(file)
    const added = await store.add({ name: '私有镜像', url: 'https://mirror.example.com/npm/' })
    expect(added.url).toBe('https://mirror.example.com/npm')
    expect((await store.read()).mirrors.some((m) => m.id === added.id)).toBe(true)

    const renamed = await store.update(added.id, { name: '公司镜像', url: 'http://mirror.example.com/' })
    expect(renamed).toMatchObject({ name: '公司镜像', url: 'http://mirror.example.com' })

    await store.select(added.id)
    expect(await store.activeUrl()).toBe('http://mirror.example.com')

    const again = createNpmMirrorStore(file)
    const cfg = await again.read()
    expect(cfg.activeId).toBe(added.id)
    expect(cfg.mirrors.find((m) => m.id === added.id)?.name).toBe('公司镜像')

    await store.remove(added.id)
    expect(await store.activeUrl()).not.toBe('http://mirror.example.com')
    expect((await store.read()).mirrors.some((m) => m.id === added.id)).toBe(false)
  })

  it('删除当前镜像后自动切到剩余的第一个镜像', async () => {
    const store = createNpmMirrorStore(file)
    const cfg = await store.read()
    const target = cfg.mirrors[1]
    await store.select(target.id)
    await store.remove(target.id)
    const after = await store.read()
    expect(after.activeId).toBe(after.mirrors[0].id)
    expect(await store.activeUrl()).toBe(after.mirrors[0].url)
  })

  it('校验地址：非法 URL / 非 http(s) / 重复地址被拒绝', async () => {
    const store = createNpmMirrorStore(file)
    await expect(store.add({ name: 'x', url: 'not a url' })).rejects.toBeInstanceOf(NpmMirrorError)
    await expect(store.add({ name: 'x', url: 'ftp://example.com/npm' })).rejects.toBeInstanceOf(NpmMirrorError)
    await expect(store.add({ name: '重复', url: 'https://registry.npmjs.org/' })).rejects.toThrow('已经在列表里')
    const added = await store.add({ name: '自建', url: 'https://mirror.example.com' })
    await expect(store.update(added.id, { url: 'https://registry.npmmirror.com' })).rejects.toThrow('已经在列表里')
  })

  it('至少保留一个镜像；恢复默认会重置清单与选择', async () => {
    const store = createNpmMirrorStore(file)
    const cfg = await store.read()
    for (const m of cfg.mirrors.slice(1)) await store.remove(m.id)
    await expect(store.remove(cfg.mirrors[0].id)).rejects.toThrow('至少保留一个镜像')

    await store.update(cfg.mirrors[0].id, { name: '改过' })
    const reset = await store.reset()
    expect(reset.mirrors.map((m) => m.id)).toEqual(DEFAULT_NPM_MIRRORS.map((m) => m.id))
    expect(reset.activeId).toBe(DEFAULT_ACTIVE_MIRROR_ID)
    expect(reset.mirrors[0].name).toBe(DEFAULT_NPM_MIRRORS[0].name)
  })

  it('损坏的配置文件回落到默认清单', async () => {
    await fs.writeFile(file, '{ broken json', 'utf8')
    const store = createNpmMirrorStore(file)
    const cfg = await store.read()
    expect(cfg.mirrors.length).toBe(DEFAULT_NPM_MIRRORS.length)
    expect(cfg.activeId).toBe(DEFAULT_ACTIVE_MIRROR_ID)
  })

  it('不存在的镜像返回 404 语义错误', async () => {
    const store = createNpmMirrorStore(file)
    await expect(store.select('missing')).rejects.toMatchObject({ status: 404 })
    await expect(store.update('missing', { name: 'x' })).rejects.toMatchObject({ status: 404 })
    await expect(store.remove('missing')).rejects.toMatchObject({ status: 404 })
  })
})
