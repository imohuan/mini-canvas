/**
 * 工具卡片「图片点开预览」契约（用户报的缺陷，2026-10-08）。
 *
 * 用户原话：「Agent 里面读取文件的地方，点击时没有进行预览。希望你可以使用预览插件，
 * 添加一个预览组件（你可以参考 生成历史 弹出框的那个预览 api）。」
 *
 * 「读取文件」= read_file 读一张图片 → toolViews.ts 的 file 分支给出**「文件预览」卡片**
 * （用户口径 2026-10-13：图片按参考图做成卡片；视频 / 音频也成卡片，其余回退默认折叠行）。
 * 缺陷的原始形态：那张 <img> 上没有任何点击处理 —— 点了没反应，只能盯着缩略图看。
 *
 * 本文件从两头锁死修好之后的契约：
 *   ① 组件行为（真挂载、真派发事件）：点图 → emit('preview', 那张图的 src)；
 *      Enter / Space 同样；别的键不响；带 role=button / tabindex=0 / aria-label
 *      （键盘可达、读屏能念出「查看图片 N」）；
 *   ② 宿主接线（源码级）：AgentConversation 的 4 处 ToolViewBody 都接了 @preview →
 *      previewToolMedia（带媒体种类，视频 / 音频才不会被当成图片打开），
 *      且预览仍只有一只 MediaViewer（复用主题注册的预览 API，不新增第二只）。
 *
 * 为什么 ① 不用 SSR 断言：本包 vitest 跑在 node 环境（没有 jsdom / @vue/test-utils），
 * 而且 .vue 经 SSR 变换后没有客户端 render 函数、挂不起来。这里改用 vue/compiler-sfc
 * 在测试内现场编译出**客户端**渲染函数，再用 Vue 的 createRenderer 打一个极小的内存节点
 * 宿主，挖出真 <img> 把事件真的派发进去 —— 断言的是真组件的真 emit，不是源码里有没有那行字。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSfcWithStyles } from './readSfcWithStyles'
import { readAgentConversationSource } from './readAgentConversationSource'
import * as vue from 'vue'
import * as lucide from 'lucide-vue-next'
import { parse, compileScript } from 'vue/compiler-sfc'
import ts from 'typescript'
import { toolView, type ToolView } from '../model/toolViews'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string): string => readFileSync(path.resolve(HERE, rel), 'utf8')

/* —————————————————— 被测组件：现场编译出客户端版本 —————————————————— */

function loadComponent(rel: string): unknown {
  const file = path.basename(rel)
  const { descriptor, errors } = parse(read(rel), { filename: file })
  if (errors.length) throw new Error(file + ' 解析失败：' + errors.map(String).join('；'))
  const compiled = compileScript(descriptor, { id: 'toolview-test', inlineTemplate: true })
  // 组件源码是 TS，转成 JS 才能交给 new Function（类型导入会被抹掉）
  const js = ts.transpileModule(compiled.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  const mod: { exports: Record<string, unknown> } = { exports: {} }
  /**
   * ToolViewBody 现在从画布 ui 目录按名取 Button（业务插件不直接 import 组件库）。
   * 这里的 require 是同步的语法转译环境，不能直接 import 那个 ESM 包；
   * 用**最小的 Button 替身**保持 node 测试可加载：只认组件库 Button 的公开 props，
   * 渲染成真 <button> 并把 attrs（含 onClick / aria-*）原样落下。
   * 被测逻辑（图片点击 → emit preview）仍在真实 ToolViewBody 里跑，没有 mock 业务。
   */
  const ButtonStub = {
    name: 'Button',
    props: {
      variant: { type: String, default: undefined },
      size: { type: String, default: undefined },
      as: { type: [String, Object], default: 'button' },
      asChild: { type: Boolean, default: false },
      class: { type: [String, Array, Object], default: undefined },
    },
    setup(props: { class?: unknown }, { slots, attrs }: { slots: Record<string, () => unknown>; attrs: Record<string, unknown> }) {
      // 组件的 class 是 props（测试按 class 找按钮），其余 attrs（aria-* / onClick）照落
      return () => vue.h('button', { ...attrs, class: props.class }, slots.default ? (slots.default() as never) : [])
    },
  }
  const requireShim = (id: string): unknown => {
    if (id === 'vue') return vue
    if (id === 'lucide-vue-next') return lucide
    if (id === '@plume-canvas/canvas-render') return { useUiComponent: () => vue.shallowRef(ButtonStub) }
    throw new Error('不认识这个依赖（测试的 require 只放 vue / lucide / canvas-render）：' + id)
  }
  new Function('module', 'exports', 'require', js)(mod, mod.exports, requireShim)
  return mod.exports.default
}

const Body = loadComponent('../ui/render/ToolViewBody.vue') as vue.Component

/* —————————————————— 极小的内存节点宿主（够挖元素 + 派发事件） —————————————————— */

interface HNode {
  tag: string
  props: Record<string, unknown>
  children: HNode[]
  parent: HNode | null
  text: string
}

function hnode(tag: string): HNode {
  return { tag, props: {}, children: [], parent: null, text: '' }
}

const { createApp } = vue.createRenderer<HNode, HNode>({
  patchProp(el: HNode, key: string, _prev: unknown, next: unknown) {
    el.props[key] = next
  },
  insert(child: HNode, parent: HNode, anchor: HNode | null | undefined) {
    if (child.parent) {
      const at = child.parent.children.indexOf(child)
      if (at >= 0) child.parent.children.splice(at, 1)
    }
    const at = anchor ? parent.children.indexOf(anchor) : -1
    if (at >= 0) parent.children.splice(at, 0, child)
    else parent.children.push(child)
    child.parent = parent
  },
  remove(child: HNode) {
    if (!child.parent) return
    const at = child.parent.children.indexOf(child)
    if (at >= 0) child.parent.children.splice(at, 1)
    child.parent = null
  },
  createElement: (type: string) => hnode(type),
  createText(text: string) {
    const n = hnode('#text')
    n.text = text
    return n
  },
  createComment(text: string) {
    const n = hnode('#comment')
    n.text = text
    return n
  },
  setText(n: HNode, text: string) {
    n.text = text
  },
  setElementText(el: HNode, text: string) {
    el.children = []
    el.text = text
  },
  parentNode: (n: HNode) => n.parent,
  nextSibling(n: HNode) {
    if (!n.parent) return null
    const at = n.parent.children.indexOf(n)
    return n.parent.children[at + 1] ?? null
  },
})

/**
 * 渲染 ToolViewBody（卡片正文 / fallback 的输入输出），并收集它 emit 出来的预览。
 * 第二个参数（媒体种类）一并收下 —— 视频 / 音频要靠它才不会被当成图片打开。
 */
function mountBody(view: ToolView): { root: HNode; emitted: string[] } {
  const root = hnode('#root')
  const emitted: string[] = []
  const onPreview = (src: string, kind: string | undefined): void => {
    emitted.push(kind ? src + '#' + kind : src)
  }
  createApp({
    render: () => vue.h(Body, { view, args: '{}', onPreview }),
  }).mount(root)
  return { root, emitted }
}

function findAll(n: HNode, tag: string, out: HNode[] = []): HNode[] {
  if (n.tag === tag) out.push(n)
  for (const c of n.children) findAll(c, tag, out)
  return out
}

/** 假键盘事件（Vue 的 .enter / .space / .prevent 要看 key 与 preventDefault） */
function keyEvent(key: string): Record<string, unknown> {
  return { key, target: {}, preventDefault() {}, stopPropagation() {} }
}

/** 派发一个事件：同一个 prop 可能挂着一串处理器（Enter / Space 就是两个），逐个都跑 */
function fire(el: HNode, prop: 'onClick' | 'onKeydown' | 'onError', event: Record<string, unknown>): void {
  const raw = el.props[prop]
  if (typeof raw === 'function') {
    ;(raw as (e: unknown) => void)(event)
    return
  }
  if (Array.isArray(raw)) {
    for (const fn of raw as Array<(e: unknown) => void>) fn(event)
    return
  }
  throw new Error(`<${el.tag}> 上没有 ${prop} —— 点了不会响`)
}

/** 真机场景：read_file 读一张资产目录里的图 →「文件预览」卡片（40px 缩略图） */
const READ_FILE_VIEW = toolView(
  'read_file',
  JSON.stringify({ file_path: 'D:/p/.plume/assets/files/faaca433.jpeg', canvasId: 'c1' }),
  'image/jpeg, 3.7 MB',
)

describe('read_file 的图片卡片（用户参考图那版，2026-10-13）', () => {
  it('数据层：图片走「文件预览」卡片，内容就是一行缩略图', () => {
    expect(READ_FILE_VIEW.family).toBe('file')
    expect(READ_FILE_VIEW.heading).toBe('文件预览')
    const media = READ_FILE_VIEW.blocks[0]
    expect(media.kind).toBe('media')
    expect(media.kind === 'media' && media.thumb).toBe('/api/assets/files/faaca433.jpeg')
  })

  it('点缩略图 → emit preview（带 image 种类），带的就是这张图的 src', () => {
    const { root, emitted } = mountBody(READ_FILE_VIEW)
    const imgs = findAll(root, 'img')
    expect(imgs.length).toBe(1)
    expect(imgs[0].props.src).toBe('/api/assets/files/faaca433.jpeg')

    fire(imgs[0], 'onClick', keyEvent(''))
    expect(emitted).toEqual(['/api/assets/files/faaca433.jpeg#image'])
  })

  it('键盘也可达：Enter / Space 都 emit；别的键不响', () => {
    const { root, emitted } = mountBody(READ_FILE_VIEW)
    const img = findAll(root, 'img')[0]

    fire(img, 'onKeydown', keyEvent('Enter'))
    fire(img, 'onKeydown', keyEvent(' ')) // Space 的 event.key 就是一个空格
    expect(emitted.length).toBe(2)

    fire(img, 'onKeydown', keyEvent('a'))
    expect(emitted.length).toBe(2)
  })

  it('a11y：role=button + tabindex=0 + aria-label（有名字用名字，没名字用序号）；每张图点自己那张', () => {
    const view: ToolView = {
      family: 'resource',
      heading: '资源',
      blocks: [{ kind: 'images', items: [{ src: '/api/a.png', label: '封面.png' }, { src: '/api/b.png' }] }],
    }
    const { root, emitted } = mountBody(view)
    const imgs = findAll(root, 'img')
    expect(imgs.length).toBe(2)

    for (const img of imgs) {
      expect(img.props.role).toBe('button')
      expect(String(img.props.tabindex)).toBe('0')
    }
    expect(imgs[0].props['aria-label']).toBe('查看图片 封面.png')
    expect(imgs[1].props['aria-label']).toBe('查看图片 2')

    fire(imgs[1], 'onClick', keyEvent(''))
    expect(emitted).toEqual(['/api/b.png'])
  })
})

describe('read_file 的视频 / 音频卡片（用户口径 2026-10-13）', () => {
  /**
   * 视频 / 音频没有静态画面：卡片里给一个 40px 的**播放位**（带播放角），
   * 点它交给宿主那只 MediaViewer 全屏播放（里面有节点插件登记的真播放器）。
   * 关键：emit 要带上媒体种类 —— 不带 kind 会被当图片打开，一片空白。
   */
  const VIDEO_VIEW = toolView(
    'read_file',
    JSON.stringify({ file_path: 'D:/p/.plume/canvases/c1/resources/clip.mp4' }),
    'looks like a binary file (contains NUL bytes)',
  )
  const AUDIO_VIEW = toolView(
    'read_file',
    JSON.stringify({ file_path: 'D:/p/.plume/canvases/c1/resources/voice.mp3' }),
    'audio/mpeg, 1.2 MB',
  )

  it('数据层：视频 / 音频都是「文件预览」卡片，内容带 src + mediaKind（不是 thumb）', () => {
    expect(VIDEO_VIEW.family).toBe('file')
    expect(VIDEO_VIEW.blocks).toEqual([
      { kind: 'media', mediaKind: 'video', src: '/api/canvases/c1/resources/clip.mp4', title: 'clip.mp4', sub: 'video' },
    ])
    expect(AUDIO_VIEW.blocks).toEqual([
      { kind: 'media', mediaKind: 'audio', src: '/api/canvases/c1/resources/voice.mp3', title: 'voice.mp3', sub: 'audio · 1.2 MB' },
    ])
  })

  it('组件：画的是播放按钮（不是 <img> —— 媒体地址塞进图片标签必然裂图）', () => {
    const { root } = mountBody(VIDEO_VIEW)
    expect(findAll(root, 'img').length).toBe(0)
    const btns = findAll(root, 'button').filter((b) => String(b.props.class ?? '').includes('tvc-media-play'))
    expect(btns.length).toBe(1)
    expect(btns[0].props['aria-label']).toBe('播放 clip.mp4')
  })

  it('点播放位 → emit preview 且带 video 种类（否则 MediaViewer 会当图片打开）', () => {
    const { root, emitted } = mountBody(VIDEO_VIEW)
    const btn = findAll(root, 'button').find((b) => String(b.props.class ?? '').includes('tvc-media-play'))!
    fire(btn, 'onClick', keyEvent(''))
    expect(emitted).toEqual(['/api/canvases/c1/resources/clip.mp4#video'])
  })

  it('音频同样带 audio 种类', () => {
    const { root, emitted } = mountBody(AUDIO_VIEW)
    const btn = findAll(root, 'button').find((b) => String(b.props.class ?? '').includes('tvc-media-play'))!
    fire(btn, 'onClick', keyEvent(''))
    expect(emitted).toEqual(['/api/canvases/c1/resources/voice.mp3#audio'])
  })
})

describe('图片加载失败：换占位，不再给裂图（用户口径 2026-10-08）', () => {
  /**
   * 数据层已尽量给对地址，但字节仍可能取不到（资源被删 / 服务端没这条资源）——
   * 此时 <img> 只剩浏览器默认的裂图小图标。契约（2026-12-01 调整）：第一次 error
   * 先带一次性参数重试（工具结果刚到、后台还没缓存好），**连续两次**失败才换成
   * 同类尺寸的占位（class 含 tvc-img-broken），标题写清「加载失败」。
   */
  const ONE_IMAGE_VIEW: ToolView = {
    family: 'resource',
    heading: '资源',
    blocks: [{ kind: 'images', items: [{ src: '/api/canvases/c1/resources/gone.png', label: 'gone.png' }] }],
  }

  it('第一次 error 只重试（换 URL 参数）；第二次 error 才换成 tvc-img-broken 占位', async () => {
    const { root } = mountBody(ONE_IMAGE_VIEW)
    const img = findAll(root, 'img')[0]
    expect(img).toBeTruthy()
    expect(img.props.src).toBe('/api/canvases/c1/resources/gone.png')

    fire(img, 'onError', {})
    await vue.nextTick()

    // 第一次：仍在重试，<img> 还在，地址带上了绕开缓存的 r= 参数
    const retryImg = findAll(root, 'img')[0]
    expect(retryImg).toBeTruthy()
    expect(String(retryImg.props.src)).toMatch(/^\/api\/canvases\/c1\/resources\/gone\.png\?r=\d+$/)

    fire(retryImg, 'onError', {})
    await vue.nextTick()

    expect(findAll(root, 'img').length).toBe(0)
    const broken = findAll(root, 'span').filter((n) => String(n.props.class ?? '').includes('tvc-img-broken'))
    expect(broken.length).toBe(1)
    expect(broken[0].props.title).toBe('图片加载失败')
    // 图右上角的文件名标签仍在（占位与缩略图同尺寸，布局不跳）
    expect(broken[0].props.role).toBe('img')
  })
})

describe('结构与接线守卫（源码级）', () => {
  const body = read('../ui/render/ToolViewBody.vue')
const host = readSfcWithStyles(path.resolve(HERE, '../ui/conversation/AgentMessageList.vue'))

  it('ToolViewBody：缩略图给「放大镜」光标 + 键盘 focus 环（样式渲染不在 node 里跑，盯源码）', () => {
    expect(body).toContain('cursor: zoom-in')
    expect(body).toMatch(/\.tvc-img img:focus-visible\s*\{[^}]*outline/)
  })

  it('紧凑卡片（用户口径 2026-10-08 定稿）：缩略图 40px + 最多 3 张 + 「+N」；详情在卡片下方', () => {
    // 图片尺寸：40px（早先是 88px 网格 —— 用户嫌占高度）
    expect(body).toMatch(/\.tvc-img img \{[^}]*width: 40px;[^}]*height: 40px;/)
    expect(body).toMatch(/\.tvc-media-thumb \{[^}]*width: 40px;[^}]*height: 40px;/)
    // 最多 3 张 + 「+N」
    expect(body).toContain('const STRIP_MAX = 3')
    expect(body).toContain("tvc-img-more")
    // 2026-12-01：卡片只显示精简结果，完整输入输出收进**标题行右上角**的按钮
    // （tvc-head-toggle 在 tvc-head 里、tvc-title 之后）；展开内容仍是
    // 「工具名称 / 输入 / 输出」三块。
    const tpl = body.slice(body.indexOf('<template>'), body.indexOf('</style>'))
    expect(tpl.indexOf('tvc-head-toggle')).toBeGreaterThan(tpl.indexOf('tvc-title'))
    expect(tpl).toContain('查看完整输入输出')
    for (const label of ['工具名称', '输入', '输出']) expect(tpl).toContain(label)
    // 输入为空也写「（无输入）」——不省略、不跳过
    expect(tpl).toContain("（无输入）")
    // 折叠行的悬停只改颜色，不动 background
    expect(host).not.toMatch(/\.ac-tf-toggle:hover\s*\{[^}]*background/)
    // 2026-12-01 用户报「按钮 hover 没变化」：卡片右上角按钮必须有可见底色
    const toggleHover = /\.tvc-head-toggle:hover[^{]*\{([\s\S]*?)\}/.exec(body)?.[1] ?? ''
    expect(toggleHover).toContain('background:')
    expect(toggleHover).not.toMatch(/background:\s*transparent/)
    // 绝对定位在右上角，不占标题行空间
    expect(body).toMatch(/\.tvc-head-toggle \{[^}]*position: absolute;[^}]*top: -2px;[^}]*right: -6px;/)
  })

  it('缩略图不靠滚动才加载（用户口径 2026-12-01：裂图）', () => {
    // lazy 在 Agent 滚动容器里会一直不请求 → 卡在 naturalWidth = 0
    expect(body).not.toContain('loading="lazy"')
    expect((body.match(/loading="eager"/g) ?? []).length).toBe(2)
    // 首次失败重试一次，两次都失败才落到占位
    expect(body).toContain('function retryOnce(src: string): void')
    expect((body.match(/@error="retryOnce\(/g) ?? []).length).toBe(2)
    expect((body.match(/:src="srcWithRetry\(/g) ?? []).length).toBe(2)
  })

  it('宿主 AgentConversation：4 处 ToolViewBody 全部接上 @preview', () => {
    const sites = host.split('<ToolViewBody').slice(1)
    // 2026-12-01 二次纠正：单工具 / 组内工具一律走折叠行，卡片只在展开区出现；
    // 4 处原有调用点 + 组内 1 处（卡片 + 原文两个分支）= 6 处，全部要接 @preview。
    expect(sites.length).toBeGreaterThanOrEqual(5)
    // 统一走 previewToolMedia：它按第二个参数（image / video / audio）决定 MediaViewer 挂哪只舞台
    for (const site of sites) expect(site).toContain('@preview="previewToolMedia"')
  })

  it('预览仍只有一只 MediaViewer（复用主题注册的预览 API，不新增第二只）', () => {
    const entry = read('../ui/conversation/AgentConversation.vue')
    const controller = readAgentConversationSource()
    expect((entry.match(/<MediaViewer/g) ?? []).length).toBe(1)
    expect(entry).toMatch(/<MediaViewer\s+:item="previewItem"\s+@close="previewImage = null"\s*\/>/)
    // 预览项要带上媒体种类，否则视频 / 音频会被当图片打开
    expect(controller).toMatch(/kind:\s*previewKind\.value/)
  })

  it('read_file 的媒体卡片：图片是缩略图、视频音频是播放位（都在卡片里，不走折叠行）', () => {
    // 用户口径 2026-10-13：① 图片做成卡片（参考图那版）；② 视频 / 音频也要能看；
    // ③ 其余（文本等）回退默认折叠行。三种媒体都在同一张「文件预览」卡片里出画面。
    expect(body).toContain('tvc-media-play')
    expect(body).toContain("emit('preview', b.src!,")
    // 播放位与缩略图同尺寸（40px），且键盘可达
    expect(body).toMatch(/\.tvc-media-play \{[^}]*width: 40px;[^}]*height: 40px;/)
    expect(body).toContain('tvc-media-play:focus-visible')
    // 图片缩略图保持可点开大图
    expect(body).toContain('tabindex="0"')
    expect(body).toContain('cursor: zoom-in')
  })

  it('工具分组：收起行不加壳（只有卡片才包灰底，用户口径 2026-10-08）', () => {
    // 2026-11-05：工具行外观全部交给 AI Elements Trace 组件，
    // 项目 CSS 不再为收起行/卡片写任何壳（.ac-tg-body/.ac-tool-card 已删）。
    expect(host).not.toMatch(/\.ac-tg-body/)
    expect(host).not.toMatch(/\.ac-tool-fold[,\s{]/)
    // 「画布 MCP 自定义卡片」在分组里也走卡片壳（v-if 分流只认 hasCardView），普通折叠行不加壳。
    // 用户口径 2026-10-10：**只认 hasCardView** —— 审批不再给底层工具打 card 标记，
    // 所以分流里不该再出现 tool.card（否则 exec_command 又被顶成常驻卡片、丢掉折叠箭头）。
    // 2026-11-05 换 AI Elements Trace 结构：分流从三元 class 换成 v-if / v-else 分支，契约不变。
    expect(host).toContain('v-if="hasCardView(tool)"')
    expect(host).not.toContain("tool.card || hasCardView(tool)")
  })
})
