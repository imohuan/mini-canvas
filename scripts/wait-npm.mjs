#!/usr/bin/env node
/**
 * wait-npm —— 等 npm 上的指定版本真正可安装后再继续（发版脚本用）。
 *
 * 为什么需要：npm 对部分账号会在服务端暂存一段时间，`npm publish` 返回成功、
 * 但 `npm view 包@版本` 还会 404（用户 2026-12-03 发版时连续踩到）。
 * 部署前先等它可查，机器上的判断才和用户装到的东西一致。
 *
 * 用法：
 *   node scripts/wait-npm.mjs @plume-canvas/web@0.1.13 @plume-canvas/server@0.1.33
 *   node scripts/wait-npm.mjs --timeout 300 package@version
 */
import { execFileSync } from 'node:child_process'

const args = process.argv.slice(2)
const tIndex = args.indexOf('--timeout')
const timeoutSec = tIndex >= 0 ? Number(args[tIndex + 1]) || 300 : 300
const specs = args.filter((a, i) => a !== '--timeout' && i !== tIndex + 1)
if (specs.length === 0) {
  console.error('用法：node scripts/wait-npm.mjs [--timeout 秒] 包@版本 [...]')
  process.exit(2)
}

function available(spec) {
  try {
    const out = execFileSync('npm', ['view', spec, 'version', '--prefer-online'], {
      encoding: 'utf8',
      stdio: 'pipe',
      shell: process.platform === 'win32',
    })
    return out.trim().length > 0
  } catch {
    return false
  }
}

const deadline = Date.now() + timeoutSec * 1000
const pending = new Set(specs)
while (pending.size > 0 && Date.now() < deadline) {
  for (const spec of [...pending]) {
    if (available(spec)) {
      console.log('[ok] ' + spec)
      pending.delete(spec)
    }
  }
  if (pending.size === 0) break
  await new Promise((r) => setTimeout(r, 5000))
}

if (pending.size > 0) {
  console.error('超时仍不可安装：' + [...pending].join(', '))
  process.exit(1)
}
