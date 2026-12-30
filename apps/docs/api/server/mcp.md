# ctx.mcp · 给 AI 加工具

**一句话定位**：`ctx.mcp.tool(def)` 让插件给 AI 注册一个可调用的 MCP 工具 —— AI 客户端连上 cloud-server 的 `/mcp` 就能用；插件卸载，工具即摘。

**属于哪一档**：后台框架能力段（`apps/server/src/serverFramework/mcp.ts`）。

## 用法

```js
// 文件：<数据根>/plugins/demo-mcp/dist/server.js
export const name = 'demo-mcp'

export function apply(ctx) {
  ctx.mcp.tool({
    name: 'demo.echo',
    description: '把输入原样返回；演示给 AI 加一个工具',
    input: { text: 'string' },        // 参数简表：名 → 类型（string / number / boolean）
    required: ['text'],
    handler: async (args) => ({ echo: args.text }),
  })
}
```

## 完整代码

```js
// 文件：<数据根>/plugins/demo-mcp/dist/server.js
// 同目录 package.json 的 plume.server.entry 指向它；入口推荐自包含单文件
// 作用：注册一个 AI 可调用的加法工具 + 一条查看路由

export const name = 'demo-mcp'

export function apply(ctx) {
  ctx.mcp.tool({
    name: 'demo.add',                              // ① 工具名：建议「插件名.动作」防撞名
    description: '把两个数相加（demo 插件注册的演示工具）',   // ② 写好这句 AI 才知道何时用
    input: { a: 'number', b: 'number' },            // ③ 参数简表：参数名 → 类型（可加一句说明，见下）
    required: ['a', 'b'],                           // ④ 必填参数（缺省全可选）
    handler: (args) => ({ sum: args.a + args.b }),  // ⑤ 收校验后的参数，返回可 JSON 化的值
  });

  // 顺手给运维一条查询路由（不是 MCP，普通 HTTP）
  ctx.routes.get('/api/demo-mcp/status', (c) => c.json({ ok: true, tool: 'demo.add' }));
}
```

验证：服务启动后，把 `http://127.0.0.1:8865/mcp` 配给 AI 客户端（如 Claude Desktop、Cursor），工具清单里会出现 `demo.add`；也可以 `npx plume-canvas list-tools` 看内置工具（插件注册的在运行期动态合入）。

## 方法

| 方法 | 签名 | 干什么 |
| --- | --- | --- |
| `tool` | `tool(def: McpToolDef): void` | 注册一个 MCP 工具 |

## 声明形状（`McpToolDef`）

```ts
interface McpToolDef {
  name: string                                  // 工具名（建议 插件名.动作，避免与内置撞名）
  description: string                           // 给 AI 看的一句话（写好这句 AI 才知道何时用）
  input?: Record<                                            // 参数简表；缺省 = 不收参数
    string,
    | 'string' | 'number' | 'boolean'                        // 只给类型
    | { type: 'string' | 'number' | 'boolean'; description?: string }  // 额外带一句说明
  >
  required?: string[]                           // 必填参数名（缺省全可选）
  handler(args: Record<string, unknown>): unknown | Promise<unknown>   // 执行体，返回可 JSON 化的值
}
```

## 每一步在干什么

- **③ 参数为什么是简表**：后台插件入口可能退化到 `data:` URL 加载（也是推荐的自包含单文件形态），引不了 zod 依赖（data: URL 没有相对解析）。所以框架收一个「参数名 → 类型」的朴素简表（只支持 `string` / `number` / `boolean` 三种），再由宿主翻译成 MCP SDK 认识的 zod schema。绝大多数工具够用；复杂 schema 走宿主内置工具。
  想给某个参数补一句说明，把值写成对象：`input: { nodeId: { type: 'string', description: '要改的节点 id' } }`。这句会进 `inputSchema`，Agent 面板悬停工具时显示在参数名下面（和内置工具一致）。
- **② description 是写给 AI 看的**：AI 靠这句话决定什么时候调你的工具。写「做什么、什么时候用、参数含义」，别写「强大灵活」。
- **① 工具名建议带插件前缀**：注册场（`server/mcp-tool`）按 name 为 key，撞名会互相覆盖。统一 `插件名.动作` 形式，如 `demo.add`。
- **⑤ 卸载即摘**：工具登记进注册场、条目归注册方插件；MCP server 是**每请求新建**的（stateless），每次建时现读注册场 —— 所以卸载插件后，AI 客户端下一次请求就拿不到这个工具了。

## 源码出处

| 这篇里的说法 | 真实文件 | 真实行为 |
| --- | --- | --- |
| 简表类型限制 | `apps/server/src/serverFramework/mcp.ts` 的 `McpParamType` / `McpParamSpec` | 类型三选一；可额外带 `description` |
| 工具声明形状 | 同上 `McpToolDef` | name / description / input? / required? / handler |
| 注册落点 | 同上 `createMcpRegistrar` | `field.add(def.name, def, { id: scopeName })` |
| 为什么不用 zod | 同上文件头「形状为什么这么简单」 | 后台入口可能走 data: URL 加载、引不了依赖，收简表由宿主翻译 |
| 每请求现读注册场 | 同上文件头「回收」段 + `listPluginMcpTools` | MCP server stateless，建时现取最新集合 |
| 内置工具清单 | `apps/server/src/mcp/server.ts` 的 `TOOL_LIST` | CLI `list-tools` 打印的就是它 |

## 注意事项

1. **input 类型写了别的**：只认 string / number / boolean，写 object / array 不会被校验也不会报 schema —— 参数实际是简表声明的形状校验，别依赖复杂校验。要写说明只能写 `{ type, description }` 这种形状，`type` 本身仍是三选一。
2. **工具名撞名**：注册场按 name 为 key，同名互相覆盖。带插件前缀。
3. **handler 返回 Promise**：可以 —— 框架 await 它（AI 调用本来就是异步的）。
4. **以为卸载后 AI 还能调**：MCP server 每请求现读注册场，卸载即摘。要下线工具就卸插件，或改 handler 内部逻辑。
5. **`ctx.agent.tool(def)` 是同一个落点**：本项目里 Agent 拿工具的通道就是 MCP，所以两个方法登记进同一张表，只是从"Agent 视角"还是"MCP 视角"称呼。
