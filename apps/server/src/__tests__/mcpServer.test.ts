/**
 * MCP 工具面单测。
 *
 * 这一组是补一个**真出过的坑**：新加的工具在源码里、也确实被 e2e 验过了，但用户
 * 装完却看不到 —— 因为他跑的是打包产物 `dist/`，而那是上一次编译的（`prepack` 当时
 * 只收 assets、没重新编译）。e2e 走的是 tsx 直读源码，永远发现不了这种"源码对、产物旧"。
 *
 * 所以这里除了断言"源码里有哪些工具"，还额外断言**清单与注册保持一致**，
 * 并把"产物是否过期"交给 package.json 那条 `prepack: build && bundle-assets` 兜住。
 */
import { describe, it, expect } from 'vitest'
import { TOOL_LIST, listTools, createCanvasMcpServer } from '../mcp/server'
import { CanvasDocument } from '../mcp/canvasDoc'
import { CanvasStore } from '../store/canvasStore'
import { CanvasResourceStore } from '../store/canvasResources'
import { ProviderRegistry } from '../providers/registry'
import { HistoryStore } from '../tasks/history'
import { TaskManager } from '../tasks/taskManager'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { skillsForAgent } from '../routes/mcp'

describe('MCP 工具清单', () => {
  /**
   * 用户报的「检测出来 0 个工具」根因就在这条：工具名带 `.`（如 `canvas.get`）。
   * Agent 用的 SDK 会把服务名拼成前缀（`mcp__canvas__` + 工具名），而它只接受
   * **字母 / 数字 / 下划线 / 短横线** —— 带点的名字会被**整条跳过**，于是 10 个工具全没了、
   * 检测结果显示 0。名字必须能安全拼上前缀。
   */
  it('工具名是 SDK 合法名：字母 / 数字 / 下划线 / 短横线（带点会被跳过 → 0 个工具）', () => {
    for (const t of TOOL_LIST) {
      expect(t.name, t.name).toMatch(/^[A-Za-z0-9_-]+$/)
      // 拼上 SDK 的 `mcp__<服务名>__` 前缀后依然合法（SDK 就是这么校验的），且不超长
      expect(`mcp__canvas__${t.name}`.length, t.name).toBeLessThanOrEqual(128)
    }
  })

  it('画布读写四件套都在', () => {
    const names = listTools().map((t) => t.name)
    for (const n of ['canvas_get', 'canvas_overview', 'canvas_batch_nodes', 'canvas_batch_edges']) {
      expect(names).toContain(n)
    }
  })

  it('canvas_batch_edges 的入参只留节点 id：不允许 AI 写 type / 端口 / 连线 id / data', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-edge-schema-'))
    try {
      const doc = new CanvasDocument(new CanvasStore(dir), new CanvasResourceStore(dir))
      const server = createCanvasMcpServer(doc)
      type ZodLike = { _def?: { typeName?: string; innerType?: ZodLike; type?: { shape?: Record<string, unknown> } } }
      const tools = (server as unknown as { _registeredTools?: Record<string, { inputSchema?: { shape?: Record<string, unknown> } }> })._registeredTools ?? {}
      const shape = tools.canvas_batch_edges?.inputSchema?.shape
      expect(shape).toBeTruthy()
      // 第一层只允许 canvasId + 三个动作
      expect(Object.keys(shape!).sort()).toEqual(['add', 'canvasId', 'delete', 'update'])
      // Zod 的 .optional() 包了一层 ZodOptional；先剥掉它，再取数组元素的 shape
      const itemOf = (key: 'add' | 'update') => {
        let field = shape![key] as ZodLike | undefined
        while (field?._def?.typeName === 'ZodOptional') field = field._def.innerType
        return field?._def?.type?.shape
      }
      // 新增：只有 source / target
      expect(Object.keys(itemOf('add')!).sort()).toEqual(['source', 'target'])
      // 修改：只有连线 id + 新的 source / target（同样不能改端口或类型）
      expect(Object.keys(itemOf('update')!).sort()).toEqual(['id', 'source', 'target'])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('资源上传三件套都在（AI 要把媒体放进画布，不能只建空节点）', () => {
    const names = listTools().map((t) => t.name)
    // canvas_add_media 覆盖 image / video / audio（原来只有 image，用户指出视频没有）
    for (const n of ['resource_upload', 'resource_list', 'canvas_add_media']) {
      expect(names).toContain(n)
    }
  })

  it('生成三件套都在（不开页面也要能下单）', () => {
    const names = listTools().map((t) => t.name)
    for (const n of ['generation_actions', 'generation_create', 'generation_status']) {
      expect(names).toContain(n)
    }
  })

  it('技能工具在清单里（Provider 技能按需安装）', () => {
    const names = listTools().map((t) => t.name)
    expect(names).toContain('skill_status')
    expect(names).toContain('skill_ensure')
  })

  it('★ MCP 请求头里的 Agent id 会传给技能安装口', async () => {
    const seen: Array<{ key: string; agentId?: string; link?: boolean }> = []
    const port = {
      list: async () => [],
      read: async () => undefined,
      ensure: async (ref: unknown, opts?: { link?: boolean; agentId?: string }) => {
        seen.push({ key: (ref as { key: string }).key, ...opts })
        return { key: (ref as { key: string }).key, state: 'ready' }
      },
    }
    const bound = skillsForAgent(port, 'writer')
    expect(bound).not.toBe(port)
    await bound!.ensure({ key: 'seedance-2.0' }, { link: true })
    expect(seen).toEqual([{ key: 'seedance-2.0', link: true, agentId: 'writer' }])
    // 没头的旧配置：原样使用，回落当前 Agent
    expect(skillsForAgent(port, '')).toBe(port)
  })

  it('每个工具都有非空描述（AI 靠描述决定用哪个）', () => {
    for (const t of TOOL_LIST) {
      expect(t.description.length).toBeGreaterThan(5)
    }
  })

  /**
   * 插件工具的参数说明会进 inputSchema.description，Agent 面板悬停工具时靠它显示每个参数干什么。
   * 这里用「声明了说明的参数」真实注册一次，读回 SDK 工具表 —— 光改类型不接线也算通过，那就白改了。
   */
  it('插件工具的参数说明真的进了 inputSchema（悬停卡片能显示）', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-plugin-desc-'))
    try {
      const doc = new CanvasDocument(new CanvasStore(dir), new CanvasResourceStore(dir))
      const server = createCanvasMcpServer(doc, undefined, undefined, [
        {
          name: 'demo_explained',
          description: '演示参数说明',
          input: {
            plain: 'string',
            explained: { type: 'number', description: '跑几次' },
          },
          required: ['explained'],
          handler: () => ({ ok: true }),
        },
      ])
      type ZodLike = { description?: string; _def?: { description?: string; innerType?: ZodLike } }
      const tools = (server as unknown as {
        _registeredTools?: Record<string, { inputSchema?: { shape?: Record<string, ZodLike> } }>
      })._registeredTools ?? {}
      const shape = tools.demo_explained?.inputSchema?.shape
      expect(shape).toBeTruthy()
      const peel = (z: ZodLike | undefined): ZodLike | undefined => {
        let f = z
        while (f?._def?.innerType) f = f._def.innerType
        return f
      }
      expect(peel(shape!.explained)?._def?.description).toBe('跑几次')
      // 没写说明的参数不会凭空多出一句
      expect(peel(shape!.plain)?._def?.description ?? '').toBe('')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('清单与真实注册一致：TOOL_LIST 里的名字，server 上都注册了', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-tools-'))
    try {
      // 生成三件套要 registry + tasks 才注册得上（不开页面也能下单）
      const doc = new CanvasDocument(new CanvasStore(dir), new CanvasResourceStore(dir))
      const registry = new ProviderRegistry()
      // web2api 改成外挂 provider（数据根 providers/*.js）；这里只要「有动作」即可，
      // 用仓库里自带的示例动作，不依赖具体平台。
      registry.add({
        id: 'test-provider',
        actions: [{ id: 'test:echo', title: '测试动作', nodeTypes: ['image'] }],
        async submit() {
          return { done: true }
        },
      })
      const tasks = new TaskManager({
        doc,
        registry,
        history: new HistoryStore(dir),
        resolveResourceUrl: async (_c, ref) => ref,
      })
      const server = createCanvasMcpServer(
        doc,
        registry,
        tasks,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          list: async () => [],
          read: async () => undefined,
          ensure: async () => ({ key: 'demo', state: 'ready' }),
        },
      )
      // SDK 内部把已注册工具放在 _registeredTools；用它核对清单没有"列了却没注册"的落空项
      const registered = Object.keys(
        (server as unknown as { _registeredTools?: Record<string, unknown> })._registeredTools ?? {},
      )
      expect(registered.length).toBeGreaterThan(0)
      for (const t of TOOL_LIST) {
        expect(registered).toContain(t.name)
      }
      // 反向也要求：注册了却不在清单里 = 用户看不到的工具（等于白写）
      const listed = new Set(TOOL_LIST.map((t) => t.name))
      for (const name of registered) {
        expect(listed).toContain(name)
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('★ 打包产物（dist）里的工具面必须与源码一致 —— 用户跑的正是 dist', async () => {
    // 这条是补一个**真出过的坑**：新工具加在源码里、e2e 也验过了，但用户装完看不到 ——
    // 他跑的是 `dist/`（npx 装在 node_modules 里那份），而那是上一次编译的产物。
    // e2e 走 tsx 直读 `../src/...`，永远发现不了"源码对、产物旧"。这条断言补上这个盲区：
    // 只要 dist 存在（本地构建过 / 打过包），它的工具面就必须与源码一致。
    // dist 不存在时跳过（干净 clone 里 dist 是构建产物，gitignore 掉了，不该因此报错）。
    const distEntry = path.resolve(__dirname, '../../dist/mcp/server.js')
    let distTools: string[]
    try {
      const mod = (await import(pathToFileURL(distEntry).href)) as { listTools?: () => { name: string }[] }
      distTools = (mod.listTools?.() ?? []).map((t) => t.name)
    } catch {
      return // 没有 dist：跳过（不是失败）
    }
    expect(distTools.sort()).toEqual(listTools().map((t) => t.name).sort())
  })
})
