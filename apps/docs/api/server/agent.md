# ctx.agent · 后端对话中间件

**一句话定位**：`ctx.agent` 让插件在**每次 AI 对话轮次进模型之前**拦一道 —— 可以改写用户输入（补上下文、脱敏、改提示词），也可以直接拦截不进模型（敏感词、配额用完自己回一句）。注册随插件卸载回收。

**属于哪一档**：后台框架能力段（`apps/server/src/serverFramework/agent.ts`）。

## 用法

```js
// 文件：<数据根>/plugins/demo-agent/dist/server.js
export const name = 'demo-agent'

export function apply(ctx) {
  // ① 进入前加工：给每轮对话补一段上下文
  ctx.agent.use(async (turn, next) => {
    turn.input.text = '[前缀] ' + turn.input.text
    return next()
  }, { order: 10 })

  // ② 直接拦截：命中就回一句，不进模型（不调 next 即拦截；没命中必须 return next() 放行）
  ctx.agent.use(async (turn, next) => {
    if (turn.input.text.includes('敏感词')) {
      return { blocked: true, response: { ok: true, text: '这条不能处理' } }
    }
    return next()
  })

  // ③ 追加一段系统提示词小节（建会话时拼进系统提示词）
  ctx.agent.systemPrompt('请用中文回答。')

  // ④ 给 Agent 加一个工具（落点与 ctx.mcp.tool 相同）
  ctx.agent.tool({ name: 'demo.now', description: '返回当前时间', handler: () => Date.now() })
}
```

## 完整代码

```js
// 文件：<数据根>/plugins/demo-agent/dist/server.js
// 同目录 package.json 的 plume.server.entry 指向它；入口推荐自包含单文件
// 作用：演示 ctx.agent.use 的改写与拦截两种形态

export const name = 'demo-agent'

export function apply(ctx) {
  ctx.agent.use(async (turn, next) => {          // ① 每次轮次进模型前经过这里
    // ② 拦截：不调 next() 就不进模型，自己给响应
    if (turn.input.text.includes('内部资料')) {
      return { blocked: true, response: { ok: false, error: '包含敏感词，已拦截' } };
    }

    // ③ 改写：改 turn.input 就是「进入前加工」
    turn.input.text = '【已审查】' + turn.input.text;

    // ④ 放行：交给下一个中间件（没有就直接进模型）
    return next();
  }, { order: 10 });

  // ⑤ 追加系统提示词小节（建会话时读，不是拼在用户消息前面）
  ctx.agent.systemPrompt('请用简洁中文回答。', { id: 'demo-agent-prompt', title: '简洁中文', order: 50 });
}
```

验证：装上后在画布 Agent 里发一条含「内部资料」的消息 —— 不会调模型，直接收到拦截响应；发普通消息 —— 正常对话，后台日志能看到改写生效。

## 方法

| 方法 | 签名 | 干什么 |
| --- | --- | --- |
| `use` | `use(mw: AgentMiddleware, opts?: { order?: number }): void` | 加一个中间件（order 小者在外层，先执行、后收尾） |
| `systemPrompt` | `systemPrompt(text: string \| (() => string), opts?: { id?: string; title?: string; order?: number }): void` | 往 Agent 系统提示词加一段小节（建会话时读；独立注册场 `server/agent-prompt`） |
| `tool` | `tool(def: McpToolDef): void` | 给 Agent 加一个可调用工具（同 `ctx.mcp.tool` 落点） |

## 形状

```ts
type AgentMiddleware = (
  turn: AgentTurn,
  next: () => Promise<AgentTurnResult>,
) => Promise<AgentTurnResult>

interface AgentTurn {
  canvasId: string
  input: { canvasId: string; sessionId?: string; text: string; images?: string[]; prefs?: unknown }  // 可变
  abortSignal?: AbortSignal
}

interface AgentTurnResult {
  blocked?: true        // true = 本轮被拦截，不进模型
  response?: unknown    // 拦截时给前端的响应
}
```

## 每一步在干什么

- **① pre-turn 位置**：中间件插在 Agent `runtime.run()` **之前** —— HTTP 路由拿到 `{canvasId, text, images, prefs}` 后先跑中间件链，再把加工后的 `input` 交给 runtime。为什么不在生成器内部插：`yield` 不能在嵌套函数里用、中间件需要 `await next()` 的环绕语义（文件头注释原文两条硬障碍）。
- **② 拦截**：返回 `{ blocked: true, response: ... }` 且**不调 next()** —— 后面的中间件和模型都不跑。响应任意可 JSON 化。
- **③④ 改写与放行**：直接改 `turn.input` 的字段（text / images / sessionId / prefs）；`turn.abortSignal` 也能读（做短路判断）。`next()` 是洋葱式 —— 放行后还能在返回前做后处理。
- **⑤ order 排序**：数字小者在外层（先执行、后收尾），与前端注册场规则一致。缺省 0。
- **systemPrompt 是独立小节**：`text` 可以是字符串或返回字符串的函数（函数形式每次建会话时现读，可跟运行期变化）；选项 `id` 同值再注册 = 顶替，`title` 是设置页显示名，`order` 决定小节顺序。小节只在**建会话**时拼进系统提示词，不修改用户消息。
- **空链零开销**：没有插件注册中间件时，链直接返回 `{}`，行为与不加中间件一字不差。
- **回收**：中间件登记在注册场 `server/agent-mw`，系统提示词小节登记在 `server/agent-prompt`；条目都归注册方插件，卸载插件即摘掉（有测试锁）。

## 源码出处

| 这篇里的说法 | 真实文件 | 真实行为 |
| --- | --- | --- |
| 中间件形状 | `apps/server/src/serverFramework/agent.ts` 的 `AgentMiddleware` | `(turn, next) => Promise<AgentTurnResult>` |
| turn 字段 | 同上 `AgentTurn` | canvasId / input（text, images, sessionId, prefs）/ abortSignal |
| pre-turn 两条硬障碍 | 同上文件头 | yield 不能嵌套用；需要 await next() 环绕语义 |
| blocked 短路 | 同上 `runAgentMiddleware` 的 dispatch | 不调 next() → 后面全不跑 |
| order 排序 | 同上 `entries.sort((a, b) => a.order - b.order)` | 小者在外层 |
| 空链零开销 | 同上 `if (entries.length === 0) return {}` | 直接返回不改任何东西 |
| systemPrompt 存独立小节 | 同上 `systemPrompt(text, opts)` | 写入 `server/agent-prompt`，`text` 可为字符串或函数，`id` 可顶替，`order` 排序；建会话时读取 |
| 挂进 Agent 路由 | `packages/plugins/plugin-agent/src/server/routes/plugin.ts` | `agent-sessions` 等后台半插件把 `runAgentMiddleware(ctx, turn)` 传给会话路由 |

## 注意事项

1. **next() 调了两次**：抛「next() 被调用了多次」。一个中间件里只调一次。
2. **以为能流式改模型输出**：不能 —— 中间件在模型调用**之前**，输出侧没有钩子。要后处理输出得在业务层做。
3. **在中间件里做慢操作**：每轮对话都会等它，拖慢所有对话。慢活儿（远程校验）自己加缓存或超时。
4. **blocked 时也调了 next()**：blocked 语义是「不调 next()」。调了又返回 blocked，行为未定义（后面的中间件还是会跑）。
5. **删不掉中间件**：注册场条目随插件卸载回收；运行期没有「单独摘中间件」的 API。想支持 DELETE，就在插件自己的 state 里置 inactive 标记、在中间件里跳过加工。
6. **落点分开**：中间件在 `server/agent-mw`，`systemPrompt` 存在 `server/agent-prompt`（静态文本或函数，建会话时读一次），`tool` 落 `server/mcp-tool`；三者都归注册方插件，卸载即摘。
