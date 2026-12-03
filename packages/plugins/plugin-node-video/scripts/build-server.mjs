/**
 * build-server —— 把 server/plugin-video-crop.js 打成**单文件** dist/server.js。
 *
 * 为什么要这一步（而不是继续手工 cp 源码副本）：
 * 后台插件走 /api/server-plugins/install 安装，而那条路由只认
 * /plugin-catalog.json 里给的**可信 sha256**，清单里的 hash 来自 <包>/dist/server.js。
 * 没有 dist/server.js，清单里就没有 server 段 → 装不上（会报「未列入清单」）。
 *
 * 为什么单文件、且零 external：cloud-server 的外挂加载器用
 * import(data:text/javascript) 加载，data: URL 里解析不了裸模块名。
 * 本插件只用 node: 内置模块，esbuild 会自动按平台处理。
 */
import { build } from 'esbuild'
import { promises as fs } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

await build({
  entryPoints: [path.join(PKG, 'server/plugin-video-crop.js')],
  outfile: path.join(PKG, 'dist/server.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  sourcemap: false,
  logLevel: 'info',
})

console.log('[plugin-node-video] dist/server.js 完成')

/*
 * 同步 package.json 的 plume.server.entry。
 *
 * 为什么放在构建里：清单只在 plume.server.entry 与前端入口不同时才把插件认成「有后台半」。
 * 之前漏了这个字段，dist/server.js 明明打出来了，发布包却仍被判成纯前端，线上也就没有
 * /api/video-crop（用户 2026-12-03 发现裁剪点下去没反应）。构建时顺手写回，源码与产物不会再分叉。
 */
const pkgPath = path.join(PKG, 'package.json')
const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8'))
pkg.plume = pkg.plume ?? {}
pkg.plume.server = { ...(pkg.plume.server ?? {}), entry: 'dist/server.js' }
await fs.writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
console.log('[plugin-node-video] package.json 已声明 plume.server.entry')
