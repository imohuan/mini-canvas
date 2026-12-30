/**
 * 把 dist 里 .d.ts 的相对 .ts 导入改写成 .js。
 *
 * 源码用了 allowImportingTsExtensions（相对导入带 .ts 后缀），vue-tsc 生成的声明
 * 会原样保留 './types.ts'。发布包只带 dist，消费者读到的声明指向不存在的 .ts
 * 路径；TS 惯例是写成 './types.js'，类型解析会落到同名 .d.ts。
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = fileURLToPath(new URL('../dist', import.meta.url))
const RELATIVE_TS_SPECIFIER = /(['"])(\.{1,2}\/[^'"]*)\.ts\1/g

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

let changed = 0
for (const file of walk(dist)) {
  const before = readFileSync(file, 'utf8')
  const after = before.replace(RELATIVE_TS_SPECIFIER, '$1$2.js$1')
  if (after !== before) {
    writeFileSync(file, after, 'utf8')
    changed++
  }
}
console.log(`fix-dts-imports: ${changed} 个声明文件已改写`)
