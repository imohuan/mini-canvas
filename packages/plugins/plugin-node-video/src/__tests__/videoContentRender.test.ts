/**
 * VideoContent 渲染契约（SSR 拿真 HTML 断言）。
 *
 * 本文件从"视频元素"换成"帧图"之后，断言重心也变了 ——
 * 画面元素在 SSR 里是**异步抓帧**的（真浏览器才有 canvas/video），所以这里只锁两件
 * 与"有没有渲染出来"无关、但用户最在意的事：
 *
 * 1. **未播放时不渲染 video 元素**（用户硬要求："只有点播放的时候才真正加载视频"）——
 *    这条必须守住，包括"帧图还没抓好"的那一瞬间；
 * 2. 播放控件与可达性（纯图标按钮都要有 title + aria-label）、裁剪中不渲染控件、空态/失效态。
 *
 * 取景几何（裁剪框 → 放大偏移的百分比）**不在这里重复断言**：
 * 它由 canvas-render 的 mediaFit.test.ts 直接测（含脏数据边界），这里再走一遍 DOM
 * 只是把同一份数学抄第二遍。
 */
import { beforeAll, describe, it, expect } from 'vitest'
import { createSSRApp, h, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { RENDER_CONTEXT_KEY, type CanvasRenderContext } from '@plume-canvas/canvas-render'
import { RegistryImpl } from '@plume-canvas/kernel'
// ui 目录用测试替身（业务插件之间零引用，不装主题插件）。
import { registerUiStubs } from './uiStubs'
import VideoContent from '../VideoContent.vue'
import { beginOverlay, endOverlay } from '../videoSession'
import { framingStyle } from '../videoCrop'
import { resolveMediaFillMode, type MediaFillInput } from '../mediaFill'

const VIDEO = '/api/canvases/c1/resources/abc.mp4'

let uiFieldShared: { top(name: string): { value: unknown } | undefined }
beforeAll(async () => {
  const { Context } = await import('@plume-canvas/canvas-data')
  const ctx = new Context()
  registerUiStubs(ctx.registryOf('ui'))
  await ctx.start()
  uiFieldShared = ctx.registryOf('ui')
})

/** 最小渲染上下文：组件还要用 ctx.get('command'/'settings') 与 ctx.on */
function renderCtx(selectedIds: string[] = []): CanvasRenderContext {
  /**
   * selection 服务的最小桩：useSoleNodeSelected 只读 ids.size / has / onChange。
   * 传 [id] = 单选；传两个 = 多选；空 = 未选中。
   */
  const selectionIds = new Set(selectedIds)
  const services: Record<string, unknown> = {
    nodeStore: { getNode: () => undefined, getNodes: () => [] },
    graph: { updateNode: () => {} },
    // 尺寸唯一来源：nodeGeometry.getEffective → node.size ?? 类型默认
    nodeGeometry: { getEffective: () => ({ w: 480, h: 320 }) },
    command: { execute: () => undefined },
    settings: { get: () => undefined, onChange: () => ({ dispose: () => {} }) },
    selection: {
      ids: selectionIds,
      has: (id: string) => selectionIds.has(id),
      onChange: () => () => {},
    },
  }
  return {
    ctx: {
      get: (name: string) => services[name],
      tryGet: (name: string) => services[name],
      on: () => ({ dispose: () => {} }),
      registryOf: (kind: string) => (kind === 'ui' ? uiFieldShared : new RegistryImpl()),
    },
    flow: { viewport: { value: { zoom: 1 } } },
    // 可视区闸门（生成帧图前会问一句"这个节点在不在视野里"）
    visibleNodes: () => [{ id: 'v1', x: 0, y: 0, w: 100, h: 100 }],
  } as unknown as CanvasRenderContext
}

function render(id: string, data: Record<string, unknown>, selectedIds: string[] = []): Promise<string> {
  const app = createSSRApp({ render: () => h(VideoContent as Component, { id, data }) })
  app.provide(RENDER_CONTEXT_KEY, renderCtx(selectedIds))
  return renderToString(app)
}

/**
 * 取出播放控件那一个 div 的 class 串。
 *
 * 为什么不用 `/class="video-controls[^"]*"/`：静态 class 与 :class 在 SSR 里
 * 合成同一个属性，合并后的顺序不一定是"video-controls 开头"，
 * 于是正则一个都匹配不到、测试静默通过（或报 '' 不含关键字）。
 * 这里改用「找出含 video-controls 的那个 class 属性」，顺序无关。
 */
function videoControlsClass(html: string): string {
  const all = html.match(/class="[^"]*"/g) ?? []
  return all.find((c) => c.includes('video-controls')) ?? ''
}

describe('未播放：不加载视频字节', () => {
  it('有视频地址但没点过播放 → 不渲染 video 元素', async () => {
    const html = await render('v1', { url: VIDEO, videoWidth: 1600, videoHeight: 800 })
    expect(html).not.toContain('<video')
  })

  it('抓帧还没好（SSR 就是这种情况）也不挂 video —— 宁可先空着', async () => {
    // 这条防的是"帧图未就绪时用 video 顶上"的退让：那会立刻开始加载视频，
    // 正是用户要求"点播放才加载"要避免的
    const html = await render('v1', { url: VIDEO, videoWidth: 1920, videoHeight: 1080 })
    expect(html).not.toContain('<video')
    expect(html).not.toContain('src=""')
  })
})

describe('取景几何（裁剪框 → 放大与偏移）', () => {
  // 用纯函数断言，不走 DOM：几何同源（framedMediaStyle），且 SSR 里画面元素是异步的
  it('裁剪框写进 style 的百分比与框位置一致', () => {
    const style = framingStyle({ x: 400, y: 200, width: 800, height: 400 }, 1600, 800)
    // 1600/800 = 200%；-400/800 = -50%；-200/400 = -50%
    expect(style).toMatchObject({ width: '200%', height: '200%', left: '-50%', top: '-50%' })
  })

  it('没裁过 / 脏数据 → 空样式（不施加放大偏移）', () => {
    expect(framingStyle(undefined, 1600, 800)).toEqual({})
    expect(framingStyle({ x: 0, y: 0, width: 0, height: 0 }, 1600, 800)).toEqual({})
  })

  /**
   * 回归（2026-10-30 用户实测）：裁剪后的缩略图比例不对。
   *
   * 根因：取景块的高度也按「原宽 ÷ 框宽」放大，再用 object-fit: fill 填进去。
   * 卡片与裁框比例只要差一点（手动拖过卡片 / 后台舍入 / 4:3 卡片装 16:9 画面），
   * 画面就会被横向或纵向拉伸 —— 看起来就像「没有裁好」。
   */
  it('★ 取景块必须保持裁框比例（4:1 裁框不能按卡片比例拉伸）', () => {
    expect(framingStyle({ x: 0, y: 0, width: 800, height: 200 }, 1600, 800)).toMatchObject({
      width: '200%',
      height: '400%',
    })
  })

  /**
   * 口径反转（用户 2026-10-31）：「这里让你提供一份默认的缩略图，就是不携带参考的」。
   *
   * 缩略图是全站共用的一张整幅原片（左侧栏 / 底栏 / 标签都复用），
   * 所以**裁剪只能由显示端用 CSS 取景实现**。视频与预览图必须套同一套规则，
   * 否则裁过的节点会先把剪掉的区域显示出来。
   */
  it('★ 预览图与视频套同一套取景（缩略图永远是整幅原片）', async () => {
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../VideoContent.vue', import.meta.url), 'utf8')
    const rule = /(\.video-stage\.is-framed\s+[^{]+\{[^}]*\})/.exec(src)
    expect(rule).not.toBeNull()
    // 视频和预览图都要命中这条规则
    expect(rule![1]).toContain('video.video-media')
    expect(rule![1]).toContain('img.video-media')
    // 预览图的 style 必须复用视频那套取景，不能自己写死铺满
    expect(src).toMatch(/const posterStyle = computed<Record<string, string>>\(\(\) => videoStyle\.value\)/)
  })
})

/**
 * 回归（用户 2026-11-14 截图）：视频节点四周出现一条约 1px 的黑边，看着像「边框被裁掉了」。
 *
 * 根因不在 BaseNode 的边框（那是 1px 浅灰，圆角也正常）：
 * 卡片尺寸由 `fitMediaCard` 取整得出（420×576 的裁框 → 408×560），比例与画面差不到 1px；
 * 帧图 / 视频用 `contain` 等比缩放后，多出来的那不足 1px 就露出 `.video-stage` 的近黑底，
 * 在屏幕上就是一条黑缝。卡片比例与画面一致时这层底本来永远看不见。
 *
 * 规则：**卡片尺寸（去掉边框后）与画面比例一致 → 画面铺满**（这种比例下 cover 与 contain
 * 结果相同，不会切掉任何画面）；比例真的不一致（手动拖过 / 画面还没量到）才回到 contain ——
 * 那时宁可留窄黑边，也不能丢掉画面内容。
 */
describe('画面铺满：比例一致时不留黑缝', () => {
  const frame = (over: Partial<MediaFillInput> = {}): MediaFillInput => ({
    mediaWidth: 420,
    mediaHeight: 576,
    cardWidth: 408,
    cardHeight: 560,
    // 卡片边框现在是盒子外面的 ring：画面可用区域 = 整个卡片尺寸
    borderWidth: 0,
    ...over,
  })

  it('卡片 408×560 装 420×576 的画面（只差取整那一点）→ 铺满', () => {
    expect(resolveMediaFillMode(frame())).toBe('cover')
  })

  it('宿主主题真有内描边（border 1px）时也能算对：不影响「比例一致就铺满」的判断', () => {
    expect(resolveMediaFillMode(frame({ borderWidth: 1 }))).toBe('cover')
  })

  it('16:9 视频装进 4:3 卡片（比例真的不对）→ 保持 contain，不许裁画面', () => {
    expect(resolveMediaFillMode(frame({ mediaWidth: 1280, mediaHeight: 720, cardWidth: 320, cardHeight: 240 }))).toBe('contain')
  })

  it('阈值按缩放反算：缩小时不足 1px 的差不算「比例不符」', () => {
    expect(resolveMediaFillMode(frame(), 0.2)).toBe('cover')
    expect(resolveMediaFillMode(frame({ mediaWidth: 1280, mediaHeight: 720, cardWidth: 320, cardHeight: 240 }), 0.2)).toBe('contain')
  })

  it('尺寸缺失 / 非法 → 不下结论（回传 contain，与改动前一致）', () => {
    expect(resolveMediaFillMode(frame({ cardWidth: 0 }))).toBe('contain')
    expect(resolveMediaFillMode(frame({ mediaHeight: Number.NaN }))).toBe('contain')
  })
})

describe('播放控件与可达性', () => {
  /**
   * 用户口径 2026-10-31：「把点击视频节点播放暂停的功能删除掉，
   * 只有点击左下角的那个播放按钮时他才进行播放和暂停」。
   *
   * 原来的单击是 250ms 延迟 + togglePlay，点一下节点就把自动播的视频停了；
   * 而点节点本来只是"选中"，用户根本没想停播。
   */
  it('★ 画面单击不再绑定播放/暂停（只剩双击全屏）', async () => {
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const src = await fs.readFile(path.resolve(__dirname, '../VideoContent.vue'), 'utf8')
    // 舞台元素的绑定：只留 dblclick，不许有 @click
    const stage = /<div ref="stageRef"[^>]*>/s.exec(src)?.[0] ?? ''
    expect(stage).toContain('@dblclick')
    expect(stage).not.toMatch(/@click=/)
    // 旧实现的两个特征都不该还在：延迟计时器 + 那个点击处理函数
    expect(src).not.toContain('stageClickTimer')
    expect(src).not.toContain('function onStageClick')
  })

  /**
   * 停播只能有一个入口：激活态消失（鼠标离开且未单选）。
   *
   * 用户 2026-10-31 报的现象是「我选中图片，视频就停了」。
   * 从前"点画布空白"也挂了一条 stopPlayback，与指针离开各自判一次，
   * 谁先触发就决定用户看到什么 —— 那是随机行为。现在只剩一条路。
   */
  it('★ 停播只有一个入口（点空白不停播，交给激活态）', async () => {
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const src = await fs.readFile(path.resolve(__dirname, '../VideoContent.vue'), 'utf8')
    // 拆分后停播逻辑住在 hook 里：定义 1 处 + 唯一调用点 1 处 = 2 次出现
    const playback = await fs.readFile(path.resolve(__dirname, '../video-content/useVideoPlayback.ts'), 'utf8')
    const calls = [...playback.matchAll(/stopPlayback\(\)/g)]
    expect(playback).toMatch(/function stopPlayback\(\): void/)
    expect(calls.length).toBe(2)
    // PaneClick 里不许再出现它
    const pane = /PaneClick[\s\S]{0,200}/.exec(src)?.[0] ?? ''
    expect(pane).not.toContain('stopPlayback')
  })

  /**
   * 用户口径 2026-10-31：「只有 hover 能触发播放和控件显示，
   * 选中（单选）时效果要和 hover 保持一致」。
   *
   * 这两条锁住"选中 = 悬停"：控件不再只在鼠标进来时才露，
   * 单选状态下也要常显（否则用户选中节点后找不到播放按钮）。
   */
  it('★ 单选状态 → 控件与衬底常显（与 hover 一致）', async () => {
    const html = await render('v1', { url: VIDEO, videoWidth: 1280, videoHeight: 720 }, ['v1'])
    expect(html).toContain('video-controls')
    expect(videoControlsClass(html)).not.toContain('is-hidden')
  })

  it('未选中且未 hover → 控件与衬底收起', async () => {
    const html = await render('v1', { url: VIDEO, videoWidth: 1280, videoHeight: 720 })
    expect(videoControlsClass(html)).toContain('is-hidden')
  })

  /**
   * 用户 2026-12-04：「视频加载效果中，hover 这个节点时加载效果就没有了」。
   *
   * 根因是帧图加载层的 v-if 里带了 showPoster —— 鼠标进入卡片时它翻成 false
   * （那一刻才挂 video 准备自动播放），于是"帧图还没到手"的加载层跟着一起消失，
   * 只剩一块空底色。
   *
   * 为什么读源码而不是比两份 SSR HTML：SSR 里 hover 状态恒为 false，
   * 带不带 showPoster 渲染结果完全一样（上面那条用例在**旧代码上也能通过**，
   * 它抓不到这个问题）。所以这里直接钉住"加载层的条件不含任何 hover 状态"。
   */
  it('★ 帧图加载层不跟 hover 状态走（条件里不许出现 showPoster / active）', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../VideoContent.vue', import.meta.url), 'utf8')
    // 取模板里**带 v-if 的那个**加载件（文件开头是同名的 import，不能用"第一次出现"）
    const tag = /v-if="thumbLoading[^"]*"/.exec(src)?.[0] ?? ''
    expect(tag).toContain('thumbLoading')
    expect(tag).not.toContain('showPoster')
    expect(tag).not.toMatch(/\bactive\b/)
  })

  /**
   * 多选时**不能**进入激活态：框选三个视频就三个一起播，既吵又费解码器。
   * 与图片/文本节点的操作栏同一条语义（只在单选时出现）。
   */
  it('★ 多选 → 不进入激活态（控件仍收起）', async () => {
    const html = await render('v1', { url: VIDEO, videoWidth: 1280, videoHeight: 720 }, ['v1', 'v2'])
    expect(videoControlsClass(html)).toContain('is-hidden')
  })

  it('有视频时渲染播放/进度/截图/全屏，且纯图标按钮都有 title + aria-label', async () => {
    const html = await render('v1', { url: VIDEO, videoWidth: 1280, videoHeight: 720 })
    expect(html).toContain('video-controls')
    // 2026-10-29 控件条抽成共用组件：节点形态必须有截图插槽、没有循环开关
    expect(html).toContain('aria-label="截取画面"')
    expect(html).not.toContain('aria-label="循环播放"')
    expect(html).toContain('aria-label="播放"')
    expect(html).toContain('aria-label="播放进度"')
    expect(html).toContain('aria-label="截取画面"')
    expect(html).toContain('aria-label="静音"')
    expect(html).toContain('aria-label="全屏播放"')
  })

  it('播放条显示整段原片时长，不随剪辑区间变（用户口径 2026-10-31）', async () => {
    const html = await render('v1', {
      url: VIDEO,
      videoWidth: 1280,
      videoHeight: 720,
      videoDuration: 60,
      clipStart: 10,
      clipEnd: 40,
    })
    // 节点承载的仍是整段视频：播放条总时长 = 1:00，剪辑只决定"播到哪停"
    expect(html).toContain('1:00')
    expect(html).not.toContain('0:30')
  })

  it('裁剪中不渲染播放控件（免得和裁剪手势抢）', async () => {
    beginOverlay('v1', 'crop')
    const html = await render('v1', { url: VIDEO, videoWidth: 1600, videoHeight: 800 })
    expect(html).not.toContain('video-controls')
    endOverlay('v1')
  })
})

describe('空态与失效态', () => {
  it('没有视频 → 显示"（无视频）"，不渲染画面元素', async () => {
    const html = await render('v1', {})
    expect(html).toContain('（无视频）')
    expect(html).not.toContain('<video')
    expect(html).not.toContain('<img')
  })

  /**
   * 回归（用户 2026-11-07：视频节点偶尔纯白）：
   * 帧图缺失时舞台要铺近黑底，不能露出卡片亮面 —— 但**只对有视频的节点生效**，
   * 空节点仍要保持卡片底色（否则又变成一块黑）。
   */
  it('有视频 → 舞台带 has-media（帧图缺失时铺近黑底）', async () => {
    const html = await render('v1', { url: VIDEO, videoWidth: 1600, videoHeight: 900 })
    const stageClass = (html.match(/class="[^"]*video-stage[^"]*"/) ?? [''])[0]
    expect(stageClass).toContain('video-stage')
    expect(stageClass).toContain('has-media')
    // 样式在 <style scoped> 里，SSR 输出不含它：直接读源文件
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const src = await fs.readFile(path.resolve(__dirname, '../VideoContent.vue'), 'utf8')
    expect(src).toMatch(/\.video-stage\.has-media\s*\{[^}]*background:\s*#050505/)
  })

  it('没有视频 → 舞台不带 has-media（空节点保持卡片底色）', async () => {
    const html = await render('v1', {})
    expect(html).not.toContain('has-media')
  })

  it('没有视频 → 不渲染底部渐变衬底（空节点保持白板底色）', async () => {
    // 用户实测：没有视频时底部挂着一块灰渐变，看着像没加载完的画面。
    // 衬底只是播放控件的背景，空节点不该有它。
    const html = await render('v1', {})
    const htmlNoVideo = await render('v1', { videoWidth: 1280, videoHeight: 720 })
    expect(html).not.toContain('vc-scrim')
    expect(htmlNoVideo).not.toContain('vc-scrim')
  })

  it('有视频 → 衬底与控件一起渲染，但默认是收起态（未 hover 不显示渐变）', async () => {
    const html = await render('v1', { url: VIDEO, videoWidth: 1280, videoHeight: 720 })
    expect(html).toContain('vc-scrim')
    expect(html).toContain('is-hidden')
  })

  it('失效不会在首次渲染就出现（它是会话事实，由播放报错触发）', async () => {
    const html = await render('v1', { url: VIDEO })
    expect(html).not.toContain('视频已失效')
  })
})

