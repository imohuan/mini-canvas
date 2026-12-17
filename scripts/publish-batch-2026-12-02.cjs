/**
 * publish-batch-2026-12-02 —— 批量发布这一批改动包（含依赖它们的 web/server）。
 *
 * 口径与 publish-patch-2026-12-02.cjs / publish-all-real.cjs 一致：
 * - 版本号：取 npm 最新版 +1 patch；本地版本更高就用本地；已存在就继续 +1。
 * - 插件包：main/exports/plume.web.entry 指向 dist 里真实存在的前端产物，
 *   删掉所有 @plume-canvas/* 依赖（产物已内联，运行期靠宿主全局）。
 * - 引擎 / libs：保留依赖，把 workspace:* 换成具体版本号。
 * - apps/web：main -> ./dist/index.html，exports -> ./dist/。
 * - apps/server：确认 dist/cli.js 存在后再发。
 * - 每个包 finally 还原 package.json 原文；单个失败不影响后续，最后 exit 1。
 *
 * 只发**真有代码改动**的包。kernel / vue-render / plugin-sdk / plugin-align-arrange /
 * plugin-align-guide / plugin-canvas-export 这次只有版本号变化（与线上一致），不发。
 *
 * 用法：
 *   node scripts/publish-batch-2026-12-02.cjs --dry-run
 *   node scripts/publish-batch-2026-12-02.cjs
 */
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const REPO = path.resolve(__dirname, '..')
const dryRun = process.argv.includes('--dry-run')
const onlyArg = process.argv.indexOf('--only')
const only = onlyArg > -1 ? process.argv[onlyArg + 1] : undefined
/** --exact：--only 按完整相对路径精确匹配（默认按子串，plugin-node-image 会连带 -compare） */
const exact = process.argv.includes('--exact')
/** --pin <name>@<version>：强制某个批外依赖用指定版本（修版本时用） */
const pins = new Map()
for (let i = 0; i < process.argv.length; i++) {
  if (process.argv[i] !== '--pin') continue
  const spec = String(process.argv[i + 1] || '')
  const at = spec.lastIndexOf('@')
  if (at > 0) pins.set(spec.slice(0, at), spec.slice(at + 1))
}

const ALL_JOBS = [
  // 引擎 / libs 先发，后面依赖它们的版本号才有意义
  { rel: 'packages/engine/vue-render', kind: 'lib' },
  { rel: 'packages/engine/canvas-data', kind: 'lib' },
  { rel: 'packages/engine/canvas-render', kind: 'lib' },
  { rel: 'packages/libs/ui-kit', kind: 'lib' },
  // 插件
  { rel: 'packages/plugins/plugin-theme-components', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-shortcut-manager', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-agent', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-bottom-bar', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-clipboard', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-context-menu', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-cloud-client', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-cursor-effect', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-demo-kit', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-file-drop', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-image-grid-split', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-manager', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-node-3d-preview', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-auto-layout', kind: 'plugin' },
  /*
   * 对齐排列（2026-12-17 加入）：Ctrl+方向键的紧凑排列住在这里。
   * 它在 npm 上早就有 0.1.0（用户从市场装的），却因为 package.json 写了 private
   * 一直没进发布清单 —— 结果用户装的永远是旧版，改了也到不了用户手上。
   */
  { rel: 'packages/plugins/plugin-align-arrange', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-node-audio', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-node-find', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-node-image', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-node-image-compare', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-node-rotate', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-node-ui', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-node-video', kind: 'plugin' },
  // 新插件（2026-12-03）：音频分轨 / 视频翻译，首次发布
  { rel: 'packages/plugins/plugin-seed-audio-tools', kind: 'plugin' },
  { rel: 'packages/plugins/plugin-style-library', kind: 'plugin' },
  /*
   * 主题画布外观（2026-12-04 加入）：它以前只随 web 产物走，线上却是从 npm 装成独立插件的
   * —— 结果就是"节点加载态"明明是主题插件的代码，发版时却没人发它，线上永远停在旧版。
   */
  { rel: 'packages/plugins/plugin-theme-canvas', kind: 'plugin' },
  // 应用
  { rel: 'apps/web', kind: 'web' },
  { rel: 'apps/server', kind: 'server' },
]

const JOBS = only
  ? ALL_JOBS.filter((j) => (exact ? j.rel === only : j.rel.includes(only) || j.kind === only))
  : ALL_JOBS

const run = (cmd, args, opts = {}) => {
  if (process.platform === 'win32' && cmd === 'npm') {
    const npmCli = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
    return execFileSync(process.execPath, [npmCli, ...args], { encoding: 'utf8', shell: false, stdio: 'pipe', ...opts })
  }
  return execFileSync(cmd, args, { encoding: 'utf8', shell: false, stdio: 'pipe', ...opts })
}

const versionCache = new Map()

function npmVersions(name) {
  if (versionCache.has(name)) return versionCache.get(name)
  let set = new Set()
  try {
    const out = run('npm', ['view', name, 'versions', '--json']).trim()
    const arr = JSON.parse(out)
    set = new Set(Array.isArray(arr) ? arr : [arr])
  } catch {
    set = new Set()
  }
  versionCache.set(name, set)
  return set
}

function npmLatest(name) {
  const all = [...npmVersions(name)]
  if (all.length === 0) return null
  return all.sort(cmp).at(-1)
}

/**
 * 线上**稳定版**（最新正式版）：忽略 prerelease（如 npm 账号暂存时的 `0.0.0-stage`）。
 *
 * 为什么需要（用户 2026-12-03 发现）：新插件第一次发布前，registry 里只有一个占位
 * `0.0.0-stage`；直接拿它当依赖版本会把依赖写成一个不存在的版本。
 */
function npmStable(name) {
  const stable = [...npmVersions(name)]
    .filter((v) => /^[0-9]+\.[0-9]+\.[0-9]+$/.test(String(v)))
    .sort(cmp)
  return stable.length > 0 ? stable.at(-1) : null
}

function cmp(a, b) {
  const pa = String(a).split('-')[0].split('.').map(Number)
  const pb = String(b).split('-')[0].split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const x = Number.isFinite(pa[i]) ? pa[i] : 0
    const y = Number.isFinite(pb[i]) ? pb[i] : 0
    if (x !== y) return x - y
  }
  return 0
}

function bump(v) {
  const [a, b, c] = String(v).split('-')[0].split('.').map(Number)
  return a + '.' + b + '.' + ((Number.isFinite(c) ? c : 0) + 1)
}

function nextVersion(pkg) {
  const remote = npmLatest(pkg.name)
  const published = npmVersions(pkg.name)
  let next
  if (!remote) next = pkg.version === '0.0.0' ? '0.1.0' : pkg.version
  else if (pkg.version === '0.0.0' || pkg.version === remote || cmp(pkg.version, remote) < 0) next = bump(remote)
  else next = pkg.version
  while (published.has(next)) next = bump(next)
  return next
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

const DEP_SECTIONS = ['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies']

/** 这个包在发布时该用的版本号（批内包用计划版本，批外用 npm 最新） */
function depVersion(name, planned) {
  if (planned.has(name)) return planned.get(name)
  if (pins.has(name)) return pins.get(name)
  const latest = npmStable(name)
  if (latest) return latest
  // 从未正式发布过：registry 只有占位 prerelease 时，绝不把它写进依赖
  if ([...npmVersions(name)].length === 0) return '0.1.0'
  throw new Error('找不到依赖 ' + name + ' 的线上版本')
}

function toPublishForm(dir, pkg, kind, planned) {
  delete pkg.private
  pkg.publishConfig = { ...(pkg.publishConfig || {}), access: 'public' }

  if (kind === 'plugin') {
    const web = realWebEntry(dir, pkg)
    if (!web) throw new Error(path.basename(dir) + ' 没有前端产物')
    pkg.main = './' + web
    pkg.exports = { '.': './' + web }
    pkg.plume = { ...(pkg.plume || {}), web: { ...((pkg.plume || {}).web || {}), entry: web } }
    // types 指 src/index.ts，而包里只发 dist —— 删掉，避免指向不存在的文件
    if (pkg.types && /\/src\//.test(pkg.types)) delete pkg.types
    // 没声明 files 的插件会连 src / 构建脚本一起发出去，只留 dist
    if (!pkg.files) pkg.files = ['dist']
    for (const section of DEP_SECTIONS) {
      const deps = pkg[section]
      if (!deps) continue
      for (const name of Object.keys(deps)) {
        const v = String(deps[name])
        // 插件产物把内核 API 内联了，运行期靠宿主全局；内部依赖一律不能留
        if (name.startsWith('@plume-canvas/') || v.startsWith('workspace:')) delete deps[name]
      }
      if (Object.keys(deps).length === 0) delete pkg[section]
    }
    return pkg
  }

  if (kind === 'lib') {
    /*
     * 引擎 / libs 靠 publishConfig 覆盖入口（main/module/types/exports 指 dist）。
     * 这套覆盖只有 **pnpm publish** 会应用，npm publish 会原样发出去 ——
     * 结果包里的 main 指向 src/index.ts，而 files 只有 dist，安装后直接坏掉。
     * 所以这里把覆盖项手动摊到顶层（等价于 pnpm publish 的行为）。
     */
    const override = pkg.publishConfig || {}
    for (const key of ['main', 'module', 'types', 'exports', 'browser', 'unpkg']) {
      if (override[key] !== undefined) pkg[key] = override[key]
    }
    for (const section of ['dependencies', 'peerDependencies']) {
      const deps = pkg[section]
      if (!deps) continue
      for (const name of Object.keys(deps)) {
        if (String(deps[name]).startsWith('workspace:')) deps[name] = depVersion(name, planned)
      }
    }
    return pkg
  }

  if (kind === 'web') {
    pkg.main = './dist/index.html'
    pkg.exports = { '.': './dist/' }
    // 发布形态只带 dist 静态产物，源码路径的 types 指向 src/ 会指向不存在的文件
    delete pkg.types
    // workspace:* 不合法，dependencies / peerDependencies 都换成实际发布的版本号
    for (const section of ['dependencies', 'peerDependencies']) {
      const deps = pkg[section]
      if (!deps) continue
      for (const name of Object.keys(deps)) {
        if (String(deps[name]).startsWith('workspace:')) deps[name] = depVersion(name, planned)
      }
    }
    return pkg
  }

  // server：dist 与 bin 保持原样，只确认产物在
  if (!fs.existsSync(path.join(dir, 'dist/cli.js'))) throw new Error('dist/cli.js 不存在，先跑 pnpm -C apps/server bundle')
  return pkg
}

// ---------- 1. 先算好每个包的版本（依赖改写要用） ----------
const planned = new Map()
for (const job of JOBS) {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, job.rel, 'package.json'), 'utf8'))
  job.name = pkg.name
  job.next = nextVersion(pkg)
  planned.set(pkg.name, job.next)
}

console.log('计划发布：')
for (const job of JOBS) console.log('  ' + job.name + ' -> ' + job.next)
console.log('')

// --inspect：只打印发布形态的 package.json，不发也不写盘
if (process.argv.includes('--inspect')) {
  for (const job of JOBS) {
    const dir = path.join(REPO, job.rel)
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    pkg.version = job.next
    toPublishForm(dir, pkg, job.kind, planned)
    console.log('### ' + job.rel)
    console.log(JSON.stringify(pkg, null, 1))
  }
  process.exit(0)
}

// ---------- 2. 逐个发，finally 还原 ----------
const results = []
let failed = false

for (const job of JOBS) {
  const dir = path.join(REPO, job.rel)
  const pkgPath = path.join(dir, 'package.json')
  const backup = fs.readFileSync(pkgPath, 'utf8')
  let next = job.next
  let attempt = 0

  while (true) {
    attempt++
    try {
      const pkg = JSON.parse(backup)
      pkg.version = next
      toPublishForm(dir, pkg, job.kind, planned)
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
      /*
       * 必须带 --tag latest（用户 2026-12-03 发现）：没有它，npm 第一次发某个包时
       * 只写版本号、不写 latest 指针；之后各包再发又各自把 latest 指回新版本，
       * 只有第一次发的那个包永远停在旧版本。显式指定就能保证每个包都更新 latest。
       */
      const args = ['publish', '--access', 'public', '--tag', 'latest']
      if (dryRun) args.push('--dry-run')
      run('npm', args, { cwd: dir })
      results.push((dryRun ? 'DRY  ' : 'OK   ') + pkg.name + '@' + next)
      console.log('[ok] ' + pkg.name + '@' + next)
      break
    } catch (e) {
      const err = String(e.stderr || e.message)
      const conflict = /cannot publish over|previously published|EPUBLISHCONFLICT|already exists/i.test(err)
      if (conflict && attempt < 3) {
        console.log('[retry] ' + job.name + '@' + next + ' 版本已存在，继续 +1')
        next = bump(next)
        planned.set(job.name, next)
        continue
      }
      failed = true
      const tail = err.split('\n').filter(Boolean).slice(-4).join(' ').slice(0, 400)
      results.push('FAIL ' + job.name + '@' + next + ' :: ' + tail)
      console.log('[FAIL] ' + job.name + '@' + next + ' :: ' + tail)
      break
    } finally {
      fs.writeFileSync(pkgPath, backup)
    }
  }
}

console.log('\n===== 汇总 =====')
console.log(results.join('\n'))
if (failed) process.exit(1)
