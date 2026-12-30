/**
 * 成品出口契约测试 —— 锁住"包根声明指向的东西真实存在且公开面是设计好的那几样"。
 *
 * 为什么值得单开一条：本包此前的 bug 正是"`package.json` 的 `main`/`types` 都指 `./src/index.ts`，
 * 而那个文件不存在"—— 安装方 `import '@plume-canvas/web'` 会直接报模块找不到，
 * 但仓库内没有任何测试会红（没人从包根 import 自己）。这类"声明与实体脱节"的错，
 * 只能靠"读 package.json 再核对文件"来拦，功能测试永远碰不到。
 *
 * 同时钉住装配清单的可替换性：清单必须给出且自洽（无重名、含必备的基础件），
 * 这样"换一套插件组合只改清单、不改组件"这句话才有底线保障。
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { APP_PLUGINS, SAMPLE_TEXT, createDefaultStorageAdapter, seedDefaultCanvas } from '../assembly'
import { DEV_APP_PLUGINS, DEV_CANVAS_PLUGINS } from '../dev-plugins'
import { canvasRenderPlugin } from '@plume-canvas/canvas-render'
import * as entry from '../index'

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const pkg = JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf-8')) as {
  main: string
  types: string
  exports: Record<string, Record<string, string> | string>
}

describe('@plume-canvas/web 出口契约', () => {
  it('package.json 的 main / types / exports 指向的文件真实存在', () => {
    // 曾经的 bug：三者都指 ./src/index.ts，而该文件不存在 → 安装方 import 直接失败
    expect(existsSync(path.resolve(PKG_ROOT, pkg.main)), `main 指向的文件不存在: ${pkg.main}`).toBe(true)
    expect(existsSync(path.resolve(PKG_ROOT, pkg.types)), `types 指向的文件不存在: ${pkg.types}`).toBe(true)
    const root = pkg.exports['.'] as Record<string, string>
    expect(existsSync(path.resolve(PKG_ROOT, root.types))).toBe(true)
    expect(existsSync(path.resolve(PKG_ROOT, root.default))).toBe(true)
  })

  it('入口导出成品应用与装配决定（安装方拿得到的东西就是这几样）', () => {
    expect(entry.CanvasApp).toBeTruthy() // 应用本体（= App.vue）
    expect(typeof entry.mountCanvasApp).toBe('function') // 一行挂载
    expect(entry.APP_PLUGINS).toBe(APP_PLUGINS) // 装配清单同源
    // 兼容导出恒为空：真实清单由 resolveAppPlugins() 按环境给出
    expect(APP_PLUGINS).toEqual([])
    expect(entry.seedDefaultCanvas).toBe(seedDefaultCanvas)
    expect(typeof entry.createDefaultStorageAdapter).toBe('function')
  })

  it('库入口与应用入口各有明确注释，路径与 index.html 一致', () => {
    const lib = readFileSync(path.join(PKG_ROOT, 'src/index.ts'), 'utf8')
    const app = readFileSync(path.join(PKG_ROOT, 'src/main.ts'), 'utf8')
    expect(lib).toContain('库入口')
    expect(lib).toContain('main.ts')
    expect(app).toContain('应用入口')
    expect(app).toContain('src/index.ts')
    // 浏览器真正加载的是 main.ts；package.json 的 main/types 指库入口。
    const html = readFileSync(path.join(PKG_ROOT, 'index.html'), 'utf8')
    expect(html).toContain('/src/main.ts')
    expect(pkg.main).toBe('./src/index.ts')
  })

  it('装配清单自洽：插件数、无重名、含画布基础件', () => {
    // 2026-10-03：批量把插件改为经「插件管理」从云服务清单安装（默认已装），不再冷启动：
    //   image-compare / tool-image-generation / tool-text-generation / web2api-tools +
    //   align-guide / auto-layout / align-arrange / canvas-export / node-find / mini-map。
    // 2026-10-12：用户要求把 6 个「基础交互」插件改回**自带**（冷启动装配、面板只读展示）：
    //   clipboard / context-menu / file-drop / group / multi-select / edge-cutting。
    // 冷启动 = 画布骨架（主题皮 / 设置面板 / 下拉）+ 底栏 + 这 6 个交互件 + 节点类型
    //          + Agent + 插件管理本身。
    // 主题色配置**不在清单里**了：色板已上移进渲染层（canvas-render 的 themePalette），
    // 由宿主 createPlumeHost 直接声明与落值，任一宿主都自带。
    // 不装完整 shortcut-manager：成品 UI 自带快捷键帮助（DockArea 按钮 + ModalsArea 浮层），
    // 插件版 Ctrl+/ 帮助面板与之重复；只装 shortcut-settings，提供设置页里的重映射配置。
    // 假后台插件（旧 plugin-mock-task-backend）已删：测试用的假动作不该以插件形式
    // 混进成品清单 —— 需要假后台的浏览器回归在测试里现场注册一条 e2e 动作。
    // +1：ui-dropdown（全局下拉注册件，order -1 顶替主题默认件）。
    // +1：ui-hot-reload（设置面板「热重载」分类：登记链接，产物变了自动重装）。
    // 「收藏到资产库」不再占清单名额：它由 App.vue 在画布会话绑定时注册（dev 与 build 同一条路），
    // 以前只在 dev 清单里，build 版右键菜单里就整条消失（用户 2026-11-15 报的现象）。
    // 注：「引用标签被点了」走的是**系统事件**（agent:ref-click），没有对应的插件/服务 ——
    //     监听与浮层都在 AssetUiSlot（挂在 CanvasHost #ui 槽里），故不占清单名额。
    // +1（2026-10-12）：node-ui（AI 可视化节点：声明输入参数 → AI 生成 HTML 在节点里渲染）。
    // -1（2026-10-14）：theme-gallery（组件展厅）移出冷启动清单 —— 用户要求它"不该自带、要自己装"，
    //   改由「插件管理」从云服务清单装卸（见 assembly.ts 对应注释）。
    // +2（2026-10-29）：node-rotate（图片节点的「旋转与镜像」模式：顶栏入口 + 功能模式）
    //   与 image-grid-split（宫格切分：顶栏入口 + 底栏切分面板）。
    // -1（2026-11-01）：demo-ui-slots（原 ui-demo）移出冷启动清单。
    //   它是**开发演示**，不该混进真实产品；改由「设置 → 插件」从清单安装。
    // -1（2026-11-02）：ui-dropdown 注册层退场 —— 下拉统一直接用 shadcn 组件，
    // 不再需要「成品应用顶替主题默认件」的注册插件。
    // -1（2026-11-04）：ui-settings-panel 退场 —— 成品应用那套设置面板已并入默认主题插件，
    // 面板只剩一份，不再需要「order -1 顶替默认皮」的换皮插件。
    // 分层后：应用级常驻清单 + 画布级清单，两份合起来才是全部自带件。
    // 应用级只留与画布无关的（主题组件/设置/插件管理/Agent/热重载/资产入口）。
    // 主题已拆成 theme-components（应用级）与 theme-canvas（画布级）。
    // +1（2026-11-05）：canvas-render（渲染层基础设施：标准能力包注册）。
    // 它必须排在业务插件之前：业务插件启动时按名取能力，缺了就得等下一次唤醒。
    expect(DEV_APP_PLUGINS).toHaveLength(8)
    expect(DEV_CANVAS_PLUGINS.length).toBeGreaterThan(10)
    // +2（2026-11-13）：mini-map / auto-layout 收进自带件 —— 状态栏「切换小地图」
    // 与「整理画布」是外壳自己的按钮，插件缺席时按钮只剩图标变化，点了画布毫无反应。
    // +1（2026-12-17）：align-arrange 进 dev 静态清单 —— 发布版它仍是从市场装的可装卸件，
    // dev 下直接读源码才能改完立刻热更、并在浏览器里实测 Ctrl+方向键的紧凑排列
    // （用户报「快捷键完全没效果」时，插件不在清单里就根本没法在本地复现）。
    // +1（2026-12-30）：cursor-effect 进 dev 静态清单 —— 发布版它是 server BUILTIN_PLUGINS 里的
    // 自带件；dev 不装它，本地就看不到「设置 → 画布 → 工具 → 光标」。
    expect(DEV_APP_PLUGINS.length + DEV_CANVAS_PLUGINS.length).toBe(29)
    // 第一项是渲染层能力注册；紧随其后的主题皮提供节点壳 / 边 / 背景 / 设置面板默认皮，
    // 缺了画布就是白屏。能力先于业务插件，是因为业务插件 apply 时就要按名取能力。
    expect(DEV_APP_PLUGINS[0]).toBe(canvasRenderPlugin)
    expect(DEV_APP_PLUGINS[1]).toBeTruthy()
    // 设置页「个人 → 快捷键」要有真实配置页：成品外壳不装完整快捷键插件，
    // 这一项专门提供设置页与按名组件。
    expect(DEV_APP_PLUGINS.map((p) => (p as { name?: string }).name)).toContain('shortcut-settings')
    // 无重名：同名插件装两次会让注册表后装者覆盖先装者，症状极难查
    const names = [...DEV_APP_PLUGINS, ...DEV_CANVAS_PLUGINS]
      .map((p) => (p as { name?: string }).name)
      .filter(Boolean) as string[]
    expect(new Set(names).size).toBe(names.length)
    // 每个条目都得是可装载形态（对象带 apply，或类）
    for (const p of [...DEV_APP_PLUGINS, ...DEV_CANVAS_PLUGINS]) {
      const ok = typeof p === 'function' || typeof (p as { apply?: unknown }).apply === 'function'
      expect(ok, `清单里有一项不是可装载的插件形态: ${JSON.stringify(p)}`).toBe(true)
    }
  })

  it('默认画布样例仍是 text + image 两个节点（换种子不该悄悄改变成品首屏）', () => {
    const nodes = seedDefaultCanvas()
    expect(nodes.map((n) => n.type)).toEqual(['text', 'image'])
    expect(nodes.map((n) => n.id)).toEqual(['1', '2'])
    expect(nodes[0].data.text).toBe(SAMPLE_TEXT)
    expect(String(nodes[1].data.url).startsWith('data:image/svg+xml')).toBe(true)
  })
})
