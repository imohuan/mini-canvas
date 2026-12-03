# 后台半（可选）

什么时候需要：要藏密钥、要跨域、要跑十几分钟、要写服务器文件、要注册 MCP 工具。
纯 UI 与浏览器能力**不要**加后台半。

## 包清单

```json
"plume": {
  "server": { "entry": "dist/server.js" },
  "serverPermissions": ["net"]
}
```

后台半必须是**单文件、零第三方依赖**：宿主用 `import('data:text/javascript,…')` 加载，
解析不了裸模块名。Node 内置模块可以，其它全部内联。

```js
// scripts/build-server.mjs
await build({
  entryPoints: ['src/server.ts'],
  outfile: 'dist/server.js',
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
})
```

## 最小后台插件

```ts
export const name = 'my-plugin'

interface ServerCtx {
  routes: {
    get(path: string, handler: (c: any) => Response | Promise<Response>, auth?: 'admin' | 'public'): void
    post(path: string, handler: (c: any) => Response | Promise<Response>, auth?: 'admin' | 'public'): void
  }
  tryGet<T = unknown>(name: string): T | undefined
}

export function apply(ctx: ServerCtx): void {
  ctx.routes.post('/api/my-plugin/run', async (c) => {
    const body = await c.req.json().catch(() => null)
    if (!body) return c.json({ ok: false, error: 'body 不是 JSON' }, 400)
    return c.json({ ok: true })
  }, 'admin')
}
```

## 鉴权：读接口放行、写接口默认要令牌

`apps/server/src/serverFramework/routes.ts` 的规则：

| 声明 | 行为 |
| --- | --- |
| 不写 | 写方法（POST/PUT/PATCH/DELETE）默认 `admin`，读默认 `public` |
| `'admin'` | 读写都要 `x-admin-token` |
| `'public'` | 谁都能调（只放真正公开的内容） |

前端带令牌用 `withAdminToken(headers)`（`@plume-canvas/plugin-sdk`），
不要自己拼头名（`x-admin-token`）。

**不要**把「调第三方 API 的转发接口」声明成 public —— 那等于给全站开了代理。

## 能用什么

- `ctx.routes.*`：注册路由，卸载自动消失。
- `ctx.tryGet('canvasStore' / 'doc' / 'assetStore' / 'canvasResources' / 'kvStore' …)`：
  宿主上架的服务。取不到就返回 `undefined`，要显式报错，不要静默降级。
- `ctx.mcp.tool({...})`：给 AI 用的工具（参考 `plugin-node-ui/src/server/applyTools.ts`）。

## MCP 工具：参数一定要写说明

Agent 面板悬停某个 MCP 工具时，会把参数逐条列在卡片里（名字 / 类型 / 必填 / 说明）。
**只写类型、不写说明，卡片上那一条就是空的** —— 用户看到一半参数有说明、一半光秃秃，
会以为工具坏了（2026-12-03 用户截图报的正是这个）。

`input` 的每个参数支持两种写法，混着用也行：

```ts
ctx.mcp.tool({
  name: 'demo_write',
  description: '写一段内容到节点',
  input: {
    nodeId: { type: 'string', description: '要写的节点 id' },   // 带说明（推荐）
    html: { type: 'string', description: '要写入的完整 HTML' },
    dryRun: 'boolean',                                          // 老写法：只给类型
  },
  required: ['nodeId', 'html'],
  handler: async (args) => ({ ok: true, nodeId: args.nodeId }),
})
```

说明会进 MCP 的 `inputSchema.properties.*.description`；类型仍只认
`string` / `number` / `boolean` 三种（要复杂结构就转成 JSON 字符串传，写进说明里）。
校验命令：直接 `POST /mcp` 发 `tools/list`，看 `inputSchema.properties` 有没有 `description`。

## 与前端通信

前端直接 `fetch('/api/my-plugin/run')`。dev 下 `/api` 由 vite 代理到 8865，
所以**只用同源相对路径**，不要写死端口。

## 调试

- 后台半改了要**重启一次服务**（路由在启动时注册）。
- 用热重载的 watch 上报 `dist/server.js` 绝对路径可免重启热装；
  协议见 `.codex/skills/hot-reload-debug/SKILL.md`。
- 后台产物只活在进程内存里，重启就回到清单里的版本。

## 真实样例

`packages/plugins/plugin-node-ui/src/server.ts`（路由 + MCP + 单文件打包）
与 `scripts/build-server.mjs`。

