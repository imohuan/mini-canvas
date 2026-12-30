/**
 * 守卫：图片 / 视频插件不再各自维护重复的缩略图纯逻辑。
 *
 * 哈希（hash32 / sourceKeyOf）、装框（fitIntoBox / fitFrameIntoBox）必须来自
 * @plume-canvas/media-thumb；插件里只允许薄包装 / 再导出，不允许再定义同名函数。
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGINS_ROOT = resolve(HERE, '../../../../plugins')
const SOURCE_DIRS = ['plugin-node-image/src', 'plugin-node-video/src']
const DUPLICATE_DEFINITION = /\bfunction\s+(hash32|sourceKeyOf|fitIntoBox|fitFrameIntoBox)\s*\(/

function collectTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules' || entry.name === 'dist') continue
      out.push(...collectTsFiles(full))
    } else if (entry.name.endsWith('.ts')) {
      out.push(full)
    }
  }
  return out
}

describe('插件里不再重复定义缩略图纯逻辑', () => {
  for (const rel of SOURCE_DIRS) {
    it(`${rel} 不自行定义 hash32 / sourceKeyOf / fitIntoBox / fitFrameIntoBox`, () => {
      const offenders = collectTsFiles(join(PLUGINS_ROOT, rel))
        .filter((file) => DUPLICATE_DEFINITION.test(readFileSync(file, 'utf8')))
        .map((file) => file.slice(PLUGINS_ROOT.length + 1).replace(/\\/g, '/'))
      expect(offenders).toEqual([])
    })
  }
})
