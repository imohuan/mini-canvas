/**
 * cdp-key —— 用真 Chrome（--remote-debugging-port）发一次真实键盘事件并回读页面状态。
 *
 * 为什么要它：component 里的快捷键只认真实按键（isTrusted），
 * 用 dispatchEvent 合成 KeyboardEvent 会被过滤 —— 之前 cdp-probe 里那种做法测不出真问题。
 *
 * 用法：node scripts/cdp-key.mjs <wsUrl> <key> <code> <vk> [回读表达式]
 */
const [, , wsUrl, key, code, vk, readExpr] = process.argv
if (!wsUrl || !key) {
  console.error('用法: node scripts/cdp-key.mjs <wsUrl> <key> <code> <vk> [readExpr]')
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
    const base = { key, code, windowsVirtualKeyCode: Number(vk || 0), nativeVirtualKeyCode: Number(vk || 0) }
    await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base })
    await call('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
    await sleep(900)
    if (readExpr) {
      const r = await call('Runtime.evaluate', { expression: readExpr, awaitPromise: true, returnByValue: true })
      console.log(JSON.stringify(r.result?.value ?? null))
    } else {
      console.log('sent ' + key)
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
