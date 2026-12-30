/**
 * 应用 Provider 层级契约。
 *
 * 根级 Provider 包住 RouterView，项目页与画布页读同一份上下文；
 * 画布工作台 App.vue 不再自己启动宿主。
 * 这里锁的是“层级和参数到底归谁”，不测像素。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const app = readFileSync(fileURLToPath(new URL('../App.vue', import.meta.url)), 'utf8')
const root = readFileSync(fileURLToPath(new URL('../Root.vue', import.meta.url)), 'utf8')
const provider = readFileSync(fileURLToPath(new URL('../AppProvider.vue', import.meta.url)), 'utf8')
/** Provider 本体住在 vue-render；这里校验启动门控仍在真实实现里。 */
const renderProvider = readFileSync(
  fileURLToPath(new URL('../../../../packages/engine/vue-render/src/RenderProvider.vue', import.meta.url)),
  'utf8',
)

describe('应用装配层级', () => {
  it('唯一的根 Provider 包住 RouterView', () => {
    expect(root).toContain('<AppProvider')
    expect(root.indexOf('<RouterView')).toBeGreaterThan(root.indexOf('<AppProvider'))
    expect(root.indexOf('</AppProvider>')).toBeGreaterThan(root.indexOf('<RouterView'))
  })

  it('项目页与画布页共用同一个 Provider（Provider 不再在画布路由里）', () => {
    expect(app).not.toContain('<CanvasProvider')
    // 启动配方在外壳（AppProvider），建 Context / provide 在 vue-render 的 RenderProvider。
    expect(provider).toContain('new Context')
    // 应用级底座走自己的插件身份（canvas-base），不再从 canvas-data 里直接取工厂。
    expect(provider).toContain('createCanvasBaseAppPlugin')
    expect(provider).toContain('resolveAppPlugins()')
    expect(provider).toContain('await ctx.start()')
    expect(provider).toContain('<RenderProvider')
    expect(renderProvider).toContain('provide(RENDER_SHELL_KEY')
    expect(renderProvider).toContain('provide(CANVAS_CONTEXT_KEY')
  })

  it('CanvasHost 不再携带启动参数', () => {
    const host = app.slice(app.indexOf('<CanvasHost'), app.indexOf('</CanvasHost>'))
    expect(host).not.toContain(':plugins=')
    expect(host).not.toContain(':adapter=')
    expect(host).not.toContain(':seed=')
    expect(host).not.toContain('window-key=')
    expect(host).not.toContain(':ref=')
  })

  it('设置面板仍在 CanvasHost 的 #ui 内', () => {
    const host = app.slice(app.indexOf('<CanvasHost'), app.indexOf('</CanvasHost>'))
    expect(host).toContain('<SettingsHost')
  })

  it('App 进入画布时挂会话，并接上外壳生命周期', () => {
    expect(app).toContain('mountCanvas(')
    expect(app).toContain('shell.ctx')
    expect(app).toContain('bindHost(session.host)')
    // readyHost 指向根级应用上下文，由 AppProvider 设置；画布只登记会话句柄。
    expect(provider).toContain('setReadyHost({ ctx })')
    expect(app).toContain('ui.setHostEl({ host })')
    expect(app).toContain('void ui.onReady()')
  })

  it('根 Provider 不随路由重建（项目页与画布页共用同一个 Context）', () => {
    expect(root).toContain('<AppProvider>')
    expect(root).not.toContain('<AppProvider :key')
  })

  it('ctx.start() 完成前只渲染 loading，路由子树不会提前挂载', () => {
    // 先 start 再 ready：子组件一挂载就 installPlugin，必须等内核 started。
    expect(provider.indexOf('await ctx.start()')).toBeGreaterThan(provider.indexOf('async function bootstrap'))
    // 门控在 RenderProvider：bootstrap 完成后才 ready，插槽才渲染。
    expect(renderProvider.indexOf('ready.value = true')).toBeGreaterThan(
      renderProvider.indexOf('await props.bootstrap()'),
    )
    expect(renderProvider).toMatch(/<slot v-if="ready" \/>/)
    /*
     * 启动画面在 2026-12-04 换成了「墨光呼吸」（用户从几个候选里选定）：
     * 具体文案由 props.loadingText 给出，所以这里断言的是组件接线，不是硬编码文案。
     */
    expect(renderProvider).toContain('<BootGlow')
    expect(renderProvider).toContain(':message="props.loadingText"')
  })

  it('离开画布先落盘再卸会话，项目页不建画布宿主', () => {
    expect(app).toContain('unmountCanvas') // 由会话 dispose 承载；App 只关自己的会话
    expect(app).toContain('flushPendingSave()')
    const root = readFileSync(fileURLToPath(new URL('../Root.vue', import.meta.url)), 'utf8')
    // 项目页与画布页在同一棵树下，Provider 只挂一次
    expect(root).toContain('<AppProvider')
  })

  it('settings:ui-open 订阅随 App 卸载回收（RouterView 按 fullPath 重挂不泄漏监听）', () => {
    expect(app).toMatch(/disposeSettingsUiOpen\s*=\s*shell\.ctx\.on\('settings:ui-open'/)
    const unmount = app.slice(app.indexOf('onBeforeUnmount(() =>'))
    expect(unmount).toContain('disposeSettingsUiOpen?.()')
  })

  /**
   * 插件管理的安装句柄要在**宿主就绪**时接上，而不是等「设置 → 插件」页挂载。
   * 否则启动阶段按安装名单补装（小地图 / 自动布局…）全部报「宿主没有提供 host.manager」，
   * 用户看到的是「插件装了、刷新又没了」。
   */
  it('Provider 的 ready 里就绑上插件管理的安装句柄', () => {
    const ready = app.slice(app.indexOf('function bindHost'), app.indexOf('/** 当前画布会话'))
    expect(ready).toContain("'plugin-manager'")
    expect(ready).toContain('bindManager(host.manager)')
  })

  /**
   * 画布插件通过 `ctx.agent.skillBootstrap(...)` 登记的启动任务必须真的能写到后台。
   * 少了这个端口，插件只会看到「宿主没有提供 agentSkillBootstrap」的警告。
   */
  it('Provider 给画布插件接上技能启动任务端口', () => {
    expect(provider).toContain("ctx.inject('agentSkillBootstrap'")
    expect(provider).toContain('/api/agent/skills/bootstrap')
    expect(provider).toContain('revokeSkillBootstrap()')
  })
})
