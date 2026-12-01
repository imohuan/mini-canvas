/**
 * cdp-log —— 真实 Chrome 里先清空、再采集控制台报错与页面异常。
 *
 * 为什么要它：cua 的 dev.logs 在扩展连不上时不可用；直接 eval 又看不到未捕获异常。
 *
 * 用法：node scripts/cdp-log.mjs <wsUrl> [action] [ms]
 *   action = clear（只清空）| read（读出已有）
 */
const [, , wsUrl, action = 'read', ms = '3000'] = process.argv
if (!wsUrl) {
  console.error('用法: node scripts/cdp-log.mjs <wsUrl> [clear|read] [ms]')
  process.exit(2)
}

const ws = new WebSocket(wsUrl)
let seq = 0
const pending = new Map()
const logs = []

function call(method, params = {}) {
  const id = ++seq
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data)
  if (!m.method) return
  if (m.method === 'Log.entryAdded') {
    const e = m.params.entry
    logs.push({ kind: 'log', level: e.level, text: e.text, url: e.url })
  } else if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails
    logs.push({ kind: 'exception', text: d.exception?.description || d.text, url: d.url })
  } else if (m.method === 'Runtime.consoleAPICalled') {
    if (m.params.type === 'error' || m.params.type === 'warning') {
      logs.push({ kind: 'console', level: m.params.type, text: m.params.args.map((a) => a.value ?? a.description).join(' ') })
    }
  }
  if (!m.id || !pending.has(m.id)) return
  const { resolve, reject } = pending.get(m.id)
  pending.delete(m.id)
  if (m.error) reject(new Error(JSON.stringify(m.error)))
  else resolve(m.result)
}

ws.onopen = async () => {
  try {
    await call('Log.enable')
    await call('Runtime.enable')
    if (action === 'clear') {
      await call('Log.clear')
      console.log('cleared')
    } else {
      await new Promise((r) => setTimeout(r, Number(ms) || 3000))
      console.log(JSON.stringify(logs.filter((l) => l.level === 'error' || l.kind !== 'log').slice(0, 20)))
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
