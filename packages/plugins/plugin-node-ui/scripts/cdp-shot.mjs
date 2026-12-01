/**
 * cdp-shot —— 用真 Chrome 截一张图（排查 UI 时留证据）。
 *
 * 用法：node scripts/cdp-shot.mjs <wsUrl> <输出文件>
 */
import { writeFileSync } from 'node:fs'

const [, , wsUrl, outFile] = process.argv
if (!wsUrl || !outFile) {
  console.error('用法: node scripts/cdp-shot.mjs <wsUrl> <output.png>')
  process.exit(2)
}

const ws = new WebSocket(wsUrl)
ws.onopen = () => {
  ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } }))
}
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id !== 1) return
  if (m.result?.data) {
    writeFileSync(outFile, Buffer.from(m.result.data, 'base64'))
    console.log('saved ' + outFile)
  } else {
    console.log('ERROR ' + JSON.stringify(m.error ?? null))
  }
  ws.close()
  process.exit(0)
}
ws.onerror = (err) => {
  console.log('WS_ERROR ' + String(err?.message ?? err))
  process.exit(1)
}
