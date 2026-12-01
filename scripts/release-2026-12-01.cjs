/**
 * release-2026-12-01 —— 一轮完整发布：core 引擎包 → 插件 → web → server。
 *
 * 为什么单独写这一份（而不是复用 publish-all.mjs）：
 * 1. 本仓库存在缺省值是 "0.0.0" 的库包（kernel / canvas-data / canvas-render / vue-render / plugin-sdk），
 *    本地版本号不能直接发，必须先从 npm 上读最新版再 +1；
 * 2. 有些插件前端入口在 package.json 里写的是 dist/web.js，实际产物叫 plugin-xxx.js，
 *    发布前必须按**真实产物名**回填（2026-12-01 发版实测到 4 个）；
 * 3. workspace:* 要换成具体版本号，@plume-canvas/* 内部依赖要删；
 * 4. 发完必须恢复 package.json（仓库里继续用源码 exports）。
 *
 * 用法：
 *   node scripts/release-2026-12-01.cjs --dry-run
 *   node scripts/release-2026-12-01.cjs
 */
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const REPO = path.resolve(__dirname, '..')
const dryRun = process.argv.includes('--dry-run')

/** 发布顺序：被依赖的在前 */
const CORE = [
  'packages/engine/kernel',
  'packages/engine/canvas-data',
  'packages/engine/vue-render',
  'packages/libs/plugin-sdk',
  'packages/engine/canvas-render',
]
const LIBS = ['packages/libs/ui-kit', 'packages/libs/editor']

/**
 * 插件发布清单（顺序不重要，彼此不依赖）。
 * 全部自带插件 + 可装卸里本次有改动的；避免发布没有任何改动的包（版本号虚高）。
 */
const PLUGINS = [
  'plugin-theme-components',
  'plugin-manager',
  'plugin-agent',
  'plugin-node-ui',
  'plugin-bottom-bar',
  'plugin-node-image',
  'plugin-node-video',
  'plugin-node-audio',
  'plugin-clipboard',
  'plugin-hot-reload',
]

/** 本次一起发的内部包最终版本（先算出来，供 workspace:* 替换） */
const planned = new Map()

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32', stdio: 'pipe', ...opts })

/** npm 上的最新版本；没发过返回 null */
function npmVersion(name) {
  try {
    const out = run('npm', ['view', name + '@latest', 'version']).trim()
    return /^\d+\.\d+\.\d+/.test(out) ? out : null
  } catch {
    return null
  }
}

/** npm 上的**所有**已发布版本（判断目标版本是否已被占用，避免"本地比 latest 还新"时撞车） */
function npmVersions(name) {
  try {
    const out = run('npm', ['view', name, 'versions', '--json'])
    const arr = JSON.parse(out)
    return new Set(Array.isArray(arr) ? arr : [arr])
  } catch {
    return new Set()
  }
}

function bump(v) {
  const [a, b, c] = String(v).split('.').map(Number)
  return a + '.' + b + '.' + ((Number.isFinite(c) ? c : 0) + 1)
}

/** 语义版本三段比较：a<b 返回负数 */
function cmp(a, b) {
  const pa = String(a).split('.').map(Number)
  const pb = String(b).split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const x = Number.isFinite(pa[i]) ? pa[i] : 0
    const y = Number.isFinite(pb[i]) ? pb[i] : 0
    if (x !== y) return x - y
  }
  return 0
}

function readPkg(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
}

/** 前端产物入口：优先声明，声明不成立时取 dist 里真实存在的那个 */
function realWebEntry(dir, pkg) {
  const declared = pkg.plume?.web?.entry
  if (declared && fs.existsSync(path.join(dir, declared))) return declared
  const dist = path.join(dir, 'dist')
  if (!fs.existsSync(dist)) return undefined
  const files = fs.readdirSync(dist).filter((f) => f.endsWith('.js') && !f.endsWith('.map'))
  const web = files.find((f) => !/^(server|plugin-server|agent-server)\.js$/.test(f))
  return web ? 'dist/' + web : undefined
}

function realServerEntry(dir) {
  return fs.existsSync(path.join(dir, 'dist', 'server.js')) ? 'dist/server.js' : undefined
}

/** 把一个包转成发布形态（调用方负责备份与恢复） */
function toPublishForm(dir, pkg, { isPlugin, isWeb }) {
  delete pkg.private
  pkg.publishConfig = { ...(pkg.publishConfig || {}), access: 'public' }

  if (isWeb) {
    pkg.main = './dist/index.html'
    pkg.exports = { '.': './dist/' }
  } else if (isPlugin) {
    const web = realWebEntry(dir, pkg)
    if (!web) throw new Error(path.basename(dir) + ' 没有前端产物')
    pkg.main = './' + web
    pkg.exports = { '.': './' + web }
    pkg.plume = { ...(pkg.plume || {}), web: { ...((pkg.plume || {}).web || {}), entry: web } }
    const server = realServerEntry(dir)
    if (server && pkg.plume.server?.entry !== pkg.plume.web.entry) {
      pkg.plume.server = { ...(pkg.plume.server || {}), entry: server }
    }
  } else {
    // 库包：publishConfig 里已经写明 dist 形态，落到顶层供 npm 读取
    const pub = pkg.publishConfig || {}
    if (pub.main) pkg.main = pub.main
    if (pub.module) pkg.module = pub.module
    if (pub.types) pkg.types = pub.types
    if (pub.exports) pkg.exports = pub.exports
  }

  for (const section of ['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies']) {
    const deps = pkg[section]
    if (!deps) continue
    for (const name of Object.keys(deps)) {
      const v = String(deps[name])
      if (name.startsWith('@plume-canvas/')) {
        // 内部包：插件/界面的产物已内联（UMD / 静态站），不能留 workspace:* 也不能留硬版本
        if (section === 'devDependencies') {
          // devDependencies 里的 workspace:* 安装端不解析，但留在包里是噪音；直接删
          if (v.startsWith('workspace:')) delete deps[name]
          continue
        }
        if (planned.has(name)) deps[name] = planned.get(name)
        else if (v.startsWith('workspace:')) delete deps[name]
      } else if (v.startsWith('workspace:')) {
        delete deps[name]
      }
    }
    if (Object.keys(deps).length === 0) delete pkg[section]
  }
  return pkg
}

const jobs = [...CORE, ...LIBS].map((rel) => ({ rel, kind: 'lib' }))
for (const name of PLUGINS) jobs.push({ rel: 'packages/plugins/' + name, kind: 'plugin' })
jobs.push({ rel: 'apps/web', kind: 'web' })
jobs.push({ rel: 'apps/server', kind: 'server' })

// ---- 1. 先算所有包的目标版本 ----
for (const job of jobs) {
  const dir = path.join(REPO, job.rel)
  const pkg = readPkg(dir)
  const local = pkg.version
  const remote = npmVersion(pkg.name)
  const published = npmVersions(pkg.name)
  let next
  if (!remote) next = local === '0.0.0' ? '0.1.0' : local
  else if (local === '0.0.0' || local === remote) next = bump(remote)
  // 本地版本比 npm 落后（有稿子没改版本号就发过）：从 npm 最新版继续往上加
  else if (cmp(local, remote) < 0) next = bump(remote)
  else next = local
  // 目标版本已经发过了（典型：本地 package.json 版本号比 npm latest 还新，那个号早已发过）→ 继续加
  while (published.has(next)) next = bump(next)
  planned.set(pkg.name, next)
  job.name = pkg.name
  job.version = next
}

// ---- 2. 逐个发布 ----
const results = []
for (const job of jobs) {
  const dir = path.join(REPO, job.rel)
  const pkgPath = path.join(dir, 'package.json')
  const backup = fs.readFileSync(pkgPath, 'utf8')
  const pkg = JSON.parse(backup)
  pkg.version = job.version
  const isPlugin = job.kind === 'plugin'
  const isWeb = job.kind === 'web'
  try {
    toPublishForm(dir, pkg, { isPlugin, isWeb })
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
    if (dryRun) {
      run('npm', ['publish', '--dry-run', '--access', 'public'], { cwd: dir })
      results.push('DRY  ' + job.name + '@' + job.version)
    } else {
      run('npm', ['publish', '--access', 'public'], { cwd: dir })
      results.push('OK   ' + job.name + '@' + job.version)
    }
  } catch (e) {
    const err = String(e.stderr || e.message)
    const tag = err.includes('previously published') ? 'EXISTS' : 'FAIL'
    results.push(tag + ' ' + job.name + '@' + job.version + ' :: ' + err.split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 200))
  } finally {
    fs.writeFileSync(pkgPath, backup)
  }
}

console.log(results.join('\n'))
const failed = results.filter((r) => r.startsWith('FAIL'))
if (failed.length) {
  console.error('\n' + failed.length + ' 个包失败')
  process.exit(1)
}

