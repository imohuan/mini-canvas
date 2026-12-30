import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createAdminAuth,
  needsAuthFor,
  PUBLIC_HOST_DIRECT_WRITE_PREFIXES,
} from '../adminAuth'

let dir: string

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'admin-auth-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('createAdminAuth：文件令牌', () => {
  it('首次生成 64 位 hex，并把同一个值写进 admin-token', async () => {
    const auth = await createAdminAuth({ dataDir: dir })
    expect(auth.source).toBe('file')
    expect(auth.token).toMatch(/^[0-9a-f]{64}$/)
    expect(auth.tokenFile).toBe(path.join(dir, 'admin-token'))
    expect(await fs.readFile(auth.tokenFile!, 'utf8')).toBe(auth.token)
  })

  it('再次打开同一目录会复用已有令牌（重启不失效）', async () => {
    const first = await createAdminAuth({ dataDir: dir })
    const second = await createAdminAuth({ dataDir: dir })
    expect(second.token).toBe(first.token)
    expect(second.source).toBe('file')
  })

  it('文件末尾带换行也能读；内容不合法则重新生成并警告', async () => {
    const file = path.join(dir, 'admin-token')
    const good = 'a'.repeat(64)
    await fs.writeFile(file, good + '\n')
    expect((await createAdminAuth({ dataDir: dir })).token).toBe(good)

    await fs.writeFile(file, 'not-a-token')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const rebuilt = await createAdminAuth({ dataDir: dir })
    expect(rebuilt.token).toMatch(/^[0-9a-f]{64}$/)
    expect(rebuilt.token).not.toBe('not-a-token')
    expect(warn).toHaveBeenCalled()
    expect(await fs.readFile(file, 'utf8')).toBe(rebuilt.token)
  })

  it('数据目录不存在时会先创建', async () => {
    const nested = path.join(dir, 'a', 'b')
    const auth = await createAdminAuth({ dataDir: nested })
    expect(await fs.readFile(path.join(nested, 'admin-token'), 'utf8')).toBe(auth.token)
  })
})

describe('createAdminAuth：固定令牌与开关', () => {
  it('传 fixedToken 时不读也不写文件，source=env', async () => {
    const fixed = 'b'.repeat(64)
    await fs.writeFile(path.join(dir, 'admin-token'), 'c'.repeat(64))
    const auth = await createAdminAuth({ dataDir: dir, fixedToken: fixed })
    expect(auth.source).toBe('env')
    expect(auth.token).toBe(fixed)
    expect(auth.tokenFile).toBeNull()
    expect(await fs.readFile(path.join(dir, 'admin-token'), 'utf8')).toBe('c'.repeat(64))
  })

  it('环境变量 PLUME_ADMIN_TOKEN 同样优先，且不生成文件', async () => {
    const envToken = 'd'.repeat(64)
    vi.stubEnv('PLUME_ADMIN_TOKEN', envToken)
    const auth = await createAdminAuth({ dataDir: dir })
    expect(auth.source).toBe('env')
    expect(auth.token).toBe(envToken)
    await expect(fs.access(path.join(dir, 'admin-token'))).rejects.toThrow()
  })

  it('enabled=false：token 为空串、tokenFile 为 null、verify 恒 ok', async () => {
    const auth = await createAdminAuth({ dataDir: dir, enabled: false, fixedToken: 'e'.repeat(64) })
    expect(auth.source).toBe('disabled')
    expect(auth.token).toBe('')
    expect(auth.tokenFile).toBeNull()
    expect(auth.verify(undefined)).toBe('ok')
    expect(auth.verify('whatever')).toBe('ok')
    await expect(fs.access(path.join(dir, 'admin-token'))).rejects.toThrow()
  })
})

describe('verify', () => {
  it('缺失 / 正确 / 错误 / 长度不同分别返回 missing / ok / bad / bad（不抛）', async () => {
    const auth = await createAdminAuth({ dataDir: dir })
    expect(auth.verify(undefined)).toBe('missing')
    expect(auth.verify('')).toBe('missing')
    expect(auth.verify(auth.token)).toBe('ok')
    expect(auth.verify(auth.token)).toBe('ok')
    expect(auth.verify(auth.token.toUpperCase())).toBe('bad')
    expect(auth.verify('0'.repeat(64))).toBe('bad')
    expect(() => auth.verify('x')).not.toThrow()
    expect(auth.verify('x')).toBe('bad')
  })
})

describe('needsAuthFor：显式声明 + 宿主直挂兜底', () => {
  it('显式 public：读和写都放行', () => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(needsAuthFor(method, '/api/anything', 'public'), method).toBe(false)
    }
  })

  it('显式 admin：要求登录', () => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(needsAuthFor(method, '/api/anything', 'admin'), method).toBe(true)
    }
  })

  it('未声明（宿主直挂）：读方法放行，写方法默认要登录', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      expect(needsAuthFor(method, '/api/publish', undefined), method).toBe(false)
    }
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(needsAuthFor(method, '/api/publish', undefined), method).toBe(true)
      expect(needsAuthFor(method, '/api/updates/read', undefined), method).toBe(true)
      expect(needsAuthFor(method, '/api/assets', undefined), method).toBe(true)
      expect(needsAuthFor(method, '/api/kv/config', undefined), method).toBe(true)
      expect(needsAuthFor(method, '/api/history/h1', undefined), method).toBe(true)
      expect(needsAuthFor(method, '/api/canvases/x', undefined), method).toBe(true)
    }
  })

  it('★ 宿主直挂的公开写例外只有本地 test-model 端点', () => {
    expect([...PUBLIC_HOST_DIRECT_WRITE_PREFIXES]).toEqual(['/api/test-model/'])
    expect(needsAuthFor('POST', '/api/test-model/v1/chat/completions', undefined)).toBe(false)
    // 前缀边界：兄弟路径不会被连带放行
    expect(needsAuthFor('POST', '/api/test-model-other/x', undefined)).toBe(true)
  })
})
