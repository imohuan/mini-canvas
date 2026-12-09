/**
 * mcp 路由 —— 把 MCP 服务挂在网页服务的同一个端口上（`/mcp`）。
 *
 * 为什么共用一个服务而不是各起一个进程：两边要读写**同一张画布**。
 * 分两个进程就得处理"两个进程同时改同一个 json"的冲突；同进程内共享一个
 * `CanvasDocument`，读写都是同一份文件，天然一致。用户也是这么要的：
 * "启动 serve 的时候也同时会开启 mcp，他们共用一个服务"。
 *
 * 传输方式用 **Streamable HTTP**（MCP 官方为"服务端已有一个 HTTP 服务"设计的形态）：
 * 客户端配一个 URL 就能连，不像 stdio 那样要求由客户端来拉起我们的进程 ——
 * 而这里进程是用户自己 `npx` 起的，我们必须主动提供端口。
 *
 * stateless 模式（`sessionIdGenerator: undefined`）：每个请求新建一个独立的
 * transport + server 实例。本项目所有工具都是无状态的读写，不需要跨请求会话，
 * 这样也就不存在"会话过期"和"重复 connect 同一实例"的坑。
 */
import { Hono } from 'hono'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { CanvasDocument } from '../mcp/canvasDoc.js'
import { createCanvasMcpServer } from '../mcp/server.js'
import type { ProviderRegistry } from '../providers/registry.js'
import type { TaskManager } from '../tasks/taskManager.js'
import type { McpToolDef } from '../serverFramework/mcp.js'
import type { CanvasDocResolver } from '../mcp/server.js'
import type { ProviderReadonlyView } from '../mcp/server.js'

type SkillsPort = NonNullable<Parameters<typeof createCanvasMcpServer>[9]>

/**
 * 把本次 MCP 请求的 Agent 身份绑到技能安装口上。
 *
 * 内置画布 MCP 的配置里会写 `x-agent-id`；请求进来时按这个头取身份。
 * 没有头（老配置 / 外部客户端）就保持旧行为：挂到宿主当前 Agent。
 */
export function skillsForAgent(skills: SkillsPort | undefined, agentId?: string): SkillsPort | undefined {
  const id = (agentId ?? '').trim()
  if (!skills || !id) return skills
  return {
    ...skills,
    ensure: (ref, opts) => skills.ensure(ref, { ...opts, agentId: id }),
  }
}

/**
 * @param pluginTools 取「当前插件注册的 MCP 工具」的函数。
 *   为什么传函数而不是数组：MCP server 是**每请求新建**的（stateless），
 *   每次建时现取才能反映"插件刚装/刚卸"的最新集合。缺省 = 没有插件工具（行为与以前一字不差）。
 */
export function mcpRoutes(
  doc: CanvasDocument,
  registry?: ProviderRegistry,
  tasks?: TaskManager,
  pluginTools?: () => McpToolDef[],
  /** 按画布取文档：AI 传 canvasId 时用它取对应画布（否则一切读写都落进默认画布） */
  resolveDoc?: CanvasDocResolver,
  /** 列出全部画布（canvas_list_canvases 用） */
  listCanvases?: () => Promise<Array<{ id: string; name: string }>>,
  /** 数据根（`resource_local_path` / `withLocalPath` 把同源地址翻成磁盘路径用） */
  dataRoot?: () => string | undefined,
  /** 某个画布的 Agent 工作目录（`canvas_resource_fetch` 取回字节后落一份给文件工具读） */
  agentFilesDir?: (canvasId: string) => string | undefined,
  /** 平台只读视图（`generation_providers` 用；缺省 = 不提供这个工具的数据） */
  providerView?: () => Promise<ProviderReadonlyView[]> | ProviderReadonlyView[],
  /** 技能库（skill_status / skill_ensure 用；缺省 = 不注册这两个工具） */
  skills?: Parameters<typeof createCanvasMcpServer>[9],
  /** 生成默认参数（缺省 = 只用 AI / 节点里已有的值） */
  generationDefaults?: Parameters<typeof createCanvasMcpServer>[10],
): Hono {
  const app = new Hono()
  app.all('/mcp', async (c) => {
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    const requestSkills = skillsForAgent(skills, c.req.header('x-agent-id'))
    const server = createCanvasMcpServer(
      doc,
      registry,
      tasks,
      pluginTools?.(),
      resolveDoc,
      listCanvases,
      dataRoot,
      agentFilesDir,
      providerView,
      requestSkills,
      generationDefaults,
    )
    await server.connect(transport)
    const response = await transport.handleRequest(c.req.raw)
    // 原样把 SDK 的 Response 交回 Hono（保留 SSE body 与各类响应头）
    return new Response(response.body, response)
  })
  return app
}
