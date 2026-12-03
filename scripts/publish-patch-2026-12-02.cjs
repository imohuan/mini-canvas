/**
 * publish-patch-2026-12-02 —— 只发这次修的两个包（视频节点截图修复 + 插件管理取件兜底）。
 *
 * 与 release-2026-12-01.cjs 同一条发布口径：
 * 版本号从 npm 最新版 +1、按真实产物名回填 entry、删内部依赖、发完恢复 package.json。
 * 只发有改动的包，避免其它包版本号虚高。
 *
 * 用法：
 *   node scripts/publish-patch-2026-12-02.cjs --dry-run
 *   node scripts/publish-patch-2026-12-02.cjs
 */
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const REPO = path.resolve(__dirname, '..')
const dryRun = process.argv.includes('--dry-run')

const JOBS = ['packages/plugins/plugin-node-video', 'packages/plugins/plugin-manager']

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32', stdio: 'pipe', ...opts })

function npmVersion(name) {
  try {
    const out = run('npm', ['view', name + '@latest', 'version']).trim()
    return /^\d+\.\d+\.\d+/.test(out) ? out : null
  } catch {
    return null
  }
}

function npmVersions(name) {
  try {
    const arr = JSON.parse(run('npm', ['view', name, 'versions', '--json']))
    return new Set(Array.isArray(arr) ? arr : [arr])
  } catch {
    return new Set()
  }
}

function bump(v) {
  const [a, b, c] = String(v).split('.').map(Number)
  return a + '.' + b + '.' + ((Number.isFinite(c) ? c : 0) + 1)
}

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

/** 前端产物入口：声明成立就用声明，否则取 dist 里真实的那个（排除后台半） */
function realWebEntry(dir, pkg) {
  const declared = pkg.plume?.web?.entry
  if (declared && fs.existsSync(path.join(dir, declared))) return declared
  const dist = path.join(dir, 'dist')
  if (!fs.existsSync(dist)) return undefined
  const files = fs.readdirSync(dist).filter((f) => f.endsWith('.js') && !f.endsWith('.map'))
  const web = files.find((f) => !/^(server|plugin-server|agent-server)\.js$/.test(f))
  return web ? 'dist/' + web : undefined
}

function toPublishForm(dir, pkg) {
  delete pkg.private
  pkg.publishConfig = { ...(pkg.publishConfig || {}), access: 'public' }
  const web = realWebEntry(dir, pkg)
  if (!web) throw new Error(path.basename(dir) + ' 没有前端产物')
  pkg.main = './' + web
  pkg.exports = { '.': './' + web }
  pkg.plume = { ...(pkg.plume || {}), web: { ...((pkg.plume || {}).web || {}), entry: web } }

  for (const section of ['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies']) {
    const deps = pkg[section]
    if (!deps) continue
    for (const name of Object.keys(deps)) {
      const v = String(deps[name])
      if (name.startsWith('@plume-canvas/')) {
        // 插件产物已内联内核 API（UMD 靠宿主全局），发布包不能留内部依赖
        delete deps[name]
        continue
      }
      if (v.startsWith('workspace:')) delete deps[name]
    }
    if (Object.keys(deps).length === 0) delete pkg[section]
  }
  return pkg
}

const results = []
let failed = false
for (const rel of JOBS) {
  const dir = path.join(REPO, rel)
  const pkgPath = path.join(dir, 'package.json')
  const backup = fs.readFileSync(pkgPath, 'utf8')
  const pkg = JSON.parse(backup)
  const remote = npmVersion(pkg.name)
  const published = npmVersions(pkg.name)
  let next
  if (!remote) next = pkg.version === '0.0.0' ? '0.1.0' : pkg.version
  else if (pkg.version === '0.0.0' || pkg.version === remote || cmp(pkg.version, remote) < 0) next = bump(remote)
  else next = pkg.version
  while (published.has(next)) next = bump(next)

  try {
    pkg.version = next
    toPublishForm(dir, pkg)
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
    if (dryRun) {
      run('npm', ['publish', '--dry-run', '--access', 'public'], { cwd: dir })
      results.push('DRY  ' + pkg.name + '@' + next)
    } else {
      run('npm', ['publish', '--access', 'public'], { cwd: dir })
      results.push('OK   ' + pkg.name + '@' + next)
    }
  } catch (e) {
    failed = true
    const err = String(e.stderr || e.message)
    results.push('FAIL ' + pkg.name + '@' + next + ' :: ' + err.split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 300))
  } finally {
    fs.writeFileSync(pkgPath, backup)
  }
}

console.log(results.join('\n'))
if (failed) process.exit(1)
