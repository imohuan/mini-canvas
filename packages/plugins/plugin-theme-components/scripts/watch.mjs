#!/usr/bin/env node
/**
 * watch —— 插件调试监听（协议见 docs/plugin-dev/10-debug-protocol.md）。
 *
 * 这份脚本从 plugin-bottom-bar/scripts/watch.mjs 复制，内容保持一致；
 * 改了共用逻辑就同步回去（唯一差别是 package.json 里的 pluginName）。
 *
 *   pnpm watch
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, watch as fsWatch } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SRC_DIR = join(PKG_ROOT, 'src')
const BACKEND = (process.argv.includes('--backend')
  ? process.argv[process.argv.indexOf('--backend') + 1]
  : process.env.PLUME_BACKEND) || 'http://127.0.0.1:8865'

const FRONT_OVERRIDE = process.argv.includes('--front')
  ? process.argv[process.argv.indexOf('--front') + 1]
  : process.env.PLUME_PLUGIN_FRONT
const SERVER_OVERRIDE = process.argv.includes('--server')
  ? process.argv[process.argv.indexOf('--server') + 1]
  : process.env.PLUME_PLUGIN_SERVER

const pkg = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'))
const PLUGIN_NAME = pkg.plume?.pluginName || String(pkg.name || '').replace(/^@[^/]+\//, '')
const PKG_DIR = PKG_ROOT.split(/[\\/]/).filter(Boolean).pop() || PLUGIN_NAME
const SERVE_PORT = Number(
  process.argv.includes('--serve-port')
    ? process.argv[process.argv.indexOf('--serve-port') + 1]
    : process.env.PLUME_PLUGIN_SERVE_PORT || 5199,
)
const KV_URL = BACKEND + '/api/kv/config/plugin-watch:' + encodeURIComponent(PLUGIN_NAME)
const HEARTBEAT_URL = BACKEND + '/api/plugin-presence/heartbeat'
const LEAVE_URL = BACKEND + '/api/plugin-presence/leave'
const INSTANCE = process.pid + '-' + Math.random().toString(36).slice(2, 8)
const HEARTBEAT_MS = 10_000

/** 后台管理令牌：写 KV 产物记录需要登录；优先环境变量，其次常见数据目录的 admin-token */
function readAdminToken() {
  const fromEnv = (process.env.PLUME_ADMIN_TOKEN || '').trim()
  if (fromEnv) return fromEnv
  const candidates = [
    process.env.PLUME_DATA_DIR ? join(process.env.PLUME_DATA_DIR, 'admin-token') : '',
    join(homedir(), '.plume', 'admin-token'),
    join(PKG_ROOT, '..', '..', '..', '.plume', 'admin-token'),
  ].filter(Boolean)
  for (const p of candidates) {
    try {
      const token = readFileSync(p, 'utf8').trim()
      if (token) return token
    } catch {
      /* 试下一个候选路径 */
    }
  }
  return ''
}
const ADMIN_TOKEN = readAdminToken()
function kvHeaders() {
  return {
    'content-type': 'application/json',
    ...(ADMIN_TOKEN ? { 'x-admin-token': ADMIN_TOKEN } : {}),
  }
}

async function catalogFrontUrl() {
  try {
    const res = await fetch(BACKEND + '/plugin-catalog.json')
    if (!res.ok) return undefined
    const body = await res.json()
    const list = Array.isArray(body?.plugins) ? body.plugins : []
    const hit = list.find((p) => p && (p.id === PKG_DIR || p.id === 'plume-canvas__' + PKG_DIR || p.name === PLUGIN_NAME))
    if (hit && typeof hit.url === 'string' && hit.url) return BACKEND.replace(/\/+$/, '') + hit.url
  } catch {
    /* 后台没起 / 还没装过这个插件：下面回退到本地扫描 */
  }
  return undefined
}

function entryNow() {
  const declared = String(pkg.plume?.web?.entry || '').split('/').pop()
  const distDir = join(PKG_ROOT, 'dist')
  if (existsSync(distDir)) {
    const files = readdirSync(distDir).filter((f) => f.endsWith('.js'))
    const pick =
      (declared && files.includes(declared) ? declared : undefined) ??
      ([PLUGIN_NAME + '.js'].find((f) => files.includes(f))) ??
      files.find((f) => f !== 'server.js' && f !== 'plugin-server.js')
    if (pick) return pick
  }
  return declared || PLUGIN_NAME + '.js'
}

function distEntryPath() {
  const p = join(PKG_ROOT, 'dist', entryNow())
  return existsSync(p) ? p : undefined
}

function backendFrontUrl() {
  return BACKEND.replace(/\/+$/, '') + '/plugins/' + PKG_DIR + '/' + entryNow()
}

const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

function startStaticServer() {
  const server = createServer((req, res) => {
    const pathname = decodeURIComponent((req.url || '/').split('?')[0] || '/')
    const name = pathname.replace(/^\/+/, '')
    if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
      res.writeHead(404).end('not found')
      return
    }
    const file = join(PKG_ROOT, 'dist', name)
    void readFile(file)
      .then((bytes) => {
        const ext = name.slice(name.lastIndexOf('.')).toLowerCase()
        res.writeHead(200, {
          'content-type': MIME[ext] || 'application/octet-stream',
          'cache-control': 'no-store',
          'access-control-allow-origin': '*',
        })
        res.end(bytes)
      })
      .catch(() => res.writeHead(404).end('not found'))
  })
  server.on('error', (err) => {
    console.error(
      '[watch] 静态服务起不来（' + SERVE_PORT + '）：' + (err?.message ?? err) +
        '\n[watch] 端口被占就换一个：--serve-port 5200（或直接改成 --front <别人的地址>）',
    )
  })
  server.listen(SERVE_PORT, '127.0.0.1', () => {
    console.log('[watch] 产物地址 http://127.0.0.1:' + SERVE_PORT + '/（发的是仓库里的 dist）')
  })
  return server
}

let cachedFrontUrl
async function frontUrlNow() {
  if (FRONT_OVERRIDE) return FRONT_OVERRIDE
  cachedFrontUrl = distEntryPath()
    ? 'http://127.0.0.1:' + SERVE_PORT + '/' + entryNow()
    : (await catalogFrontUrl()) ?? backendFrontUrl()
  return cachedFrontUrl
}

function serverPathNow() {
  if (SERVER_OVERRIDE) return resolve(SERVER_OVERRIDE)
  for (const name of ['server.js', 'plugin-server.js']) {
    const p = join(PKG_ROOT, 'dist', name)
    if (existsSync(p)) return p
  }
  return undefined
}

function presenceProps(front) {
  const server = serverPathNow()
  return { ...(front ? { front } : {}), ...(server ? { server } : {}) }
}

function beat(state, message, front) {
  const body = {
    name: PLUGIN_NAME,
    instance: INSTANCE,
    state,
    ...presenceProps(front),
    ...(message ? { message } : {}),
  }
  void fetch(HEARTBEAT_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
    .then((res) => {
      if (!res.ok && !hbWarned) {
        hbWarned = true
        console.error(
          '[watch] 心跳被后台拒绝（HTTP ' + res.status + '）：' +
            (res.status === 404
              ? '后台没开启调试在场通道。启动后台前设置 $env:PLUME_DEBUG_PRESENCE=1 并重启。'
              : '后台返回异常。'),
        )
      }
    })
    .catch(() => {
      if (!hbWarned) {
        hbWarned = true
        console.error('[watch] 心跳发不出去（后台没起？' + HEARTBEAT_URL + '）——构建与产物上报不受影响')
      }
    })
}

async function reportArtifacts(reason) {
  const { front, server } = presenceProps(await frontUrlNow())
  try {
    const res = await fetch(KV_URL, {
      method: 'PUT',
      headers: kvHeaders(),
      body: JSON.stringify({ value: { t: Date.now(), ...(front ? { front } : {}), ...(server ? { server } : {}) } }),
    })
    console.log('[watch] ' + reason + ' → 产物记录 ' + (res.ok ? 'OK' : '失败 ' + res.status) + ' | front=' + (front || '-'))
    if (!res.ok) console.error('[watch] 后台拒绝了产物记录（HTTP ' + res.status + '）——检查后台是否在跑、地址是否正确')
  } catch (err) {
    console.error('[watch] 产物记录发不出去（后台没起？）：' + String(err?.cause?.code ?? err?.message ?? err))
  }
}

async function sayGoodbye() {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 500)
  try {
    await fetch(LEAVE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: PLUGIN_NAME, instance: INSTANCE }),
      signal: ctrl.signal,
    })
  } catch {
    /* 后台不在了：没什么可告别 */
  } finally {
    clearTimeout(timer)
  }
}

let building = false
let pending = false
let debounce = null
let presenceState = 'watching'
let presenceMessage = ''
let hbWarned = false

async function buildOnce(reason) {
  if (building) {
    pending = true
    return
  }
  building = true
  presenceState = 'building'
  presenceMessage = ''
  const frontForBeat = await frontUrlNow()
  beat(presenceState, '', frontForBeat)
  const t0 = Date.now()
  try {
    await new Promise((resolve, reject) => {
      const child = spawn('pnpm build', { cwd: PKG_ROOT, shell: true, stdio: 'pipe' })
      let out = ''
      child.stdout.on('data', (d) => { out += d })
      child.stderr.on('data', (d) => { out += d })
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('vite build exit ' + code + '\n' + out.slice(-800)))))
    })
    const built = await frontUrlNow()
    const { front, server } = presenceProps(built)
    const res = await fetch(KV_URL, {
      method: 'PUT',
      headers: kvHeaders(),
      body: JSON.stringify({ value: { t: Date.now(), ...(front ? { front } : {}), ...(server ? { server } : {}) } }),
    })
    if (!res.ok) console.error('[watch] 后台拒绝了产物记录（HTTP ' + res.status + '）——检查后台是否在跑、地址是否正确')
    presenceState = 'watching'
    presenceMessage = ''
    console.log(
      '[watch] built in ' + (Date.now() - t0) + 'ms (' + reason + ') → 通知 ' +
        (res.ok ? 'OK' : '失败 ' + res.status) + ' | front=' + (front || '-') +
        (server ? ' | server=' + server : ''),
    )
  } catch (err) {
    presenceState = 'failed'
    presenceMessage = '构建失败：' + String(err?.message ?? err).slice(0, 300)
    console.error('[watch] build failed:', err?.message ?? err)
  } finally {
    building = false
    beat(presenceState, presenceMessage, frontForBeat)
    if (pending) {
      pending = false
      scheduleBuild('pending-changes')
    }
  }
}

function scheduleBuild(file) {
  if (debounce) clearTimeout(debounce)
  debounce = setTimeout(() => {
    debounce = null
    void buildOnce(String(file ?? ''))
  }, 200)
}

const watcher = fsWatch(SRC_DIR, { recursive: true }, (_event, file) => {
  scheduleBuild(file)
})
const staticServer = startStaticServer()
watcher.on('error', (err) => {
  console.error('[watch] 目录监听出错（文件保存可能不再触发构建，请重启本脚本）：', err?.message ?? err)
  presenceState = 'paused'
  presenceMessage = '目录监听出错，请重启 watch'
  beat(presenceState, presenceMessage, cachedFrontUrl)
})

console.log('[watch] ' + PLUGIN_NAME + ' · 盯着 src/（插件: ' + PLUGIN_NAME + '）')
console.log('[watch] 变更 → 自动 build → 通知 ' + KV_URL)
console.log('[watch] 上报地址：front=' + (cachedFrontUrl ?? await frontUrlNow()) + (serverPathNow() ? ' | server=' + serverPathNow() : ''))
console.log('[watch] 改地址：--front <浏览器可访问的地址> / --server <后台产物绝对路径> / --backend <后台地址>')
console.log('[watch] 心跳 ' + HEARTBEAT_URL + '（实例 ' + INSTANCE + '，' + HEARTBEAT_MS / 1000 + 's）')
console.log('[watch] Ctrl+C 停止')

void reportArtifacts('启动上报')
beat(presenceState, '', cachedFrontUrl ?? (await frontUrlNow()))
const heartbeatTimer = setInterval(() => beat(presenceState, presenceMessage, cachedFrontUrl), HEARTBEAT_MS)
heartbeatTimer.unref?.()

let stopping = false
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (stopping) return
    stopping = true
    clearInterval(heartbeatTimer)
    watcher.close()
    staticServer.close()
    void sayGoodbye().finally(() => process.exit(0))
  })
}
