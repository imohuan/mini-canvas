import { describe, expect, it, vi } from 'vitest'
import { ref, shallowRef } from 'vue'
import { useUiBridge } from '../ui-content/useUiBridge'

function setup() {
  const posted: Array<{ msg: unknown; target: string }> = []
  const win = {
    postMessage(msg: unknown, target: string) {
      posted.push({ msg, target })
    },
  } as unknown as Window
  const iframeEl = shallowRef({ contentWindow: win } as unknown as HTMLIFrameElement)
  const updates: unknown[] = []
  const proxy = vi.fn()
  const hostKeys: string[] = []
  const bridge = useUiBridge({
    iframeEl,
    html: ref('<div>hi</div>'),
    gen: ref(0),
    upstream: ref([]),
    inputValues: ref({}),
    theme: ref('light'),
    palette: ref({ light: {}, dark: {} }),
    bridgeToken: 'tok-123',
    nodeId: 'n1',
    nodeData: () => ({ text: '' }),
    doc: () => ({
      updateNode: (_id: string, patch: { data: Record<string, unknown> }) => updates.push(patch),
      updateNodeRuntime: () => {},
    }),
    handleProxyRequest: proxy,
    onHostKey: (k) => hostKeys.push(k),
  })
  return { bridge, win, posted, updates, proxy, hostKeys }
}

function message(opts: {
  source: Window
  origin?: string
  data: Record<string, unknown>
}): MessageEvent {
  return {
    source: opts.source,
    origin: opts.origin ?? 'null',
    data: opts.data,
  } as unknown as MessageEvent
}

describe('useUiBridge 来源与令牌校验', () => {
  it('只认沙箱 iframe 的不透明源 null + 本节点 source + 正确令牌', () => {
    const { bridge, win, updates } = setup()
    const data = { __canvasUi: 1, type: 'state', state: { a: 1 } }

    // 外部源（即使带令牌、source 也是本 iframe）→ 拒绝
    bridge.onBridgeMessage(message({ source: win, origin: 'https://evil.test', data: { ...data, __canvasUiToken: 'tok-123' } }))
    // 同源 → 拒绝
    bridge.onBridgeMessage(message({ source: win, origin: 'http://localhost:5288', data: { ...data, __canvasUiToken: 'tok-123' } }))
    // 空 origin → 拒绝
    bridge.onBridgeMessage(message({ source: win, origin: '', data: { ...data, __canvasUiToken: 'tok-123' } }))
    // 不透明源但缺令牌 / 令牌不对 → 拒绝
    bridge.onBridgeMessage(message({ source: win, origin: 'null', data }))
    bridge.onBridgeMessage(message({ source: win, origin: 'null', data: { ...data, __canvasUiToken: 'wrong' } }))
    expect(updates).toHaveLength(0)

    // 合法：不透明源 + source + 令牌 → 接受
    bridge.onBridgeMessage(message({ source: win, origin: 'null', data: { ...data, __canvasUiToken: 'tok-123' } }))
    expect(updates).toEqual([{ data: { uiInputs: { a: 1 } } }])
  })

  it('source 不是本 iframe → 拒绝（即便 origin 与令牌都对）', () => {
    const { bridge, updates } = setup()
    const other = {} as Window
    bridge.onBridgeMessage(
      message({ source: other, origin: 'null', data: { __canvasUi: 1, __canvasUiToken: 'tok-123', type: 'state', state: { x: 1 } } }),
    )
    expect(updates).toHaveLength(0)
  })

  it('代理请求同样受 origin + 令牌约束', () => {
    const { bridge, win, proxy } = setup()
    const req = { __canvasUi: 1, __canvasUiToken: 'tok-123', type: 'api', reqId: 'q1', path: '/api/canvases' }
    bridge.onBridgeMessage(message({ source: win, origin: 'https://evil.test', data: req }))
    bridge.onBridgeMessage(message({ source: win, origin: 'null', data: { ...req, __canvasUiToken: 'bad' } }))
    expect(proxy).not.toHaveBeenCalled()
    bridge.onBridgeMessage(message({ source: win, origin: 'null', data: req }))
    expect(proxy).toHaveBeenCalledTimes(1)
  })

  it('未收到合法 ready 不向 iframe 发数据；load 后重置，需重新 ready', () => {
    const { bridge, win, posted } = setup()
    bridge.pushDataToFrame()
    expect(posted).toHaveLength(0)

    bridge.onBridgeMessage(message({ source: win, origin: 'null', data: { __canvasUi: 1, __canvasUiToken: 'tok-123', type: 'ready' } }))
    expect(posted.length).toBeGreaterThan(0)
    expect(posted[0]!.target).toBe('*')

    posted.length = 0
    bridge.onFrameLoad()
    bridge.pushDataToFrame()
    expect(posted).toHaveLength(0)

    bridge.onBridgeMessage(message({ source: win, origin: 'null', data: { __canvasUi: 1, __canvasUiToken: 'tok-123', type: 'ready' } }))
    expect(posted.length).toBeGreaterThan(0)
  })
})
