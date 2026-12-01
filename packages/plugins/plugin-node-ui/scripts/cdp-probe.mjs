/**
 * cdp-probe —— 用真 Chrome（--remote-debugging-port）跑一次页面内操作并回读结果。
 *
 * 为什么需要它：本轮排查「按 k 没反应」时，浏览器扩展连不上、内置浏览器又打不开 localhost，
 * 而**仓库测试**曾经因为派错元素而假绿。要证明真的能用，只能在真页面里按键并读 DOM。
 *
 * 用法：
 *   node scripts/cdp-probe.mjs <wsUrl> <表达式>
 * 表达式在页面里执行，返回值打到 stdout（JSON）。
 */
const [, , wsUrl, expr] = process.argv
if (!wsUrl || !expr) {
  console.error('用法: node scripts/cdp-probe.mjs <wsUrl> <expression>')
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

ws.onopen = async () => {
  try {
    const r = await call('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    })
    if (r.exceptionDetails) {
      console.log('EXCEPTION ' + JSON.stringify(r.exceptionDetails).slice(0, 800))
    } else {
      console.log(JSON.stringify(r.result?.value ?? null))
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
