import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInstallRecordStore, type InstallRecord } from '../npm/recordStore.js'

let dir: string
let file: string

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-record-store-'))
  file = path.join(dir, '.npm-installed.json')
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

function rec(pkg: string, version: string): InstallRecord {
  return { pkg, version, installedAt: new Date().toISOString() }
}

describe('install record store', () => {
  it('并发读改写不会互相覆盖（模拟一键并发更新）', async () => {
    const store = createInstallRecordStore(file)
    const pkgs = ['a', 'b', 'c', 'd', 'e']
    await Promise.all(
      pkgs.map((pkg) =>
        store.mutate(async (records) => {
          // 放大读改写之间的时间窗口：没有队列时这里会稳定丢记录
          await new Promise((r) => setTimeout(r, 15))
          records[pkg] = rec(pkg, '1.0.0')
        }),
      ),
    )
    const all = await store.read()
    expect(Object.keys(all).sort()).toEqual(pkgs)
  })

  it('mutator 抛错不写文件，也不卡死后面的队列', async () => {
    const store = createInstallRecordStore(file)
    await store.mutate((records) => {
      records.a = rec('a', '1.0.0')
    })
    await expect(
      store.mutate((records) => {
        records.a = rec('a', '9.9.9')
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    await store.mutate((records) => {
      records.b = rec('b', '2.0.0')
    })
    const all = await store.read()
    expect(all.a?.version).toBe('1.0.0')
    expect(all.b?.version).toBe('2.0.0')
  })
})
