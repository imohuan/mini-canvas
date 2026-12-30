/**
 * audioOps 测试 —— 载入音频这条路的两个关键约定：
 * 1) 波形**只算一次**：算完就写进节点（data.audioWaveform），再渲染只读缓存（ensureAudioWaveform 不重复分析）；
 * 1) 波形**只算一次**：算完就写进节点（data.audioWaveform），再渲染只读缓存（ensureAudioMeta 不重复分析）；
 * 2) 解码失败也要写一条**确定性回落波形**（同地址同形状）—— 不能留空白波形让用户以为坏了。
 *
 * 用注入的假 transform 跑，所以这里验的是"算得对不对、写回得对不对"，不需要 Web Audio。
 */
import { describe, it, expect, vi } from 'vitest'
import { WAVEFORM_BUCKETS, fallbackWaveform, isValidWaveform } from '../waveform'
import {
  createAudioOps,
  loadAudio,
  uploadAudio,
 reanalyzeAudio,
  ensureAudioMeta,
  downloadAudioNode,
  type AudioOpsContext,
  type AudioTransform,
} from '../audioOps'

/**
 * 一个只认"按名取服务"的假宿主：data 存在一张表里，写回记录调用次数（验"只写一次 / 不重复分析"）。
 * @param opts.persistAudio 注入后 = "有资源库"的宿主（上传写资源库地址）；不注入 = 极简宿主（回落 objectURL）
 */
function fakeOps(
  initial: Record<string, Record<string, unknown>> = {},
  opts: { persistAudio?: (blob: Blob, name?: string) => Promise<{ resourceId: string; url: string } | undefined> } = {},
) {
  const table: Record<string, Record<string, unknown>> = JSON.parse(JSON.stringify(initial))
  const writes: Array<{ id: string; data: Record<string, unknown> }> = []
  const runtimeWrites: Array<{ id: string; data: Record<string, unknown> }> = []
  /**
   * 与内核 nodeStore.applyPatch 同一套语义：显式 undefined 的键是**删字段**（不是写个 undefined）。
   * 不照这个来的话，"清掉旧时长"这条在测试里就永远看不出来（真机上却是对的）。
   */
  const merge = (id: string, data: Record<string, unknown>): void => {
    const next: Record<string, unknown> = { ...(table[id] ?? {}) }
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined) delete next[key]
      else next[key] = value
    }
    table[id] = next
  }
  const ops: AudioOpsContext = {
    read: (id) => table[id],
    write: (id, data) => {
      merge(id, data)
      writes.push({ id, data })
    },
    writeRuntime: (id, data) => {
      merge(id, data)
      runtimeWrites.push({ id, data })
    },
    ...(opts.persistAudio ? { persistAudio: opts.persistAudio } : {}),
  }
  return { ops, table, writes, runtimeWrites }
}

/** 计数用的假 transform：默认分析成功（给一条稳定的斜坡波形 + 12.5 秒时长） */
function fakeTransform(overrides: Partial<AudioTransform> = {}) {
  let analyzeCalls = 0
  const transform: AudioTransform = {
    analyze: async () => {
      analyzeCalls += 1
      return {
        peaks: Array.from({ length: WAVEFORM_BUCKETS }, (_, i) => (i % 10) + 1),
        duration: 12.5,
      }
    },
    pickFile: async () => null,
    download: () => true,
    objectUrl: () => 'blob:fake',
    ...overrides,
  }
  return { transform, calls: () => analyzeCalls }
}

describe('audioOps · 载入音频', () => {
  it('一次写回音频信息、一次写回波形；波形是 100 个合法整数', async () => {
    const { ops, table, writes, runtimeWrites } = fakeOps({ n1: {} })
    const { transform } = fakeTransform()
    const ok = await loadAudio(ops, 'n1', 'https://x/a.mp3', { name: 'a.mp3' }, transform)
    expect(ok).toBe(true)
    expect(table.n1.url).toBe('https://x/a.mp3')
    expect(table.n1.audioName).toBe('a.mp3')
    expect(table.n1.audioDuration).toBe(12.5)
    expect(isValidWaveform(table.n1.audioWaveform)).toBe(true)
    /*
     * 音频信息（进历史）与波形（派生，不进历史）各写一次；
     * 结束时会再写一次 runState=done 清掉「加载中」遮罩（用户 2026-12-03），所以运行态是两次。
     */
    expect(writes).toHaveLength(1)
    expect(runtimeWrites).toHaveLength(2)
    expect((table.n1.runState as { status?: string }).status).toBe('done')
  })

  it('解码失败时落确定性回落波形（同地址同形状），而不是留空白', async () => {
    const { ops, table } = fakeOps({ n1: {} })
    const { transform } = fakeTransform({ analyze: async () => null })
    await loadAudio(ops, 'n1', 'https://x/broken.mp3', undefined, transform)
    expect(table.n1.audioWaveform).toEqual(fallbackWaveform('https://x/broken.mp3'))
  })

  it('读不到时长时不写 audioDuration（不留脏字段）', async () => {
    const { ops, table } = fakeOps({ n1: {} })
    const { transform } = fakeTransform({ analyze: async () => ({ peaks: fallbackWaveform('z'), duration: 0 }) })
    await loadAudio(ops, 'n1', 'https://x/c.wav', undefined, transform)
    expect('audioDuration' in table.n1).toBe(false)
    expect(isValidWaveform(table.n1.audioWaveform)).toBe(true)
  })

  it('地址为空 / 节点不存在都返回 false，且什么都没写', async () => {
    const { ops, writes, runtimeWrites } = fakeOps({ n1: {} })
    const { transform } = fakeTransform()
    expect(await loadAudio(ops, 'n1', '', undefined, transform)).toBe(false)
    expect(await loadAudio(ops, 'missing', 'https://x/a.mp3', undefined, transform)).toBe(false)
    expect(writes).toHaveLength(0)
    expect(runtimeWrites).toHaveLength(0)
  })

  it('换地址会重算波形（旧形状不能留在新音频上）', async () => {
    const before = fallbackWaveform('old')
    const { ops, table } = fakeOps({ n1: { url: 'https://x/old.mp3', audioWaveform: before } })
    const { transform, calls } = fakeTransform()
    await loadAudio(ops, 'n1', 'https://x/new.mp3', undefined, transform)
    expect(calls()).toBe(1)
    expect(table.n1.audioWaveform).not.toEqual(before)
    expect(isValidWaveform(table.n1.audioWaveform)).toBe(true)
  })
})

describe('audioOps · 波形与时长只补一次', () => {
  it('波形和时长都齐了 → 不分析、不写（零开销）', async () => {
    const wf = fallbackWaveform('https://x/a.mp3')
    const { ops, writes, runtimeWrites } = fakeOps({
      n1: { url: 'https://x/a.mp3', audioWaveform: wf, audioDuration: 12.5 },
    })
    const { transform, calls } = fakeTransform()
    expect(await ensureAudioMeta(ops, 'n1', transform)).toBe(false)
    expect(calls()).toBe(0)
    expect(writes).toHaveLength(0)
    expect(runtimeWrites).toHaveLength(0)
  })

  it('第一次加载：波形与时长一起存进节点（用户要的"加载波形时把时长也存下来"）', async () => {
    const { ops, table, runtimeWrites } = fakeOps({ n1: { url: 'https://x/a.mp3' } })
    const { transform, calls } = fakeTransform()
    expect(await ensureAudioMeta(ops, 'n1', transform)).toBe(true)
    expect(calls()).toBe(1)
    expect(runtimeWrites).toHaveLength(1)
    expect(isValidWaveform(table.n1.audioWaveform)).toBe(true)
    expect(table.n1.audioDuration).toBe(12.5)
  })

  it('只有波形、缺时长 → 会再分析一次并把时长补进节点（时长缺失正是实测那个 bug）', async () => {
    const wf = fallbackWaveform('https://x/a.mp3')
    const { ops, table } = fakeOps({ n1: { url: 'https://x/a.mp3', audioWaveform: wf } })
    const { transform, calls } = fakeTransform()
    expect(await ensureAudioMeta(ops, 'n1', transform)).toBe(true)
    expect(calls()).toBe(1)
    expect(table.n1.audioDuration).toBe(12.5)
    expect(isValidWaveform(table.n1.audioWaveform)).toBe(true)
  })

  it('分析失败但已有真波形 → 保留原波形，不用回落波形盖掉它', async () => {
    const wf = fallbackWaveform('keep-me')
    const { ops, table } = fakeOps({ n1: { url: 'https://x/a.mp3', audioWaveform: wf } })
    const { transform } = fakeTransform({ analyze: async () => null })
    await ensureAudioMeta(ops, 'n1', transform)
    expect(table.n1.audioWaveform).toEqual(wf)
  })

  it('分析失败且本来没有波形 → 落确定性回落波形', async () => {
    const { ops, table } = fakeOps({ n1: { url: 'https://x/broken.mp3' } })
    const { transform } = fakeTransform({ analyze: async () => null })
    await ensureAudioMeta(ops, 'n1', transform)
    expect(table.n1.audioWaveform).toEqual(fallbackWaveform('https://x/broken.mp3'))
  })

  it('波形是脏数据（长度/值域不对）时当作没有波形，重算一次', async () => {
    const { ops, table } = fakeOps({ n1: { url: 'https://x/a.mp3', audioWaveform: [1, 2, 3] } })
    const { transform, calls } = fakeTransform()
    expect(await ensureAudioMeta(ops, 'n1', transform)).toBe(true)
    expect(calls()).toBe(1)
    expect(table.n1.audioWaveform).toHaveLength(WAVEFORM_BUCKETS)
  })

  it('没有音频地址时什么都不做', async () => {
    const { ops, runtimeWrites } = fakeOps({ n1: {} })
    const { transform, calls } = fakeTransform()
    expect(await ensureAudioMeta(ops, 'n1', transform)).toBe(false)
    expect(calls()).toBe(0)
    expect(runtimeWrites).toHaveLength(0)
  })
})

describe('audioOps · 上传与重分析', () => {
  it('上传分两段：先“上传中”，再“加载中”，最后清掉加载态', async () => {
    const frames: Array<Record<string, unknown>> = []
    const { ops, table } = fakeOps(
      { n1: {} },
      { persistAudio: async () => ({ resourceId: 'res-1', url: 'blob:resolved-res-1' }) },
    )
    /** 只在**写运行态**时记录（收尾的 done 走普通 write，不该算进"上传两段"） */
    const base = ops.writeRuntime
    ops.writeRuntime = (id: string, data: Record<string, unknown>) => {
      if (data.runState) frames.push(data.runState as Record<string, unknown>)
      base(id, data)
    }
    await uploadAudio(ops, 'n1', { name: 'voice.mp3', size: 1024 } as unknown as Blob, fakeTransform().transform)
    /*
     * 实际有三帧：上传中 → 加载中 → done（done 也经 writeRuntime 落盘，loadAudio 里那条）。
     * 前两帧是"正在做"，第三帧是收尾 —— 这里断言前两帧 + 收尾状态，不把 done 的 label 当阶段。
     */
    expect(frames.slice(0, 2).map((f) => f.label)).toEqual(['上传中', '加载中'])
    expect((frames[0] as { soft?: boolean }).soft).toBe(true)
    expect((table.n1.runState as { status?: string }).status).toBe('done')
  })

  /*
   * 用户 2026-12-04：「本地上传时，本地就是一份资源，先把它显示出来」。
   * 上传一开始就要把节点指向本地 objectURL —— 用户当场能听、能看波形，
   * 后台再慢慢把字节传进资源库。
   */
  it('★ 一开始就用本地地址（不用等资源库传完）', async () => {
    const { ops, table, runtimeWrites } = fakeOps(
      { n1: { url: '' } },
      { persistAudio: async () => ({ resourceId: 'res-1', url: '/api/canvases/c1/resources/abc.mp3' }) },
    )
    const { transform } = fakeTransform({ objectUrl: () => 'blob:local-mp3' })
    const pending = uploadAudio(ops, 'n1', { name: 'voice.mp3', size: 1024 } as unknown as Blob, transform)
    // 资源库还没回来：节点上已经是本地地址
    expect(table.n1.url).toBe('blob:local-mp3')
    expect(runtimeWrites[0]!.data.url).toBe('blob:local-mp3')
    await pending
    expect(table.n1.url).toBe('/api/canvases/c1/resources/abc.mp3')
  })
  it('有资源库时节点里写 resolve 出来的地址（不是 blob: 临时地址）+ 文件名写进 audioName', async () => {
    const { ops, table } = fakeOps(
      { n1: {} },
      { persistAudio: async () => ({ resourceId: 'res-1', url: 'blob:resolved-res-1' }) },
    )
    const { transform } = fakeTransform()
    const file = { name: 'voice.mp3', size: 1024 } as unknown as Blob
    const ok = await uploadAudio(ops, 'n1', file, transform)
    expect(ok).toBe(true)
    // 资源库地址；**不是** transform.objectUrl 的 blob: 兜底
    expect(table.n1.url).toBe('blob:resolved-res-1')
    expect(table.n1.url).not.toBe('blob:fake')
    expect(table.n1.audioName).toBe('voice.mp3')
    expect(table.n1.resourceId).toBe('res-1')
    expect(isValidWaveform(table.n1.audioWaveform)).toBe(true)
  })

  it('没有资源库服务（极简宿主）→ 回落 objectURL，不崩、不写 resourceId', async () => {
    const { ops, table } = fakeOps({ n1: {} })
    const { transform } = fakeTransform()
    const file = { name: 'voice.mp3', size: 1024 } as unknown as Blob
    const ok = await uploadAudio(ops, 'n1', file, transform)
    expect(ok).toBe(true)
    expect(table.n1.url).toBe('blob:fake')
    expect(table.n1.resourceId).toBeUndefined()
  })

  it('没有给文件、也选不出文件时返回 false', async () => {
    const { ops } = fakeOps({ n1: {} })
    const { transform } = fakeTransform({ pickFile: async () => null })
    expect(await uploadAudio(ops, 'n1', undefined, transform)).toBe(false)
  })

  it('重分析强制重算一次波形（用户点了"重新分析"就该真重算）', async () => {
    const before = fallbackWaveform('https://x/a.mp3')
    const { ops, table } = fakeOps({ n1: { url: 'https://x/a.mp3', audioWaveform: before } })
    const { transform, calls } = fakeTransform()
    expect(await reanalyzeAudio(ops, 'n1', transform)).toBe(true)
    expect(calls()).toBe(1)
    expect(table.n1.audioWaveform).not.toEqual(before)
  })

  it('重分析没有地址的节点返回 false', async () => {
   const { ops } = fakeOps({ n1: {} })
   const { transform } = fakeTransform()
   expect(await reanalyzeAudio(ops, 'n1', transform)).toBe(false)
 })

  it('地址变了要能重算出**新地址**的波形（覆盖旧波形）—— 对应"换音频/生成新音频后波形不更新"', async () => {
    // 节点上还留着上一段音频的波形与时长（旧数据）
    const oldWave = fallbackWaveform('old')
    const { ops, table } = fakeOps({ n1: { url: 'https://x/old.mp3', audioWaveform: oldWave, audioDuration: 5 } })
    const seen: string[] = []
    const { transform } = fakeTransform({
      analyze: async (url: string) => { seen.push(url); return { peaks: fallbackWaveform('new'), duration: 8 } },
    })
    // 把地址换成新生成的音频
    table.n1.url = 'https://x/new.mp3'
    await reanalyzeAudio(ops, 'n1', transform)
    expect(seen).toEqual(['https://x/new.mp3']) // 分析的是**新**地址
    expect(table.n1.audioWaveform).not.toEqual(oldWave)
    expect(table.n1.audioDuration).toBe(8) // 时长也跟着更新
  })

  it('重分析拿不到时长时不写 duration（不把好数据抹成 0）', async () => {
    const { ops, table } = fakeOps({ n1: { url: 'https://x/a.mp3', audioDuration: 9 } })
    const { transform } = fakeTransform({ analyze: async () => ({ peaks: fallbackWaveform('z'), duration: 0 }) })
    await reanalyzeAudio(ops, 'n1', transform)
    expect(table.n1.audioDuration).toBe(9)
  })

  it('下载用节点上的文件名；没有音频返回 false', async () => {
    const { ops } = fakeOps({ n1: { url: 'https://x/a.mp3', audioName: 'a.mp3' }, n2: {} })
    const seen: string[] = []
    const { transform } = fakeTransform({ download: (url, name) => { seen.push(`${url}|${name}`); return true } })
    expect(await downloadAudioNode(ops, 'n1', transform)).toBe(true)
    expect(seen[0]).toBe('https://x/a.mp3|a.mp3')
    expect(await downloadAudioNode(ops, 'n2', transform)).toBe(false)
  })
})

describe('audioOps · resourceId 节点与本地 objectURL', () => {
  it('只有 resourceId 的节点：ensureAudioMeta 通过 resolveSrc 解析后分析并写回时长/波形', async () => {
    const { ops, table } = fakeOps({ n1: { resourceId: 'res-9' } })
    ops.resolveSrc = async (data) => (data.resourceId === 'res-9' ? 'blob:resolved-9' : '')
    const seen: string[] = []
    const { transform } = fakeTransform({
      analyze: async (url) => {
        seen.push(url)
        return { peaks: fallbackWaveform(url), duration: 7.5 }
      },
    })
    expect(await ensureAudioMeta(ops, 'n1', transform)).toBe(true)
    expect(seen).toEqual(['blob:resolved-9'])
    expect(table.n1.audioDuration).toBe(7.5)
    expect(table.n1.audioWaveform).toEqual(fallbackWaveform('blob:resolved-9'))
  })

  it('只有 resourceId 的节点：reanalyzeAudio 与 downloadAudioNode 都走 resolveSrc', async () => {
    const { ops, table } = fakeOps({ n1: { resourceId: 'res-9', audioName: 'a.mp3' } })
    ops.resolveSrc = async () => 'blob:resolved-9'
    const seenAnalyze: string[] = []
    const seenDownload: string[] = []
    const { transform } = fakeTransform({
      analyze: async (url) => { seenAnalyze.push(url); return { peaks: fallbackWaveform(url), duration: 3 } },
      download: (url, name) => { seenDownload.push(`${url}|${name}`); return true },
    })
    expect(await reanalyzeAudio(ops, 'n1', transform)).toBe(true)
    expect(seenAnalyze).toEqual(['blob:resolved-9'])
    expect(table.n1.audioDuration).toBe(3)
    expect(await downloadAudioNode(ops, 'n1', transform)).toBe(true)
    expect(seenDownload).toEqual(['blob:resolved-9|a.mp3'])
  })

  it('上传成功换回资源库地址后释放本地 objectURL', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      const { ops, table } = fakeOps(
        { n1: {} },
        { persistAudio: async () => ({ resourceId: 'res-1', url: 'blob:resolved-res-1' }) },
      )
      const { transform } = fakeTransform({ objectUrl: () => 'blob:local-mp3' })
      await uploadAudio(ops, 'n1', { name: 'voice.mp3', size: 1024 } as unknown as Blob, transform)
      expect(table.n1.url).toBe('blob:resolved-res-1')
      expect(revoke).toHaveBeenCalledWith('blob:local-mp3')
    } finally {
      revoke.mockRestore()
    }
  })

  it('无资源库回落时复用同一个 localUrl（不重复创建 objectURL）', async () => {
    let created = 0
    const { ops, table } = fakeOps({ n1: {} })
    const { transform } = fakeTransform({ objectUrl: () => { created += 1; return 'blob:local-only' } })
    await uploadAudio(ops, 'n1', { name: 'voice.mp3', size: 1024 } as unknown as Blob, transform)
    expect(created).toBe(1)
    expect(table.n1.url).toBe('blob:local-only')
  })

  it('上传报错时释放本地 objectURL 并写失败态', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      const { ops, table } = fakeOps({ n1: {} })
      ops.persistAudio = async () => { throw new Error('boom') }
      const { transform } = fakeTransform({ objectUrl: () => 'blob:local-mp3' })
      const ok = await uploadAudio(ops, 'n1', { name: 'voice.mp3', size: 1024 } as unknown as Blob, transform)
      expect(ok).toBe(false)
      expect(revoke).toHaveBeenCalledWith('blob:local-mp3')
      expect((table.n1.runState as { status?: string }).status).toBe('error')
    } finally {
      revoke.mockRestore()
    }
  })
})

describe('audioOps · 从内核服务拼句柄', () => {
  it('createAudioOps 在缺 doc 的桩上安全降级（读 undefined、写 no-op）', () => {
    const ops = createAudioOps({ get: () => undefined, tryGet: () => undefined } as never)
    expect(ops.read('x')).toBeUndefined()
    expect(() => ops.write('x', { url: 'y' })).not.toThrow()
    expect(() => ops.writeRuntime('x', { audioWaveform: [] })).not.toThrow()
  })

  it('createAudioOps 接资源库：persistAudio 返回 resolve 出来的地址；上传也就写这条地址', async () => {
    const blobs = new Map<string, Blob>([[ 'res-7', new Blob(['a']) ]])
    const services: Record<string, unknown> = {
      doc: { getNode: () => ({ id: 'n1', data: {} }), updateNode: () => {}, updateNodeRuntime: () => {} },
      resources: {
        put: async () => 'res-7',
        resolve: async (ref: string) => (blobs.has(ref) ? 'blob:resolved-' + ref : undefined),
      },
    }
    const ops = createAudioOps({
      get: (name: string) => services[name],
      tryGet: (name: string) => services[name],
    } as never)
    const persisted = await ops.persistAudio?.(new Blob(['x']), 'v.mp3')
    expect(persisted).toEqual({ resourceId: 'res-7', url: 'blob:resolved-res-7' })
  })

  it('createAudioOps 没资源库：persistAudio 返回 undefined（上传该回落 objectURL）', async () => {
    const services: Record<string, unknown> = {
      doc: { getNode: () => ({ id: 'n1', data: {} }), updateNode: () => {}, updateNodeRuntime: () => {} },
    }
    const ops = createAudioOps({
      get: (name: string) => services[name],
      tryGet: (name: string) => services[name],
    } as never)
    expect(await ops.persistAudio?.(new Blob(['x']))).toBeUndefined()
  })
})
