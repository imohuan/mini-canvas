/**
 * cdp-logs —— 读真 Chrome 标签页的控制台日志（排查渲染错误时用）。
 * 用法：node scripts/cdp-logs.mjs <wsUrl> [关键字]
 */
const [, , wsUrl, filter] = process.argv
const ws = new WebSocket(wsUrl)
const logs = []
let seq = 0

ws.onopen = () => {
  ws.send(JSON.stringify({ id: ++seq, method: 'Runtime.enable', params: {} }))
  ws.send(JSON.stringify({ id: ++seq, method: 'Log.enable', params: {} }))
  setTimeout(() => {
    ws.close()
    const hit = logs.filter((l) => !filter || l.includes(filter))
    console.log(hit.slice(-25).join('\n---\n'))
    process.exit(0)
  }, 1200)
}

ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data)
  if (m.method === 'Runtime.consoleAPICalled') {
    const text = (m.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ')
    logs.push('[' + m.params.type + '] ' + text)
  } else if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails
    logs.push('[exception] ' + (d.text || '') + ' ' + (d.exception?.description ?? ''))
  } else if (m.method === 'Log.entryAdded') {
    logs.push('[' + m.params.entry.level + '] ' + m.params.entry.text)
  }
}
