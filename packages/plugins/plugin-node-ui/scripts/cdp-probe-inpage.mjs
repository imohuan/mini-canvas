/**
 * cdp-probe-inpage —— 在页面里同步跑一次表达式，并**不依赖异步等待**。
 *
 * 为什么单独一个：Runtime.evaluate 只取主上下文里的值；异步 sleep 会让标签页切换上下文，
 * 之前读到过别的执行上下文，导致同一现象前后矛盾。这里只取同步结果。
 *
 * 用法：node scripts/cdp-probe-inpage.mjs <wsUrl> <expression>
 */
const [, , wsUrl, expr] = process.argv
if (!wsUrl || !expr) {
  console.error('用法: node scripts/cdp-probe-inpage.mjs <wsUrl> <expression>')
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
      returnByValue: true,
      userGesture: true,
    })
    if (r.exceptionDetails) console.log('EXCEPTION ' + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails).slice(0, 400))
    else console.log(JSON.stringify(r.result?.value ?? null))
  } catch (err) {
    console.log('ERROR ' + String(err?.message ?? err))
  } finally {
    ws.close()
    process.exit(0)
  }
}

ws.onerror = () => process.exit(1)
