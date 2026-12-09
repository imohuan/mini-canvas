/**
 * toolViews 单测 —— 按真实工具输出结构锁卡片数据（用例数据取自真机会话转录）。
 *
 * 用户口径（2026-10-07）：画布工具 = 自定义卡片（chips/media/rows/images/progress），
 * 收起行给人话摘要；fallback = 输入/输出直出（没有第二层原始 JSON）。
 *
 * 用户口径（2026-10-08 定稿）：卡片紧凑两行 —— 大数字瓦片没了（改成计数胶囊），
 * 图片节点/文件预览用 media 单行（40px 缩略图），资源列表只铺图、音频视频折成一句统计。
 */
import { describe, it, expect } from 'vitest'
import { toolFamily, toolView, toolBrief } from '../model/toolViews'

describe('toolBrief：折叠行后面那截「执行内容」（用户口径 2026-10-11）', () => {
  it('exec_command ⇒ 给**命令本身**（不是输出、也不是工具名）', () => {
    const args = JSON.stringify({ description: '列目录', cmd: 'Get-ChildItem -Path "D:\\x" -Recurse -File' })
    expect(toolBrief('exec_command', args)).toBe('Get-ChildItem -Path "D:\\x" -Recurse -File')
  })

  it('命令为空时退回 description（至少说明它要干什么）', () => {
    expect(toolBrief('exec_command', JSON.stringify({ description: '查找文件位置' }))).toBe('查找文件位置')
  })

  it('命令过长 ⇒ 截断加省略号（收起行只有一行）', () => {
    const long = 'echo ' + 'a'.repeat(200)
    const out = toolBrief('exec_command', JSON.stringify({ cmd: long }))
    expect(out.length).toBeLessThanOrEqual(61)
    expect(out.endsWith('…')).toBe(true)
  })

  it('read_file ⇒ 给文件名（全路径太长）', () => {
    expect(toolBrief('read_file', JSON.stringify({ file_path: 'D:\\a\\b\\pic.png' }))).toBe('pic.png')
  })

  it('入参坏了 / 认不出 ⇒ 返回空串（调用方回退，不编内容）', () => {
    expect(toolBrief('exec_command', 'not json')).toBe('')
    expect(toolBrief('mcp__other__whatever', JSON.stringify({ x: 1 }))).toBe('')
  })
})

describe('toolFamily', () => {
  it('按前缀分族（带 mcp__canvas__ 前缀）', () => {
    expect(toolFamily('mcp__canvas__canvas_get')).toBe('canvas')
    expect(toolFamily('mcp__canvas__resource_list')).toBe('resource')
    expect(toolFamily('mcp__canvas__generation_create')).toBe('generation')
    expect(toolFamily('read_file')).toBe('file')
    expect(toolFamily('mcp__other__whatever')).toBe('fallback')
  })
})

describe('toolView · 画布卡片', () => {
  it('canvas_overview：计数胶囊（节点/连线/类型分布一行）', () => {
    const v = toolView(
      'mcp__canvas__canvas_overview', '{}',
      JSON.stringify({ ok: true, nodeCount: 25, edgeCount: 11, types: { image: 17, audio: 4 } }),
    )
    expect(v.family).toBe('canvas')
    expect(v.heading).toBe('画布概览')
    const chips = v.blocks.find((x) => x.kind === 'chips')
    expect(chips && chips.kind === 'chips' && chips.items.map((i) => i.text + ':' + i.count)).toEqual([
      '节点:25', '连线:11', 'image:17', 'audio:4',
    ])
    expect(v.summary).toBe('25 节点 · 11 连线')
  })

  it('canvas_list_canvases：带图标行 + 当前徽标 + 数量徽章', () => {
    const v = toolView(
      'mcp__canvas__canvas_list_canvases', '{"canvasId":"c1"}',
      JSON.stringify({ ok: true, canvases: [{ id: 'c1', name: '我的画布' }, { id: 'c2', name: '另一个' }] }),
    )
    expect(v.badge).toBe('2 张')
    const rows = v.blocks.find((x) => x.kind === 'rows')
    expect(rows && rows.kind === 'rows' && rows.items[0]).toMatchObject({ title: '我的画布', icon: 'canvas', tag: '当前' })
    expect(v.summary).toBe('2 张画布')
  })

  it('canvas_get（单节点带图）：媒体单行（40px 缩略图 + 尺寸/坐标 + 相邻数）', () => {
    const v = toolView(
      'mcp__canvas__canvas_get', '{"canvasId":"c1","nodeId":"35"}',
      JSON.stringify({
        ok: true,
        node: { id: '35', type: 'image', position: { x: 1, y: 2 }, data: { label: '花海特写', nodeType: 'image', url: '/api/canvases/c1/resources/abc.jpeg' } },
        neighbors: [{ id: '12', type: 'image', data: { label: '图片 4' } }],
      }),
    )
    const media = v.blocks.find((x) => x.kind === 'media')
    expect(media && media.kind === 'media' && media.thumb).toBe('/api/canvases/c1/resources/abc.jpeg')
    expect(media && media.kind === 'media' && media.sub).toBe('相邻节点 1 个')
    // 标记（徽章）给「人话名字 · #id」；icoc 随节点类型
    expect(v.badge).toBe('花海特写 · #35')
    expect(v.icon).toBe('image')
    expect(v.summary).toBe('花海特写')
  })

  it('canvas_batch_nodes：新增/更新/删除瓦片 + 错误提示行', () => {
    const v = toolView(
      'mcp__canvas__canvas_batch_nodes', '{}',
      JSON.stringify({ ok: true, added: ['a', 'b'], deleted: [], updated: ['c'], errors: [{ message: '节点 9 不存在' }] }),
    )
    const chips = v.blocks.find((x) => x.kind === 'chips')
    expect(chips && chips.kind === 'chips' && chips.items.map((i) => i.text + ':' + i.count)).toEqual([
      '新增:2', '更新:1', '删除:0',
    ])
    expect(v.blocks.some((x) => x.kind === 'note' && x.tone === 'error' && x.text.includes('节点 9'))).toBe(true)
    expect(v.summary).toBe('+2 ~1 -0')
  })

  it('失败输出：卡片头「执行失败」+ 红字提示，摘要人话', () => {
    const v = toolView('mcp__canvas__canvas_get', '{}', '{"ok":false,"error":"节点不存在: 999"}')
    expect(v.heading).toBe('执行失败')
    expect(v.blocks[0]).toMatchObject({ kind: 'note', tone: 'error' })
    expect(v.summary).toBe('失败：节点不存在: 999')
  })
})

describe('toolView · 资源 / 生成卡片', () => {
  it('resource_list：缩略图网格 + 数量徽章', () => {
    const v = toolView(
      'mcp__canvas__resource_list', '{"canvasId":"c1"}',
      JSON.stringify({ ok: true, count: 2, resources: ['abc.jpeg', '3efb981add0e9e17'] }),
    )
    const imgs = v.blocks.find((x) => x.kind === 'images')
    expect(imgs && imgs.kind === 'images' && imgs.items).toHaveLength(2)
    expect(imgs && imgs.kind === 'images' && imgs.items[0].label).toBe('abc.jpeg')
    expect(v.badge).toBe('2 个')
  })

  it('generation_status：任务行 + 进度条 + 产物缩略图', () => {
    const v = toolView(
      'mcp__canvas__generation_status', '{"jobId":"j1","canvasId":"c1"}',
      JSON.stringify({ ok: true, job: { id: 'j1', status: 'running', progress: 40, canvasId: 'c1', result: { urls: ['/api/canvases/c1/resources/out.jpeg'] } } }),
    )
    const prog = v.blocks.find((x) => x.kind === 'progress')
    expect(prog && prog.kind === 'progress' && prog.value).toBe(40)
    const imgs = v.blocks.find((x) => x.kind === 'images')
    expect(imgs && imgs.kind === 'images' && imgs.items[0].src.includes('out.jpeg')).toBe(true)
    expect(v.summary).toBe('running 40%')
  })

  it('generation_actions：动作胶囊', () => {
    const v = toolView(
      'mcp__canvas__generation_actions', '{}',
      JSON.stringify({ ok: true, actions: [{ id: 'web2api:doubao-image-seedream45', title: 'seedream45' }] }),
    )
    const chips = v.blocks.find((x) => x.kind === 'chips')
    expect(chips && chips.kind === 'chips' && chips.items[0].text).toBe('seedream45')
    expect(v.badge).toBe('1 个')
  })
})

describe('toolView · fallback', () => {
  it('不认识的工具：fallback 原文 + 不产出卡片块', () => {
    const v = toolView('mcp__other__x', '{}', 'not json at all')
    expect(v.family).toBe('fallback')
    expect(v.raw).toBe('not json at all')
    expect(v.blocks).toHaveLength(0)
  })

  it('画布族但输出解析不了：回退 fallback（不崩）', () => {
    const v = toolView('mcp__canvas__canvas_get', '{}', 'garbage')
    expect(v.family).toBe('fallback')
    expect(v.raw).toBe('garbage')
  })

  it('MCP content 包装层：剥掉后照样走卡片（canvas_list_canvases）', () => {
    const inner = { ok: true, canvases: [{ id: 'c1', name: '演示画布' }] }
    const wrapped = JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(inner) }] })
    const v = toolView('mcp__canvas__canvas_list_canvases', '{}', wrapped)
    expect(v.family).toBe('canvas')
    expect(v.heading).toBe('画布列表')
  })

  it('read_file 读图：「文件预览」卡片 + 一行缩略图（用户参考图的形态）', () => {
    // 真实形态的路径（画布资源目录）—— 只有这种服务端才取得到字节
    const p = 'D:/x/.plume/canvases/c1/resources/pic.jpeg'
    const v = toolView('read_file', JSON.stringify({ file_path: p, canvasId: 'c1' }), 'image/png, 4.0 MB')
    // 用户口径 2026-10-13：图片做成卡片（有缩略图那版）
    expect(v.family).toBe('file')
    expect(v.heading).toBe('文件预览')
    expect(v.icon).toBe('image')
    // 头部不再重复体积徽章（用户口径 2026-12-01：与内容行副标题重复）
    expect(v.badge).toBeUndefined()
    expect(v.summary).toBe('pic.jpeg')
    expect(v.blocks).toEqual([
      { kind: 'media', mediaKind: 'image', thumb: '/api/canvases/c1/resources/pic.jpeg', title: 'pic.jpeg', sub: 'image · 4.0 MB' },
    ])
  })

  it('read_file 读文本：文件内容结果卡（用户口径 2026-12-01：只显示结果，完整原文在右上角）', () => {
    const v = toolView(
      'read_file',
      JSON.stringify({ file_path: 'D:/Code/x/src/runner.ts' }),
      '     1\t/** runner —— ...',
    )
    expect(v.family).toBe('file')
    expect(v.heading).toBe('文件内容')
    expect(v.resultOnly).toBe(true)
    const text = v.blocks.find((x) => x.kind === 'text')
    expect(text && text.kind === 'text' && text.text).toContain('runner')
  })

  it('read_file 读图：Agent 数据根下的图片走受限取图路由（用户口径 2026-12-01）', () => {
    const p =
      'C:/Users/x/.plume/agent/projects/plume-canvas/agents/canvas-agent/scratchpad/_test_scenarios/sample.png'
    const v = toolView('read_file', JSON.stringify({ file_path: p }), 'image/png, 801 B')
    expect(v.family).toBe('file')
    const media = v.blocks.find((x) => x.kind === 'media')
    expect(media && media.kind === 'media' && media.thumb).toBe('/api/agent/file?path=' + encodeURIComponent(p))

    // 老布局（迁移前留在 trace 里的绝对路径）也认
    const legacy = 'C:/Users/x/.plume/agent/plume-canvas/agents/canvas-agent/scratchpad/sample.png'
    const old = toolView('read_file', JSON.stringify({ file_path: legacy }), 'image/png, 801 B')
    const oldMedia = old.blocks.find((x) => x.kind === 'media')
    expect(oldMedia && oldMedia.kind === 'media' && oldMedia.thumb).toBe(
      '/api/agent/file?path=' + encodeURIComponent(legacy),
    )
  })

  it('read_file 读非图片文本：给内容卡（不是图片也能看内容）', () => {
    const v = toolView('read_file', JSON.stringify({ file_path: 'D:/x/notes.md' }), 'a\nb')
    expect(v.family).toBe('file')
    expect(v.resultOnly).toBe(true)
  })

  it('read_file 读不存在的文件：错误信息仍走 fallback（不藏进精简卡）', () => {
    const v = toolView(
      'read_file',
      JSON.stringify({ file_path: 'D:/x/not-exists.txt' }),
      "Error: ENOENT: no such file or directory, open 'D:/x/not-exists.txt'",
    )
    expect(v.family).toBe('fallback')
    expect(v.raw).toContain('ENOENT')
  })

  it('read_file 读视频：卡片 + 播放位（按扩展名判，不看输出文本）', () => {
    /**
     * 真机转录（会话 e5860e437dd04d51）：同一段 mp4 读三次三种输出 ——
     * ① 模型把工具结果当描述： 「looks like a binary file (contains NUL bytes)…」
     * ② 超限：「Image too large: 13.3 MB exceeds the 5.0 MB limit.」
     * 所以判据只能是**扩展名**，拿输出文本判会让视频永远变成折叠行。
     */
    const p = 'D:/x/.plume/canvases/e5860e437dd04d51/resources/9360cd8573fc8abc.mp4'
    const v = toolView('read_file', JSON.stringify({ file_path: p }), 'looks like a binary file (contains NUL bytes)')
    expect(v.family).toBe('file')
    expect(v.heading).toBe('文件预览')
    expect(v.icon).toBe('video')
    expect(v.blocks).toEqual([
      {
        kind: 'media',
        mediaKind: 'video',
        src: '/api/canvases/e5860e437dd04d51/resources/9360cd8573fc8abc.mp4',
        title: '9360cd8573fc8abc.mp4',
        sub: 'video',
      },
    ])
  })

  it('read_file 读音频：卡片 + 播放位（用户口径 2026-10-13 点名了音频）', () => {
    const p = 'D:/x/.plume/canvases/c1/resources/voice.mp3'
    const v = toolView('read_file', JSON.stringify({ file_path: p }), 'audio/mpeg, 1.2 MB')
    expect(v.family).toBe('file')
    expect(v.icon).toBe('audio')
    expect(v.badge).toBeUndefined()
    expect(v.blocks).toEqual([
      {
        kind: 'media',
        mediaKind: 'audio',
        src: '/api/canvases/c1/resources/voice.mp3',
        title: 'voice.mp3',
        sub: 'audio · 1.2 MB',
      },
    ])
  })

  it('read_file 读其它二进制（.zip 等）：同样回退默认折叠行', () => {
    const v = toolView('read_file', JSON.stringify({ file_path: 'D:/x/a.zip' }), 'PK\\x03\\x04 …')
    expect(v.family).toBe('fallback')
  })
})

describe('卡片 vs 默认工具的分流（组件按 family 判断）', () => {
  it('画布 MCP 工具有卡片（family != fallback）→ 直接展示', () => {
    const v = toolView('mcp__canvas__canvas_overview', '{}', JSON.stringify({ ok: true, nodeCount: 1, edgeCount: 0, types: {} }))
    expect(v.family).not.toBe('fallback')
  })

  it('命令成功：出「命令结果」卡（只显示结果，完整输入输出在右上角）', () => {
    const v = toolView('exec_command', '{"cmd":"ls"}', 'file1\nfile2')
    expect(v.family).toBe('command')
    expect(v.resultOnly).toBe(true)
    expect(v.blocks[0]).toMatchObject({ kind: 'text' })
  })

  it('读文件：媒体出预览卡、文本出内容卡；认不出的扩展名仍折叠行', () => {
    // 用户口径 2026-10-13：① 图片做成卡片；② 除了视频、图片、音频，其他都回退默认状态
    const base = 'D:/x/.plume/canvases/c1/resources/'
    const kindOf = (name: string): string =>
      toolView('read_file', JSON.stringify({ file_path: base + name }), '').family
    expect(kindOf('a.png')).toBe('file')
    expect(kindOf('a.jpeg')).toBe('file')
    expect(kindOf('a.mp4')).toBe('file')
    expect(kindOf('a.mp3')).toBe('file')
    expect(kindOf('a.ts')).toBe('file')
    expect(kindOf('a.md')).toBe('file')
    expect(kindOf('a.zip')).toBe('fallback')
    expect(kindOf('a.exe')).toBe('fallback')
  })
})

describe('默认工具的输出结果卡（用户口径 2026-12-01）', () => {
  it('命令输出成「名称 / 数值」两列：每行都对得上才成表', () => {
    const v = toolView('exec_command', '{"cmd":"npm run build"}', 'install    41s\ncompile    38s\nimages     3m 52s')
    expect(v.family).toBe('command')
    expect(v.resultOnly).toBe(true)
    const table = v.blocks[0]
    expect(table.kind).toBe('table')
    if (table.kind === 'table') {
      expect(table.rows.map((r) => r.label)).toEqual(['install', 'compile', 'images'])
      expect(table.rows[2].value).toBe('3m 52s')
    }
  })

  it('命令日志对不上列：退化成等宽文本，仍只显示结果', () => {
    const v = toolView('exec_command', '{"cmd":"ls"}', 'a.ts\nb.ts\nc.ts')
    expect(v.family).toBe('command')
    expect(v.blocks[0]).toMatchObject({ kind: 'text' })
  })

  it('命令失败：不给结果卡（避免把错误藏进精简版）', () => {
    const v = toolView('exec_command', '{"cmd":"node x.js"}', 'Error: boom\n    at run (x.js:1:1)')
    expect(v.family).toBe('fallback')
    expect(v.raw).toContain('boom')
  })

  it('搜索 / 抓取：输出里的链接做成来源行，带标题与外链', () => {
    const out = JSON.stringify({ results: [
      { title: 'Image component | nextjs.org', url: 'https://nextjs.org/docs/image' },
      { title: 'Build cache | vercel.com', url: 'https://vercel.com/docs/cache' },
    ] })
    const v = toolView('web_search', '{"query":"cache key"}', out)
    expect(v.family).toBe('web')
    expect(v.resultOnly).toBe(true)
    expect(v.badge).toBe('2 个')
    const rows = v.blocks[0]
    expect(rows.kind).toBe('rows')
    if (rows.kind === 'rows') {
      expect(rows.items[0].title).toContain('nextjs.org')
      expect(rows.items[0].sub).toContain('https://nextjs.org/docs/image')
    }
  })
})
describe('toolView · read_file 的图片预览地址（用户实测报的裂图）', () => {
  /**
   * 事故：read_file 传的是**本机绝对路径**，早先这里拼了 `/api/agent/file?path=…` ——
   * 那个路由服务端从来不存在，静态兜底把 index.html 返回给 <img>（HTML 当图片 = 永远裂图）。
   * 服务端真正能出字节的只有两条资源路由，所以这里钉：能映射就映射，映射不到就不给 <img>。
   */
  it('assets/files 下的绝对路径 → /api/assets/files/<hash>', () => {
    const p = 'D:\\Code\\Git\\plume-canvas\\packages\\cloud-server\\.plume\\assets\\files\\faaca433dafb2b75.jpeg'
    const v = toolView('read_file', JSON.stringify({ file_path: p }), 'image/jpeg, 3.7 MB')
    const media = v.blocks.find((b) => b.kind === 'media')
    expect(media && media.kind === 'media' && media.thumb).toBe('/api/assets/files/faaca433dafb2b75.jpeg')
  })

  it('画布 resources 下的绝对路径 → /api/canvases/<canvasId>/resources/<hash>', () => {
    const p = 'D:\\x\\.plume\\canvases\\430c8f1f00bd4aba\\resources\\abc123.jpeg'
    const v = toolView('read_file', JSON.stringify({ file_path: p, canvasId: '430c8f1f00bd4aba' }), 'image/jpeg, 20 KB')
    const media = v.blocks.find((b) => b.kind === 'media')
    expect(media && media.kind === 'media' && media.thumb).toBe('/api/canvases/430c8f1f00bd4aba/resources/abc123.jpeg')
  })

  /**
   * 真缺陷（用户实测 2026-10-10，截图：读图片只显示一行文件名、看不到图）：
   * read_file 的入参**只有 file_path、没有 canvasId** —— 早先画布 id 只从入参取，
   * 于是恒为空 ⇒ 永远拼不出地址 ⇒ 永远退化成纯文本（图片永远出不来）。
   * 而画布资源的真实路径里**写着画布 id**（…/canvases/<id>/resources/<hash>）。
   */
  it('入参里没有 canvasId 时，从**路径**里认出画布 id（否则图片永远不显示）', () => {
    const p = 'D:\\Code\\Git\\plume-canvas\\packages\\cloud-server\\.plume\\canvases\\e5860e437dd04d51\\resources\\fd389505047498e5.png'
    const v = toolView('read_file', JSON.stringify({ file_path: p }), 'image/png, 2.1 MB')
    const media = v.blocks.find((b) => b.kind === 'media')
    expect(media && media.kind === 'media' && media.thumb).toBe(
      '/api/canvases/e5860e437dd04d51/resources/fd389505047498e5.png',
    )
  })

  it('映射不到（磁盘别处的图）→ **不给卡片**（回退默认折叠行，宁可不预览也不给裂图）', () => {
    const v = toolView('read_file', JSON.stringify({ file_path: 'C:\\Users\\me\\Desktop\\pic.png' }), 'image/png, 12 KB')
    expect(v.family).toBe('fallback')
    expect(v.blocks).toHaveLength(0)
  })

  /** 别处的 /resources/（如 node_modules）不能被误认成画布资源、拼出一张必然 404 的图 */
  it('路径里的 /resources/ 不挨着 /canvases/ ⇒ 不认（不给裂图）', () => {
    const p = 'D:\\proj\\node_modules\\some-pkg\\resources\\logo.png'
    const v = toolView('read_file', JSON.stringify({ file_path: p }), 'image/png, 8 KB')
    expect(v.family).toBe('fallback')
  })

  it('再也不出现已废弃的 /api/agent/file 地址', () => {
    const p = 'D:\\Code\\Git\\plume-canvas\\packages\\cloud-server\\.plume\\assets\\files\\faaca433dafb2b75.jpeg'
    const v = toolView('read_file', JSON.stringify({ file_path: p }), 'image/jpeg, 3.7 MB')
    expect(JSON.stringify(v)).not.toContain('/api/agent/file')
  })
})

describe('toolView · 展示地址与资源形态（用户 2026-10-08 报的「图片经常裂图」）', () => {
  /**
   * 事故：节点 50 的 url 是**资产地址** /api/assets/files/<hash>.jpeg，
   * 早先 resUrl 无视它直接拼 /api/canvases/<id>/resources/ + 它 → 双拼 404 裂图（真机复现）。
   * 契约：已是完整地址（http/https/data:/ 开头）→ 原样用；裸文件名 → 画布资源路由。
   */
  it('canvas_get 单节点：url 是资产地址 → src 原样（不再双拼）', () => {
    const v = toolView(
      'mcp__canvas__canvas_get', '{"canvasId":"c1","nodeId":"50"}',
      JSON.stringify({ ok: true, node: { id: '50', type: 'image', data: { nodeType: 'image', url: '/api/assets/files/ec96ba4464cbf531.jpeg' } } }),
    )
    const media = v.blocks.find((b) => b.kind === 'media')
    expect(media && media.kind === 'media' && media.thumb).toBe('/api/assets/files/ec96ba4464cbf531.jpeg')
  })

  it('canvas_get 视频 / 音频节点：不再把视频 / 音频地址塞进 <img>（必然裂图）', () => {
    const video = toolView(
      'mcp__canvas__canvas_get', '{"canvasId":"c1"}',
      JSON.stringify({ ok: true, node: { id: '7', type: 'video', data: { nodeType: 'video', url: '/api/canvases/c1/resources/clip.mp4' } } }),
    )
    const vm = video.blocks.find((b) => b.kind === 'media')
    expect(vm && vm.kind === 'media' && vm.thumb).toBeUndefined()
    const audio = toolView(
      'mcp__canvas__canvas_get', '{"canvasId":"c1"}',
      JSON.stringify({ ok: true, node: { id: '8', type: 'audio', data: { nodeType: 'audio', url: '/api/canvases/c1/resources/song.ogg' } } }),
    )
    const am = audio.blocks.find((b) => b.kind === 'media')
    expect(am && am.kind === 'media' && am.thumb).toBeUndefined()
  })

  it('generation_status：产物 url 是完整地址 → 原样；是文件名 → 拼画布资源地址', () => {
    const v = toolView(
      'mcp__canvas__generation_status', '{"jobId":"j1","canvasId":"c1"}',
      JSON.stringify({ ok: true, job: { id: 'j1', status: 'succeeded', progress: 100, canvasId: 'c1', result: { urls: ['/api/assets/files/out.jpeg', 'out2.jpeg'] } } }),
    )
    const imgs = v.blocks.find((b) => b.kind === 'images')
    expect(imgs && imgs.kind === 'images' && imgs.items.map((i) => i.src)).toEqual([
      '/api/assets/files/out.jpeg',
      '/api/canvases/c1/resources/out2.jpeg',
    ])
  })

  it('resource_list 富形态：图进缩略图条（用给定 url）、音频视频折成一句类型统计（用户口径 2026-10-08）', () => {
    const v = toolView(
      'mcp__canvas__resource_list', '{"canvasId":"c1"}',
      JSON.stringify({ ok: true, count: 3, resources: [
        { name: 'a.png', mime: 'image/png', kind: 'image', url: '/api/assets/files/a.png' },
        { name: 'x', mime: 'audio/ogg', kind: 'audio', url: '/api/canvases/c1/resources/x' },
        { name: 'v.mp4', mime: 'video/mp4', kind: 'video', url: '/api/canvases/c1/resources/v.mp4' },
      ] }),
    )
    const imgs = v.blocks.find((b) => b.kind === 'images')
    expect(imgs && imgs.kind === 'images' && imgs.items).toEqual([{ src: '/api/assets/files/a.png', label: 'a.png' }])
    // 非图**不再逐个成行**：折成一句类型统计，跟在缩略图条右侧
    expect(imgs && imgs.kind === 'images' && imgs.summary).toBe('1 图 · 1 音频 · 1 视频')
    expect(v.blocks.some((b) => b.kind === 'rows')).toBe(false)
    expect(v.badge).toBe('3 个')
    expect(v.summary).toBe('3 个资源')
  })

  it('resource_list 老形态（字符串数组）：仍全部进图片网格（原行为不回归）', () => {
    const v = toolView(
      'mcp__canvas__resource_list', '{"canvasId":"c1"}',
      JSON.stringify({ ok: true, count: 3, resources: ['a.png', 'b.jpeg', 'c.webp'] }),
    )
    const imgs = v.blocks.find((b) => b.kind === 'images')
    expect(imgs && imgs.kind === 'images' && imgs.items.map((i) => i.src)).toEqual([
      '/api/canvases/c1/resources/a.png',
      '/api/canvases/c1/resources/b.jpeg',
      '/api/canvases/c1/resources/c.webp',
    ])
    expect(v.blocks.some((b) => b.kind === 'rows')).toBe(false)
    expect(v.badge).toBe('3 个')
  })
})
