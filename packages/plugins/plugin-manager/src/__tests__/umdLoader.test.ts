import { describe, it, expect } from 'vitest'
import { bustCache, createUmdLoader, normalizeGlobalName, pickPluginModule, PLUGIN_GLOBAL_PREFIX } from '../umdLoader'

describe('pickPluginModule —— 从 UMD 命名空间里挑出插件本体', () => {
  it('全局值自己就是插件', () => {
    const p = { name: 'x', apply() {} }
    expect(pickPluginModule(p)).toBe(p)
  })

  it('插件是命名空间里的某个属性（命名不固定）', () => {
    const inner = { name: 'image-compare', apply() {} }
    expect(pickPluginModule({ name: 'ns', nodeImageComparePlugin: inner })).toBe(inner)
  })

  it('找不到合格模块 → undefined（调用方给清晰错误，不静默）', () => {
    expect(pickPluginModule({ IMAGE_COMPARE_NODE_TYPE: 'x' })).toBeUndefined()
    expect(pickPluginModule('str')).toBeUndefined()
    expect(pickPluginModule(null)).toBeUndefined()
  })
})

/** 极简假 document：只管 createElement / head.appendChild 与触发 onload */
function fakeDocument(): { document: Document; scripts: Array<{ src: string; fire(): void; fail(): void }> } {
  const scripts: Array<{ src: string; fire(): void; fail(): void }> = []
  const document = {
    createElement() {
      const el: Record<string, unknown> = {}
      const rec = { src: '', fire: () => (el.onload as () => void)?.( ), fail: () => (el.onerror as () => void)?.() }
      Object.defineProperty(el, 'src', { get: () => rec.src, set: (v: string) => { rec.src = v } })
      scripts.push(rec)
      return el
    },
    head: { appendChild: () => undefined },
  } as unknown as Document
  return { document, scripts }
}

describe('createUmdLoader —— <script> 加载 + 从新增全局取模块', () => {
  it('加载成功后从脚本新挂的全局里拿到插件', async () => {
    const { document, scripts } = fakeDocument()
    const win: Record<string, unknown> = {}
    const load = createUmdLoader({ document, win })
    const p = load('http://h/plugins/demo/demo.js')
    // 脚本执行会挂全局；这里在 fire 前挂（模拟同步脚本执行）
    win[PLUGIN_GLOBAL_PREFIX + 'Demo'] = { name: 'demo', apply() {} }
    scripts[0]!.fire()
    await expect(p).resolves.toMatchObject({ name: 'demo' })
  })

  it('脚本加载失败 → reject（带地址，便于排查）', async () => {
    const { document, scripts } = fakeDocument()
    const load = createUmdLoader({ document, win: {} })
    const p = load('http://h/bad.js')
    scripts[0]!.fail()
    await expect(p).rejects.toThrow(/加载插件脚本失败/)
  })

  it('给了 globalName 提示 → 按名取（多插件并存也不挑错）', async () => {
    const { document, scripts } = fakeDocument()
    // 预置一个「上一个插件」的全局，模拟重装/并存：无提示时可能挑错，有提示则精确命中
    const win: Record<string, unknown> = {
      [PLUGIN_GLOBAL_PREFIX + 'Wrong']: { name: 'wrong', apply() {} },
    }
    const load = createUmdLoader({ document, win })
    const p = load('http://h/plugins/b/b.js', PLUGIN_GLOBAL_PREFIX + 'Right')
    win[PLUGIN_GLOBAL_PREFIX + 'Right'] = { name: 'right', apply() {} }
    scripts[0]!.fire()
    await expect(p).resolves.toMatchObject({ name: 'right' })
  })

  it('脚本加载成功但没挂插件全局 → reject（不静默成功）', async () => {
    const { document, scripts } = fakeDocument()
    const load = createUmdLoader({ document, win: {} })
    const p = load('http://h/empty.js')
    scripts[0]!.fire()
    await expect(p).rejects.toThrow(/没找到插件模块/)
  })

  it('给了期望名但窗口里只有别的插件 → 报错，不装错（热重载踩过：装成 auto-layout）', async () => {
    const { document, scripts } = fakeDocument()
    const win: Record<string, unknown> = {
      [PLUGIN_GLOBAL_PREFIX + 'AutoLayout']: { name: 'auto-layout', apply() {} },
    }
    const load = createUmdLoader({ document, win })
    const p = load('http://h/plugins/plugin-manager/web.js', undefined, 'plugin-manager')
    win[PLUGIN_GLOBAL_PREFIX + 'Manager'] = { name: 'plugin-manager', apply() {} }
    scripts[0]!.fire()
    await expect(p).resolves.toMatchObject({ name: 'plugin-manager' })
  })

  it('只有期望名时按约定拼全局名（plugin-manager → PlumePluginManager）', async () => {
    const { document, scripts } = fakeDocument()
    const win: Record<string, unknown> = {
      [PLUGIN_GLOBAL_PREFIX + 'Manager']: { name: 'plugin-manager', apply() {} },
    }
    const load = createUmdLoader({ document, win })
    const p = load('http://h/x/web.js', undefined, 'plugin-manager')
    scripts[0]!.fire()
    await expect(p).resolves.toMatchObject({ name: 'plugin-manager' })
  })

  it('期望名对不上时明确失败（不允许退回扫 window 猜）', async () => {
    const { document, scripts } = fakeDocument()
    const win: Record<string, unknown> = {
      [PLUGIN_GLOBAL_PREFIX + 'AutoLayout']: { name: 'auto-layout', apply() {} },
    }
    const load = createUmdLoader({ document, win })
    const p = load('http://h/x/web.js', undefined, 'plugin-manager')
    scripts[0]!.fire()
    await expect(p).rejects.toThrow(/没找到名为「plugin-manager」/)
  })

  /**
   * 用户 2026-12-02 实测：热重载上报的是运行时名 `video`（产物全局名是 PlumePluginNodeVideo）。
   * 按约定拼 PlumePluginVideo 取不到 → 重装失败。内容自报名字与期望名一致时必须认它。
   */
  it('约定名取不到时，认脚本新挂的、自报名字与期望一致的全局（video → PlumePluginNodeVideo）', async () => {
    const { document, scripts } = fakeDocument()
    const win: Record<string, unknown> = {}
    const load = createUmdLoader({ document, win })
    const p = load('http://h/video.js', undefined, 'video')
    win[PLUGIN_GLOBAL_PREFIX + 'NodeVideo'] = { name: 'video', apply() {} }
    scripts[0]!.fire()
    await expect(p).resolves.toMatchObject({ name: 'video' })
  })

  it('新挂的全局名字不一致时仍然失败（不装错插件）', async () => {
    const { document, scripts } = fakeDocument()
    const win: Record<string, unknown> = {}
    const load = createUmdLoader({ document, win })
    const p = load('http://h/video.js', undefined, 'video')
    win[PLUGIN_GLOBAL_PREFIX + 'AutoLayout'] = { name: 'auto-layout', apply() {} }
    scripts[0]!.fire()
    await expect(p).rejects.toThrow(/没找到名为「video」/)
  })
})

describe('bustCache', () => {
  it('追加 ?t=；已有 query 用 &', () => {
    expect(bustCache('http://h/a.js', 123)).toBe('http://h/a.js?t=123')
    expect(bustCache('http://h/a.js?v=1', 123)).toBe('http://h/a.js?v=1&t=123')
  })
})

describe('normalizeGlobalName —— 纠正写重的 Plugin 前缀', () => {
  it('PlumePluginPluginManager → PlumePluginManager', () => {
    expect(normalizeGlobalName('PlumePluginPluginManager')).toBe('PlumePluginManager')
  })
  it('本来就对的名字不动', () => {
    expect(normalizeGlobalName('PlumePluginManager')).toBe('PlumePluginManager')
    expect(normalizeGlobalName('PlumePluginHotReload')).toBe('PlumePluginHotReload')
  })
  it('调用方按目录名拼出 PlumePluginPluginManager 时，加载器能取到正确的插件', async () => {
    const { document, scripts } = fakeDocument()
    const win: Record<string, unknown> = {
      [PLUGIN_GLOBAL_PREFIX + 'AutoLayout']: { name: 'auto-layout', apply() {} },
      [PLUGIN_GLOBAL_PREFIX + 'Manager']: { name: 'plugin-manager', apply() {} },
    }
    const load = createUmdLoader({ document, win })
    // 热重载旧版本（未修 UI）就是这么传的
    const p = load('http://h/x/web.js', PLUGIN_GLOBAL_PREFIX + 'PluginManager', 'plugin-manager')
    scripts[0]!.fire()
    await expect(p).resolves.toMatchObject({ name: 'plugin-manager' })
  })
})
