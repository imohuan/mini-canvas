/**
 * 资源读取的缓存头（用户 2026-12-03：同一张缩略图被反复下载）。
 *
 * 两件事必须同时成立：
 *   1. 内容寻址（hash 名）：地址与字节绑定，可以长缓存；再取时带 If-None-Match 回 304。
 *   2. 覆盖槽位（slot- 名）：**地址不变、内容会变**。所以不能 no-store（那会让拖动/缩放
 *      时每一帧都重下发整张缩略图），也不能 immutable（那会让画一笔之后一直看旧图）。
 *      折中是「private, max-age=0, must-revalidate」：每次都用 ETag 跟服务端确认，
 *      没变回 304、变了拿新的。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCloudServer, type CloudServer } from '../server.js'
import { rmTempDir } from './helpers/rmTempDir'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const TOKEN = 'f'.repeat(64)

let dir: string
let srv: CloudServer

afterEach(async () => {
  await srv?.shutdown()
  if (dir) await rmTempDir(dir)
})

async function boot(): Promise<{ base: string }> {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'res-cache-'))
  srv = await createCloudServer({
    dir,
    port: 0,
    hostname: '127.0.0.1',
    watchProviders: false,
    adminAuth: true,
    adminToken: TOKEN,
    requestTrust: true,
  })
  const { port } = await srv.start()
  return { base: 'http://127.0.0.1:' + port }
}

async function uploadSlot(base: string, slot: string, bytes: Uint8Array): Promise<string> {
  const res = await fetch(base + '/api/canvases/default/resources?slot=' + slot + '&name=a.png', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-admin-token': TOKEN },
    body: bytes,
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { ok: boolean; url?: string }
  expect(body.ok).toBe(true)
  return body.url!
}

/* 起真服务首次要扫插件目录，本机冷启动会超过默认 5 秒 —— 与 securityWiring 同一处理 */
describe('槽位资源：短缓存 + ETag 协商', { timeout: 30_000 }, () => {
  it('★ 槽位资源不吃 no-store（否则拖动时每帧重下发），但每次都 must-revalidate', async () => {
    const { base } = await boot()
    const url = await uploadSlot(base, 'vthumb-1', PNG)
    const res = await fetch(base + url)
    expect(res.status).toBe(200)
    const cc = res.headers.get('cache-control') ?? ''
    expect(cc).not.toContain('no-store')
    expect(cc).toContain('max-age=0')
    expect(cc).toContain('must-revalidate')
    expect(res.headers.get('etag')).toBeTruthy()
  })

  it('★ 内容没变：带 If-None-Match 再取回 304，不再搬整份字节', async () => {
    const { base } = await boot()
    const url = await uploadSlot(base, 'vthumb-1', PNG)
    const first = await fetch(base + url)
    const etag = first.headers.get('etag')!
    await first.arrayBuffer()

    const second = await fetch(base + url, { headers: { 'if-none-match': etag } })
    expect(second.status).toBe(304)
    expect(second.headers.get('etag')).toBe(etag)
    expect((await second.arrayBuffer()).byteLength).toBe(0)
  })

  it('★ 槽位内容被覆盖：ETag 变，304 失效，必须拿到新字节（不能看旧图）', async () => {
    const { base } = await boot()
    const url = await uploadSlot(base, 'vthumb-1', PNG)
    const oldEtag = (await fetch(base + url)).headers.get('etag')!

    // 换一份更大的内容（长度一定变，不依赖文件系统时间精度）
    const bigger = new Uint8Array(1024)
    bigger.set(PNG)
    await uploadSlot(base, 'vthumb-1', bigger)

    const res = await fetch(base + url, { headers: { 'if-none-match': oldEtag } })
    expect(res.status).toBe(200)
    expect(res.headers.get('etag')).not.toBe(oldEtag)
    expect((await res.arrayBuffer()).byteLength).toBe(1024)
  })

  it('内容寻址资源仍是长缓存 immutable（hash 变了地址就变）', async () => {
    const { base } = await boot()
    const up = await fetch(base + '/api/canvases/default/resources?name=a.png', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-admin-token': TOKEN },
      body: PNG,
    })
    const body = (await up.json()) as { url: string }
    const res = await fetch(base + body.url)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('immutable')
    const etag = res.headers.get('etag')!
    await res.arrayBuffer()
    expect((await fetch(base + body.url, { headers: { 'if-none-match': etag } })).status).toBe(304)
  })
})
