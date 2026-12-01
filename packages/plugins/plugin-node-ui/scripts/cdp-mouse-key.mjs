/**
 * cdp-mouse-key —— 真 Chrome 里「先真实点击画布、再按真实按键」，
 * 用来测需要用户手势的快捷键（j / k）。
 *
 * 用法：node scripts/cdp-mouse-key.mjs <wsUrl> <x> <y> <key> <code> <vk> [readExpr]
 */
const [, , wsUrl, x, y, key, code, vk, readExpr] = process.argv
if (!wsUrl || !key) {
  console.error('用法: node scripts/cdp-mouse-key.mjs <wsUrl> <x> <y> <key> <code> <vk> [readExpr]')
  process.exit(2)
}

const ws = new WebSocket(wsUrl)
let seq = 0
const pending = new Map()

function call(method, params = {}) {
  const id = ++seq
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data)
  if (!m.id || !pending.has(m.id)) return
  const { resolve, reject } = pending.get(m.id)
  pending.delete(m.id)
  if (m.error) reject(new Error(JSON.stringify(m.error)))
  else resolve(m.result)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

ws.onopen = async () => {
  try {
    const px = Number(x)
    const py = Number(y)
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', clickCount: 1 })
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py, button: 'left', clickCount: 1 })
    await sleep(400)
    const base = { key, code, windowsVirtualKeyCode: Number(vk || 0), nativeVirtualKeyCode: Number(vk || 0) }
    await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base })
    await call('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
    await sleep(1200)
    if (readExpr) {
      const r = await call('Runtime.evaluate', { expression: readExpr, awaitPromise: true, returnByValue: true })
      console.log(JSON.stringify(r.result?.value ?? null))
    } else {
      console.log('sent')
    }
  } catch (err) {
    console.log('ERROR ' + String(err?.message ?? err))
  } finally {
    ws.close()
    process.exit(0)
  }
}

ws.onerror = (err) => {
  console.log('WS_ERROR ' + String(err?.message ?? err))
  process.exit(1)
}
