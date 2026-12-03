#!/usr/bin/env node
/**
 * deploy-railway —— 一条命令把当前提交部署到 Railway（可选清空数据卷从零开始）。
 *
 * 为什么要这份脚本：Railway 上跑的是 Dockerfile 里 `npm install -g @plume-canvas/server@版本`，
 * 而不是仓库源码。只 `railway up` 而版本号没变时，Docker 会复用旧层，线上仍是旧版本。
 * 所以这里先核对 Dockerfile 的 PLUME_VERSION 与服务端包版本一致，再执行部署。
 *
 * 用法（仓库根目录）：
 *   node scripts/deploy-railway.mjs                 普通重新部署（保留数据）
 *   node scripts/deploy-railway.mjs --fresh         删除数据卷、挂新卷、从头部署
 *   node scripts/deploy-railway.mjs --from-source   用 GitHub 最新提交部署（不本地打包上传）
 *   node scripts/deploy-railway.mjs --backup <目录> 清空前把 settings/projects/canvases 备份到本地
 *   node scripts/deploy-railway.mjs --dry-run       只打印将执行的命令
 *
 * 需要先 `railway login` 并在仓库目录执行过 `railway link`（选好项目 / 环境 / 服务）。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const has = (flag) => argv.includes(flag)
const valueOf = (flag) => {
  const i = argv.indexOf(flag)
  return i >= 0 ? argv[i + 1] : undefined
}

const dryRun = has('--dry-run')
const fresh = has('--fresh')
const fromSource = has('--from-source')
const backupDir = valueOf('--backup')
const service = valueOf('--service') ?? 'mini-canvas'

function run(command, args, opts = {}) {
  const shown = [command, ...args].join(' ')
  if (dryRun) {
    console.log('[dry-run] ' + shown)
    return ''
  }
  console.log('→ ' + shown)
  return execFileSync(command, args, {
    cwd: REPO,
    encoding: 'utf8',
    // Windows 上 railway 是 .exe/.cmd，没有 shell 时子进程找不到它
    shell: process.platform === 'win32',
    stdio: opts.capture ? 'pipe' : 'inherit',
  })
}

function runJson(command, args) {
  const out = run(command, args, { capture: true })
  if (dryRun) return undefined
  const text = String(out)
  const start = text.indexOf('{')
  const startArr = text.indexOf('[')
  const at = start < 0 ? startArr : startArr < 0 ? start : Math.min(start, startArr)
  return at < 0 ? undefined : JSON.parse(text.slice(at))
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

// ---------- 1. 版本一致性（以 npm 上的真实版本为准） ----------
const dockerfile = fs.readFileSync(path.join(REPO, 'Dockerfile'), 'utf8')
const dockerVersion = /^ARG PLUME_VERSION=(\S+)$/m.exec(dockerfile)?.[1]
const localVersion = readJson(path.join(REPO, 'apps/server/package.json')).version
if (!dockerVersion) {
  console.error('Dockerfile 里找不到 ARG PLUME_VERSION，无法确认线上会装哪个版本。')
  process.exit(1)
}
let publishedVersion
try {
  /*
   * npm 有时会先把版本放进暂存区：`npm view` 一开始查不到，过一会儿才可安装。
   * 先等它真的可查再部署，否则 Railway 构建会装到 404 的版本。
   */
  publishedVersion = String(
    execFileSync(
      process.execPath,
      [path.join(REPO, 'scripts/wait-npm.mjs'), '--timeout', '240', '@plume-canvas/server@' + dockerVersion],
      { encoding: 'utf8', stdio: 'pipe' },
    ),
  ).includes('[ok]')
    ? dockerVersion
    : ''
} catch {
  publishedVersion = ''
}
if (!dryRun && publishedVersion !== dockerVersion) {
  console.error(
    'Dockerfile 要装的 @plume-canvas/server@' + dockerVersion + ' 在 npm 上不存在。\n' +
    '仓库里的 apps/server 版本是 ' + localVersion + '；先发布服务端包，再把 ARG 改成已发布的版本号。',
  )
  process.exit(1)
}
console.log('将安装：@plume-canvas/server@' + dockerVersion + '（仓库版本 ' + localVersion + '）')
if (localVersion !== dockerVersion) {
  console.warn('提示：仓库 apps/server 版本号与线上不一致，仅影响下次发版计算，不影响本次部署。')
}

// ---------- 2. 确认 Railway 已关联 ----------
let status = ''
try {
  status = run('railway', ['status'], { capture: true })
} catch (err) {
  console.error('railway status 失败：先在仓库目录执行 railway login 和 railway link。')
  console.error(String(err.stderr || err.message).slice(0, 400))
  process.exit(1)
}
if (!dryRun && !/mini-canvas|Project:/i.test(status)) {
  console.error('railway status 没有返回项目信息，先 railway link 选好项目与服务。')
  process.exit(1)
}

// ---------- 3. 可选：备份与清空数据卷 ----------
if (fresh) {
  const listed = runJson('railway', ['volume', 'list', '--json'])
  const volumes = listed?.volumes ?? []
  const mounted = volumes.filter((v) => v.serviceName === service && !v.deletedAt)
  if (mounted.length === 0 && !dryRun) {
    console.error('没找到挂在该服务上的数据卷。')
    process.exit(1)
  }

  if (backupDir && mounted[0]) {
    const target = path.resolve(REPO, backupDir)
    fs.mkdirSync(target, { recursive: true })
    for (const remote of ['/settings.json', '/projects.json', '/canvases']) {
      const name = path.basename(remote)
      try {
        run('railway', [
          'volume', 'files', '--volume', mounted[0].id,
          'download', remote, path.join(target, name), '--overwrite', '--json',
        ])
      } catch (err) {
        console.warn('备份 ' + remote + ' 失败（可能不存在），继续：' + String(err.message).slice(0, 160))
      }
    }
    console.log('数据已备份到 ' + target)
  }

  run('railway', ['down', '--service', service, '--yes'])
  for (const v of mounted) {
    // 必须先解绑再删：服务挂着卷时删卷，新卷会被自动挂回并在启动瞬间写入初始化数据
    try {
      run('railway', ['volume', 'detach', '--volume', v.id, '--yes', '--json'])
    } catch (err) {
      console.warn('解绑旧卷失败（可能已解绑），继续：' + String(err.message).slice(0, 160))
    }
    run('railway', ['volume', 'delete', '--volume', v.id, '--yes', '--json'])
  }
  const created = runJson('railway', ['volume', 'add', '-m', '/data', '--json'])
  if (!dryRun && !created?.id) {
    console.error('新数据卷创建失败。')
    process.exit(1)
  }
  console.log('已挂新卷 ' + (created?.name ?? '(dry-run)') + ' 到 /data')
}

// ---------- 4. 部署 ----------
if (fromSource) {
  run('railway', ['redeploy', '--service', service, '--from-source', '--yes'])
} else {
  /*
   * message 里不要带空格：Windows 走 shell 启动 railway 时，带空格的参数会被拆成两个，
   * railway 把后半段当成本地文件名（实测报 "IO error for operation on 0.1.39"）。
   */
  run('railway', ['up', '--service', service, '--detach', '--message', 'deploy-' + dockerVersion])
}

console.log('\n部署已提交。查看进度：railway logs')
console.log('验证：curl https://<你的域名>/health')
