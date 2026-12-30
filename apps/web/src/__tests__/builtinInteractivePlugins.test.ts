/**
 * 「6 个基础交互插件作为自带件」的守卫。
 *
 * 用户口径（2026-10-12）：「把这几个插件作为自带插件：① 复制粘贴 ② 右键菜单 ③ 文件拖入分组
 * ④ 多选 ⑤ 连线切割」（「文件拖入分组」对应「文件拖入」与「分组」两个插件，故共 6 个）。
 *
 * 「自带」归属的唯一事实源是 server 的 BUILTIN_PLUGINS（builtinPlugins.ts），
 * 插件 package.json 不再声明 plume.builtin：
 * 1. 这 6 个目录必须在 BUILTIN_PLUGINS 清单里，且包元数据不再写 builtin / installable；
 *    installable 会让插件在「本地清单」页也出现，同一插件两个身份。
 * 2. dev 的 DEV_CANVAS_PLUGINS 静态装配它 —— 光在清单里而不装配，面板里显示「已装」但画布上
 *    其实没有这个能力（复制粘贴按了没反应），属于最难查的一类假绿灯。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { DEV_APP_PLUGINS, DEV_CANVAS_PLUGINS } from '../dev-plugins'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGINS_DIR = path.resolve(HERE, '../../../../packages/plugins')
const SERVER_BUILTIN_FILE = path.resolve(HERE, '../../../../apps/server/src/plugins/builtinPlugins.ts')

/** 直属 server BUILTIN_PLUGINS 的目录名列表 */
function readServerBuiltinDirs(): string[] {
  const text = readFileSync(SERVER_BUILTIN_FILE, 'utf-8')
  return [...text.matchAll(/\bdir:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!)
}

/** 目录名 → 该插件在画布里的运行名（= 源码 export 的 name = package.json 的 pluginName） */
const BUILTIN_INTERACTIVE = {
  'plugin-clipboard': 'clipboard',
  'plugin-context-menu': 'context-menu',
  'plugin-file-drop': 'file-drop',
  'plugin-group': 'group',
  'plugin-multi-select': 'multi-select',
  'plugin-edge-cutting': 'edge-cutting',
} as const

interface Plume {
  pluginName?: string
  builtin?: boolean
  installable?: boolean
  defaultInstalled?: boolean
}

function plumeOf(dir: string): Plume {
  const pkg = JSON.parse(readFileSync(path.join(PLUGINS_DIR, dir, 'package.json'), 'utf8')) as {
    plume?: Plume
  }
  return pkg.plume ?? {}
}

describe('6 个基础交互插件 = 自带件', () => {
  it('每个包都在 server BUILTIN_PLUGINS 里；包元数据不再写 builtin、不声明 installable', () => {
    const builtinDirs = new Set(readServerBuiltinDirs())
    for (const [dir, pluginName] of Object.entries(BUILTIN_INTERACTIVE)) {
      expect(builtinDirs.has(dir), dir + ' 应在 server BUILTIN_PLUGINS 清单里').toBe(true)
      const mc = plumeOf(dir)
      expect(mc.builtin, dir + ' 不应再声明 plume.builtin（归属只看 BUILTIN_PLUGINS）').toBeUndefined()
      // installable 与自带身份互斥：同时声明会让插件在"自带"与"本地清单"两页各出现一次
      expect(mc.installable, dir + ' 不该再声明 plume.installable').toBeUndefined()
      // pluginName 是面板「已装」判定与内核索引用的名字，两处对不上就会显示未装
      expect(mc.pluginName, dir + ' 的 pluginName 应为 ' + pluginName).toBe(pluginName)
    }
  })

  it('每个包都在 dev 冷启动清单里（应用级或画布级；声明 builtin 却不装配 = 假绿灯）', () => {
    // 分层后清单拆成两份：应用级常驻（DEV_APP_PLUGINS）与进入画布才装的（DEV_CANVAS_PLUGINS）。
    // 这两份合起来才是"自带件全都在"。
    const names = new Set(
      [...DEV_APP_PLUGINS, ...DEV_CANVAS_PLUGINS].map((p) => (p as { name?: string }).name),
    )
    for (const [dir, pluginName] of Object.entries(BUILTIN_INTERACTIVE)) {
      expect(names.has(pluginName), dir + '（' + pluginName + '）不在冷启动清单里').toBe(true)
    }
  })

  it('反向：冷启动清单里不该混进仍声明 installable 的插件（否则同一插件两个身份）', () => {
    // 判据：清单里每个插件只要能在插件目录里找到同名包，那它就必须**不是** installable。
    // 覆盖的是"清单里加了、包声明忘了从 installable 改成 builtin"这种反向漂移。
    // 显式标成 Map<string, string>：不写的话键会被推断成 BUILTIN_INTERACTIVE 那些字面量的联合，
    // 后面用清单里的任意字符串去 get，tsc 就会拦（拦得住，但不该拦在这）。
    const byPluginName = new Map<string, string>(
      Object.entries(BUILTIN_INTERACTIVE).map(([dir, name]) => [name, dir]),
    )
    for (const plugin of [...DEV_APP_PLUGINS, ...DEV_CANVAS_PLUGINS]) {
      const name = (plugin as { name?: string }).name
      const dir = name ? byPluginName.get(name) : undefined
      if (!dir) continue
      expect(plumeOf(dir).installable, dir + ' 仍在冷启动清单里，不该声明 installable').toBeUndefined()
    }
  })
})
