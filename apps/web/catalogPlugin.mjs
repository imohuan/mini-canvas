/**
 * catalogPlugin —— 开发期（vite dev server）的插件路由托管。
 *
 * 为什么需要它：生产形态下，这三条路由由 cloud-server 提供，画布界面也由它托管 —— 同源、开箱即用：
 *   /plugin-catalog.json   「插件管理」页的清单
 *   /plugin-manifest.json  应用冷启动的**外部插件清单**（可 import 的 ESM 产物，如云端客户端）
 *   /plugins/**            上面两条清单里插件的产物字节
 * 但平时开发是「ui 单独起 dev（:5288）+ 后台在别处或没起」：这时三条路由都没人应答 ——
 * 插件管理页会空着、ui 也没法默认装那些插件；更要命的是**后台客户端（plugin-cloud-client）
 * 装不上**，于是 dev 下画布永远连不到 cloud-server（改了后端接口只能整包重来）。
 *
 * 这个 vite 插件把这三条路由在 dev 里就地实现一次：清单的扫描/计算统一调用
 * @plume-canvas/plugin-catalog（与 cloud-server 的 src/plugins/catalog.ts、src/static.ts 同一套规则），
 * 只在资源字节投递与自带清单来源上保留本地胶水：
 *   - 自带归属读 cloud-server 的 `src/plugins/builtinPlugins.ts`（BUILTIN_PLUGINS），
 *     不依赖插件 package.json 的 plume.builtin；
 *   - 扫 packages/plugins，按形态列清单、发产物字节。
 * 于是 dev（:5288）与生产（:8865）对宿主是同一副面孔。
 *
 * 只在 dev 生效（apply: 'serve'）；vite build 的产物里没有它 —— 生产仍由 cloud-server 提供。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildPluginCatalog,
  buildPluginManifest,
} from '@plume-canvas/plugin-catalog'

const HERE = path.dirname(fileURLToPath(import.meta.url))
/**
 * 自带归属的唯一事实源：cloud-server 的 `src/plugins/builtinPlugins.ts`（BUILTIN_PLUGINS）。
 * dev 清单直接读它并传给共享 builder；读不到（比如脱离仓库单独发布 web 包）时视为没有自带件，
 * 不回退去读插件 package.json 的 plume.builtin（单一归属，不设第二套口径）。
 */
const SERVER_BUILTIN_FILE = path.resolve(HERE, '../server/src/plugins/builtinPlugins.ts')

const ASSET_EXTS = new Set([
  'js', 'mjs', 'cjs', 'css', 'json', 'txt',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'ico', 'bmp',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'mp3', 'mp4', 'webm', 'ogg', 'wav', 'wasm',
])
const SEG_RE = /^[\w.@-]+$/

const MIME = {
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  mp3: 'audio/mpeg', mp4: 'video/mp4', webm: 'video/webm', ogg: 'audio/ogg', wav: 'audio/wav',
  wasm: 'application/wasm',
}
const mimeFor = (f) => MIME[(f.split('.').pop() ?? '').toLowerCase()] ?? 'application/octet-stream'

/** 读项目自带插件目录集合（BUILTIN_PLUGINS 里的 dir）；读不到返回 undefined */
async function readServerBuiltinDirs() {
  try {
    const text = await fs.readFile(SERVER_BUILTIN_FILE, 'utf8')
    const dirs = [...text.matchAll(/\bdir:\s*['"]([^'"]+)['"]/g)].map((m) => m[1])
    return dirs.length ? new Set(dirs) : undefined
  } catch {
    return undefined
  }
}

/** 扫插件目录，生成 /plugin-catalog.json 清单（与 cloud-server 的 buildPluginCatalog 同一实现） */
export async function buildCatalog(pluginsDir) {
  const builtinDirs = await readServerBuiltinDirs()
  return buildPluginCatalog({
    pluginsRoot: pluginsDir,
    builtinDirs: builtinDirs ?? [],
  })
}

/**
 * 解析 /plugins/<pkg>/<相对路径>（嵌套）或 /plugins/<file>（扁平）；挡穿越 + 扩展名白名单。
 *
 * 与 server static.ts 的 resolvePluginAsset 同口径：先按插件目录下原路径找，找不到再回退到
 * dist/ 下的同名文件 —— 既认清单里的 `/plugins/<pkg>/dist/web.js`，也认旧的
 * `/plugins/<pkg>/web.js`（demo-kit e2e 等手写地址仍可用）。
 */
async function resolveAsset(pluginsDir, urlPath) {
  const clean = decodeURIComponent(urlPath.split('?')[0] ?? '')
  const m = clean.match(/^\/plugins\/(.+)$/)
  if (!m) return null
  const segs = m[1].split('/')
  for (const seg of segs) if (!seg || seg === '.' || seg === '..' || !SEG_RE.test(seg)) return null
  const ext = (segs[segs.length - 1].split('.').pop() ?? '').toLowerCase()
  if (!ASSET_EXTS.has(ext)) return null
  const root = pluginsDir.endsWith(path.sep) ? pluginsDir : pluginsDir + path.sep
  const candidates = segs.length === 1
    ? [segs[0]]
    : [[segs[0], ...segs.slice(1)].join('/'), [segs[0], 'dist', ...segs.slice(1)].join('/')]
  for (const rel of candidates) {
    const target = path.resolve(pluginsDir, rel)
    if (!target.startsWith(root)) continue
    try {
      if ((await fs.stat(target)).isFile()) return target
    } catch { /* 试下一个候选 */ }
  }
  // 都不存在时返回第一个合法候选，交给调用方按 404 处理（保持原有错误语义）
  const fallback = path.resolve(pluginsDir, candidates[0])
  return fallback.startsWith(root) ? fallback : null
}

/**
 * 生成「外部插件清单」（/plugin-manifest.json）。
 *
 * 收录口径统一在 @plume-canvas/plugin-catalog 的 buildPluginManifest：
 * 只收能按 URL import 的 ESM 产物；冷启动自带件不进（显式 installable 的 cloud-client 例外）。
 */
export async function buildManifest(pluginsDir) {
  const builtinDirs = await readServerBuiltinDirs()
  return buildPluginManifest({
    pluginsRoot: pluginsDir,
    builtinDirs: builtinDirs ?? [],
  })
}

export function catalogPlugin(options = {}) {
  const pluginsDir = path.resolve(options.pluginsDir ?? 'packages/plugins')
  return {
    name: '@plume-canvas/plugin-catalog',
    apply: 'serve', // 只在 dev server 生效
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '/'
        const routePath = url.split('?')[0]
        // 应用冷启动的外部插件清单（ESM 产物）。少这条，dev 下云端客户端（plugin-cloud-client）
        // 永远装不上 —— 请求会回落到 index.html，宿主拿到 HTML 当 JSON 解析失败 → 空清单。
        if (routePath === '/plugin-manifest.json') {
          buildManifest(pluginsDir).then((plugins) => {
            res.setHeader('content-type', 'application/json; charset=utf-8')
            res.setHeader('cache-control', 'no-cache')
            res.end(JSON.stringify({ plugins }))
          }).catch(next)
          return
        }
        if (routePath === '/plugin-catalog.json') {
          buildCatalog(pluginsDir).then((c) => {
            res.setHeader('content-type', 'application/json; charset=utf-8')
            res.setHeader('cache-control', 'no-cache')
            res.end(JSON.stringify(c))
          }).catch(next)
          return
        }
        if (url.startsWith('/plugins/')) {
          resolveAsset(pluginsDir, url).then((target) => {
            if (!target) { res.statusCode = 400; res.end('bad plugin path'); return }
            return fs.readFile(target).then((bytes) => {
              res.setHeader('content-type', mimeFor(target))
              res.setHeader('cache-control', 'no-cache')
              res.end(bytes)
            }).catch(() => { res.statusCode = 404; res.end('plugin file not found') })
          }).catch(next)
          return
        }
        next()
      })
    },
  }
}
