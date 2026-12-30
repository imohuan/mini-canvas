#!/usr/bin/env node
/**
 * watch —— 本插件的调试监听（照 templates/plugin-bottom-bar 的脚本抄的小版本）。
 *
 * 只做三件事：盯 src/ → pnpm build → 把 dist 的产物地址写到后台的
 * plugin-watch:seed-audio-tools 并定期发心跳。完整协议见
 * apps/docs/plugins/hot-reload.md。
 *
 * 用法：
 *   pnpm -C packages/plugins/plugin-seed-audio-tools watch --backend http://127.0.0.1:8865
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, watch as fsWatch } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SRC_DIR = join(PKG_ROOT, 'src')
const BACKEND = (process.argv.includes('--backend')
  ? process.argv[process.argv.indexOf('--backend') + 1]
  : process.env.PLUME_BACKEND) || 'http://127.0.0.1:8865'
const SERVE_PORT = Number(
  process.argv.includes('--serve-port')
    ? process.argv[process.argv.indexOf('--serve-port') + 1]
    : process.env.PLUME_PLUGIN_SERVE_PORT || 5199,
)
const pkg = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'))
const PLUGIN_NAME = pkg.plume?.pluginName || 'seed-audio-tools'
const INSTANCE = process.pid + '-' + Math.random().toString(36).slice(2, 8)
const KV_URL = BACKEND + '/api/kv/config/plugin-watch:' + encodeURIComponent(PLUGIN_NAME)
const HEARTBEAT_URL = BACKEND + '/api/plugin-presence/heartbeat'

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

/** 实际产物名：扫 dist，不猜 */
function entryNow() {
  const declared = String(pkg.plume?.web?.entry || '').split('/').pop()
  const dir = join(PKG_ROOT, 'dist')
  if (existsSync(dir)) {
    const files = readdirSync(dir).filter((f) => f.endsWith('.js'))
    const pick = (declared && files.includes(declared) ? declared : undefined) ?? files[0]
    if (pick) return pick
  }
  return declared || 'web.js'
}

const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

function startStaticServer() {
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url || '/').split('?')[0] || '/').replace(/^\/+/, '')
    if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
      res.writeHead(404).end('not found')
      return
    }
    void readFile(join(PKG_ROOT, 'dist', name))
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
    console.error('[watch] 静态服务起不来（' + SERVE_PORT + '）：' + (err?.message ?? err))
  })
  server.listen(SERVE_PORT, '127.0.0.1', () => {
    console.log('[watch] 产物地址 http://127.0.0.1:' + SERVE_PORT + '/（发的是仓库里的 dist）')
  })
  return server
}

function frontUrl() {
  return existsSync(join(PKG_ROOT, 'dist', entryNow()))
    ? 'http://127.0.0.1:' + SERVE_PORT + '/' + entryNow()
    : undefined
}

function beat(state, message) {
  void fetch(HEARTBEAT_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: PLUGIN_NAME, instance: INSTANCE, state, ...(frontUrl() ? { front: frontUrl() } : {}), ...(message ? { message } : {}) }),
  }).catch(() => {})
}

async function report() {
  const front = frontUrl()
  try {
    const res = await fetch(KV_URL, {
      method: 'PUT',
      headers: kvHeaders(),
      body: JSON.stringify({ value: { t: Date.now(), ...(front ? { front } : {}) } }),
    })
    console.log('[watch] 产物记录 ' + (res.ok ? 'OK' : '失败 ' + res.status) + ' | front=' + (front || '-'))
  } catch (err) {
    console.error('[watch] 后台没起？' + String(err?.message ?? err))
  }
}

let building = false
let pending = false
let debounce = null

async function buildOnce() {
  if (building) {
    pending = true
    return
  }
  building = true
  beat('building')
  try {
    await new Promise((resolve, reject) => {
      const child = spawn('pnpm build', { cwd: PKG_ROOT, shell: true, stdio: 'pipe' })
      let out = ''
      child.stdout.on('data', (d) => { out += d })
      child.stderr.on('data', (d) => { out += d })
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(out.slice(-600)))))
    })
    await report()
  } catch (err) {
    console.error('[watch] 构建失败：', err?.message ?? err)
    beat('failed', String(err?.message ?? err).slice(0, 200))
  } finally {
    building = false
    beat('watching')
    if (pending) {
      pending = false
      schedule()
    }
  }
}

function schedule() {
  if (debounce) clearTimeout(debounce)
  debounce = setTimeout(() => {
    debounce = null
    void buildOnce()
  }, 200)
}

const watcher = fsWatch(SRC_DIR, { recursive: true }, () => schedule())
const server = startStaticServer()
console.log('[watch] ' + PLUGIN_NAME + ' 盯着 src/')
void report()
beat('watching')
const heartbeat = setInterval(() => beat('watching'), 10_000)
heartbeat.unref?.()

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    clearInterval(heartbeat)
    watcher.close()
    server.close()
    void fetch(BACKEND + '/api/plugin-presence/leave', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: PLUGIN_NAME, instance: INSTANCE }),
    }).catch(() => {}).finally(() => process.exit(0))
  })
}
