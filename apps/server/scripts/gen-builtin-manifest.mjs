/**
 * gen-builtin-manifest —— 从 BUILTIN_PLUGINS 生成 dist/builtin-manifest.json。
 *
 * 发布体系 Task 1：server 包发布时不含插件代码，
 * 内置清单必须随包分发（启动初始化据此自动装插件）。
 * 版本统一写 "latest"（用户口径 2026-11-20：自带插件永远跟最新）。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
/** 插件目录（仓库根下的 packages/plugins）——SERVER_ROOT 是 apps/server */
const PLUGINS_ROOT = path.resolve(SERVER_ROOT, "../../packages/plugins")

// 从 TS 源提取 BUILTIN_PLUGINS 的 dir 字段（避免引入 TS 运行时依赖）。
// 正则锚定单行对象字面量 { dir: "...", ... }，与 builtinPlugins.ts 的现有格式对齐。
const src = await readFile(path.join(SERVER_ROOT, "src/plugins/builtinPlugins.ts"), "utf8")
const dirs = [...src.matchAll(/\{\s*dir:\s*['\"]([^'\"]+)['\"]/g)].map((m) => m[1])
if (dirs.length === 0) {
  console.error("gen-builtin-manifest: 没有从 builtinPlugins.ts 提取到任何插件目录，中止")
  process.exit(1)
}


// 键用**真实 npm 包名**（bootstrap 拿它直接 packument）——从每个插件自己的 package.json 读，
// 不按目录名拼：目录名 ≠ 包名时，拼出来的名字查不到包，首启自动安装会静默失败（2026-12-03 复查）。
const manifestPlugins = {}
for (const d of dirs) {
  let name = "@plume-canvas/" + d
  try {
    const pkg = JSON.parse(await readFile(path.join(PLUGINS_ROOT, d, "package.json"), "utf8"))
    if (typeof pkg.name === "string" && pkg.name) name = pkg.name
  } catch { /* 读不到就用约定名，与前面行为一致 */ }
  manifestPlugins[name] = "latest"
}
const manifest = { plugins: manifestPlugins }

// 写到包根（package.json files 里列的就是这个位置；发布包自带，dev 下 gen 一次即可）
const out = path.join(SERVER_ROOT, "builtin-manifest.json")
await writeFile(out, JSON.stringify(manifest, null, 2) + "\n")
console.log(`[ ok ] builtin-manifest.json（${dirs.length} 个内置插件）→ 包根`)
