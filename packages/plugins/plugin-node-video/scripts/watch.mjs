import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const templatePath = fileURLToPath(new URL('../../plugin-bottom-bar/scripts/watch.mjs', import.meta.url))
const runtimePath = join(import.meta.dirname, 'watch.runtime.mjs')
const source = await readFile(templatePath, 'utf8')
const patched = source.replace(
  'const PKG_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))',
  'const PKG_ROOT = fileURLToPath(new URL(\'../\', import.meta.url))',
)
await writeFile(runtimePath, patched)
await import(new URL('./watch.runtime.mjs', import.meta.url).href)
