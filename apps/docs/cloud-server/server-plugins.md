# 后台插件系统：五种能力段

**一句话定位**：后台插件 = 往 cloud-server 里插一块新能力的一段 JS。它和前端插件共用同一颗内核，区别只在：拿到的 `ctx` 上多出 **routes / store / jobs / mcp / agent** 五个「插座」——这就是五种能力段。本篇是这一组的核心篇，其余各篇都从它展开。

## 这篇能让你做什么

读完并照抄本篇的最小例子，你能：

- 写出一个合法的后台插件（`<数据根>/plugins/<插件目录>/` 里的 `package.json` + 后台入口 JS），放进插件目录就能被加载；
- 知道五种能力段各自「管什么、怎么写、什么时候用」；
- 看懂宿主是怎么把插件接进服务的（加载 → 注册 → 回收），以及信任边界在哪。

## 插件长什么样

一个后台插件 = **导出 `name` 和 `apply(ctx)` 的普通 JS 模块**，与前端插件同一形状（都来自 `@plume-canvas/kernel` 的 `PluginModule`）。判定函数 `isValidServerPlugin` 的要求就是这两条：`name` 是非空字符串，`apply` 是函数。

插件只有一种目录布局（`pluginLoader.ts` 文件头）：

```text
<数据根>/plugins/
└── plugin-my-first/               ← 插件目录（一个插件一个子目录）
    ├── package.json               ← plume.web.entry / plume.server.entry 是唯一事实源
    └── dist/
        ├── web.js                 ← 前端半（画布用）
        └── server.js              ← 后台半（本篇主角）
```

`<数据根>/plugins/plugin-my-first/package.json`（只列关键字段）：

```json
{
  "name": "plugin-my-first",
  "version": "0.0.0",
  "type": "module",
  "plume": {
    "pluginName": "my-first",
    "web": { "entry": "dist/web.js" },
    "server": { "entry": "dist/server.js" }
  }
}
```

后台半文件 `<数据根>/plugins/plugin-my-first/dist/server.js`：

```js
// 格式：ESM；导出 name 与 apply(ctx)
// 作用：往后台加一条 GET /api/my-first/hello

export const name = 'my-first'        // ① 插件唯一名（路由归属、卸载回收都认它）

export function apply(ctx) {          // ② 装载时被调一次；ctx 就是能力台
  ctx.routes.get('/api/my-first/hello', (c) =>
    c.json({ ok: true, message: '你好，这是我的第一个后台接口' }),
  )
}
```

- ① `name` 全后台唯一；重复名登记失败（宿主只记一条日志，服务照常起）。
- ② `apply` 里注册的一切——路由、定时器、私有存储、MCP 工具——都挂在**这个插件自己的作用域**上，卸载时自动回收（同一颗内核保证）。
- 硬依赖写法与前端一致：模块级 `export const inject = ['服务名']`，缺了内核让插件停在 PENDING，不会带病启动。
- 入口路径由 `package.json` 的 `plume.server.entry` 声明，不是写死 `dist/server.js`；作者写 `dist/my-server.js` 也一样能加载。只收包内相对路径，绝对路径或带 `..` 的声明会被判失败。

### 后台入口怎么被加载

`pluginLoader.ts` 读入口文件文本后调 `importPluginModule(file, text)`：

1. 优先按**真实文件路径** `import(fileUrl + '?t=<13 位时间戳>')` —— 这样 `import.meta.url` 是 file 方案，插件里用 `createRequire(import.meta.url)` / `fileURLToPath` 能正常工作；
2. 路径 import 被运行器拦下时，退回 `import('data:text/javascript,' + encodeURIComponent(text))`。

所以正常运行时可以按路径加载；但**退化到 data: URL 时没有基准目录**，解析不了相对 import。为兼容两种加载方式，发布到 NPM 的插件应把后台半打成自包含单文件（仓库用构建脚本产出 `dist/server.js`，外部依赖只留宿主确定有的包）。

## 五种能力段（各配一段最小可抄代码）

下面每段都能独立成立；把它们拼进同一个文件，就是一个覆盖全部能力段的后台插件。为简洁，示例路径统一写插件目录（`<数据根>/plugins/demo-xxx/`）。

### ① routes —— 加 HTTP 接口

```js
// 文件：<数据根>/plugins/demo-routes/dist/server.js

export const name = 'demo-routes'

export function apply(ctx) {
  ctx.routes.get('/api/demo/todos', (c) => c.json({ ok: true, todos: [] }));       // 查
  ctx.routes.post('/api/demo/todos', async (c) => {                                // 增
    const body = await c.req.json().catch(() => undefined);
    if (typeof body?.title !== 'string' || !body.title.trim()) {
      return c.json({ ok: false, error: '需要非空 title' }, 400);
    }
    return c.json({ ok: true, todo: { title: body.title.trim(), done: false } }, 201);
  });
  ctx.routes.put('/api/demo/todos/:id', (c) => c.json({ ok: true, id: c.req.param('id') }));    // 改
  ctx.routes.delete('/api/demo/todos/:id', (c) => c.json({ ok: true, deleted: true }));          // 删
}
```

- 可用方法：`get` / `post` / `put` / `patch` / `delete` / `all`（所有方法都收）/ `use`（挂中间件）/ `mount`（挂整个 Hono 子应用）/ `adopt`（把子应用路由逐条摊平进来）。
- 鉴权：不声明时按「写方法要管理令牌、读方法放行」；`ctx.routes.get(path, handler, 'public')` 可显式公开（`'admin'` 则读写都要）。详见 [管理鉴权与请求边界](/cloud-server/admin-auth) 与 [后台路由](/api/server/routes)。
- 路由条目登记进内核注册场（`server/route`），条目 id = 插件名 —— 卸载插件，这条路由自动消失。

### ② store —— 插件私有持久化

```js
// 文件：<数据根>/plugins/demo-store/dist/server.js

export const name = 'demo-store'

export function apply(ctx) {
  const notes = ctx.store.namespace('notes');          // ① 一个插件一个命名空间

  ctx.routes.get('/api/demo/note/:key', async (c) => {
    const v = await notes.get(c.req.param('key'));     // ② 读自己的私有 KV
    if (v === undefined) return c.json({ ok: false, error: '键不存在' }, 404);
    return c.json({ ok: true, value: v });
  });

  ctx.routes.put('/api/demo/note/:key', async (c) => {
    const body = await c.req.json().catch(() => undefined);
    if (body === undefined) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400);
    await notes.set(c.req.param('key'), body);         // ③ 写盘（原子写，跨重启保留）
    return c.json({ ok: true });
  });
}
```

- ① 命名空间名只允许字母数字下划线连字符点，1–64 位（防路径穿越）；文件落在 `<数据根>/plugin-data/<命名空间名>.json`。
- ②③ 命名空间上有 `get` / `set` / `delete` / `keys` / `clear` 五个方法；插件**卸载时整个命名空间文件被清掉**（框架在插件作用域挂了清理副作用），不欠谁的债。

### ③ jobs —— 定时 / 延时 / 事件订阅

```js
// 文件：<数据根>/plugins/demo-jobs/dist/server.js

export const name = 'demo-jobs'

export function apply(ctx) {
  ctx.jobs.every(60000, () => {                       // ① 每 60 秒跑一次（首次等一个周期）
    console.log('[demo-jobs] 心跳', new Date().toISOString());
  });

  ctx.jobs.once(5000, () => {                          // ② 5 秒后跑一次
    console.log('[demo-jobs] 启动 5 秒后的延时任务');
  });

  ctx.jobs.on('ctx:plugin-installed', (payload) => {  // ③ 有插件被热装时收到事件
    console.log('[demo-jobs] 有插件装上来了', payload);
  });
}
```

- ① `every(intervalMs, fn)` 返回带 `cancel()` 的句柄，想提前停就调它；插件卸载时定时器统一清掉，不会留下「幽灵定时器」。
- ② `once(delayMs, fn)` 延时跑一次；`soon(fn)` 下一拍（约 50ms）就跑。间隔最小 50ms（框架会把过小的值抬到 50，防死循环打满 CPU）。
- ③ 这是**进程内**轻量调度：进程重启任务就没了。要跨重启的正式任务用任务系统（`/api/jobs`），别在这里硬扛。

### ④ mcp —— 给 AI 加一个可调工具

```js
// 文件：<数据根>/plugins/demo-mcp/dist/server.js

export const name = 'demo-mcp'

export function apply(ctx) {
  ctx.mcp.tool({
    name: 'demo.add',                                  // ① 工具名，建议「插件名.动作」防撞名
    description: '把两个数相加',                        // ② 给 AI 看的说明（写好它，AI 才知道何时用）
    input: { a: 'number', b: 'number' },               // ③ 参数简表：参数名 → 类型
    required: ['a', 'b'],                              // ④ 必填参数
    handler: (args) => ({ sum: args.a + args.b }),     // ⑤ 执行体：返回可 JSON 化的值
  });
}
```

- ① 参数不用 zod：框架收 `string | number | boolean` 的简表（也可写 `{ type, description? }`），再翻译成 MCP SDK 认识的 schema。
- ② 工具登记进注册场（`server/mcp-tool`），卸载即摘；MCP server 是每请求现读注册场的，所以集合永远是最新的。
- ③ 验证方法：服务开着时把 `http://127.0.0.1:8865/mcp` 配进 AI 客户端，工具清单里会出现 `demo.add`。

### ⑤ agent —— 拦截 / 改写 AI 对话轮次

```js
// 文件：<数据根>/plugins/demo-agent/dist/server.js

export const name = 'demo-agent'

export function apply(ctx) {
  ctx.agent.use(async (turn, next) => {                // ① 每次对话轮次进模型前经过这里
    if (turn.input.text.includes('内部资料')) {        // ② 想拦就别调 next()
      return { blocked: true, response: { ok: false, error: '包含敏感词，已拦截' } };
    }
    turn.input.text = '【已审查】' + turn.input.text;  // ③ 想改就改 turn.input
    return next();                                     // ④ 放行，交给下一个中间件
  }, { order: 10 });                                   // ⑤ order 小者在外层
}
```

- ① 中间件插在 Agent `runtime.run` **之前**（pre-turn）：拿到的 `turn` 里有 `canvasId`、`input.text`、`abortSignal`；返回 `{ blocked: true, response }` 就不进模型。
- ② 不调 `next()` = 拦截；`next()` 放行，洋葱式执行。空链零开销（没有中间件时直接原样进模型）。
- ③ `order` 小者在外层（先执行、后收尾），与前端注册场规则一致。
- ④ `ctx.agent.systemPrompt(text, opts?)` 追加系统提示（独立存在 `server/agent-prompt` 注册场，可传字符串或返回字符串的函数）；`ctx.agent.tool(def)` 注册工具（落点与 `ctx.mcp.tool` 同一张 `server/mcp-tool` 表）。

## 宿主怎么把插件接进来（加载 → 注册 → 回收）

```text
启动时                                          运行期（热装）
──────────                                      ────────────
loadServerPluginsFromPluginDirs(pluginRoots)    NPM 安装：/api/npm-plugins/install
  扫 <数据根>/plugins 与随包 assets/plugins        下载核验 → 落盘到 <数据根>/plugins/<目录>/
  逐个插件目录读 package.json                      → hotInstallServerPlugin(id) 现读入口热装
  按 plume.server.entry 读入口文件              调试热装：/api/hot-reload/server/install
  importPluginModule(file, text)                   传绝对路径 → 直接读文件热装
        ↓                                              ↓
  host.ctx.plugin(模块) 登记（start 之前）       ctx.runtime.install(模块)
        ↓                                              ↓
  ctx.start() → apply(ctx) 逐个跑                路由立即生效（catch-all 现查注册场）
        ↓                                              ↓
  flushRoutes()：注册场里的 path 一次性翻成代理   卸载 → ctx.runtime.uninstall(名)
                                                 路由/定时器/存储全部随作用域回收
```

- 启动装载在 `server.ts` 里做：先 `loadServerPluginsFromPluginDirs(pluginRoots)`，再逐个 `host.ctx.plugin(mod)`，必须在 `start()` 前登记（启动时路由表一次性 flush；运行期新路由靠 catch-all 兜底）。
- 扫描只在 `<数据根>/plugins` 与随包插件目录的**一层子目录**里找插件；跳过名称以 `_` / `.` 开头的目录，不跟随软链、不递归。
- 单插件失败不影响其它：坏入口 / 非法模块记一条 `failures` 日志，服务照常起。
- 对 NPM 安装的插件，没有单独的「上传代码」HTTP 接口；运行期装卸只有 NPM 安装与插件调试（热重载）两条路（见 [热装热卸与 NPM 插件](/cloud-server/hot-load)）。

### 安全边界（照 pluginLoader.ts 注释）

扫目录执行后台入口等于**把任意 JS 当服务端代码执行**，边界是：

1. **谁能写 `<数据根>/plugins` 目录** = 谁能改服务器代码，完全等价；
2. 加载器只扫一层插件目录、不跟随软链、不递归，跳过 `_` / `.` 开头的目录；
3. `plume.server.entry` 只收包内相对路径（拒绝绝对路径与 `..`），防止声明指到插件目录外；
4. NPM 安装的写接口要管理令牌 + `confirm: true`，并受包名前缀白名单与插件元数据校验约束；
5. 单个插件失败不影响其它插件，failure 逐条记日志。

## 每一步在干什么

- **`name` 与 `apply` 缺一不可**：`isValidServerPlugin` 只认这两条；没有 `setup` 兼容分支。provider（平台提供方）有自己的目录和加载器，不是后台插件。
- **能力段挂在 ctx 上、归属挂在插件名上**：`capabilityLayer.ts` 为每个插件作用域各建一套注册器（routes/agent/store/jobs/mcp）；注册时条目 id 写「谁放的」，卸载才摘得干净。
- **注册场是核心机制**：五种段里除了 store 直接落文件，其余都登记进内核注册场（路由 `server/route`、MCP 工具 `server/mcp-tool`、Agent 中间件 `server/agent-mw`、系统提示 `server/agent-prompt`）。注册场按插入序返回条目 —— 同 method + 同 path 时**先注册者优先**，先装的那个赢。
- **启动顺序是硬约束**：插件必须在 `ctx.start()` 之前登记；运行期新装插件的路由靠 catch-all 兜底代理命中。
- **每个插件对应一个目录**：目录名是运行期装卸用的 id；模块里 `export const name` 是插件真名，两者可以不同（卸载按 id 找真名，见热装篇）。

## 插件自带平台（provider）

插件可以在自己的目录里带平台，不用另写代码：

```
<插件目录>/
├── package.json
├── providers/my-platform.js   ← 与放数据目录里的 provider 同一种文件
└── dist/
```

- 没写声明时，服务端扫 `<插件目录>/providers/*.js`；
- 写了 `package.json` 的 `plume.providers: ['providers/a.js']`，就只扫列出的文件（包内相对路径，拒绝绝对路径与 `..`）；
- 平台装插件就出现、卸插件就消失；在「设置 → 集成 → 平台」里标成「插件 · 插件名」，**不能删，但能开关、能配账号、能关模型**；
- 从 NPM 安装时，`providers/` 会跟着插件复制过去（见 `apps/server/scripts/plugin-assets.mjs` 与 `apps/server/src/routes/npmPlugins.ts`）。

平台是文件、不是运行时上报：装载发生在插件代码执行之前，靠扫描才能先知道有哪些平台。

## 源码出处

| 这篇里的说法 | 真实文件 | 真实行为 |
| --- | --- | --- |
| 插件形状 `{ name, inject?, apply(ctx) }` | `apps/server/src/serverFramework/pluginLoader.ts` | `isValidServerPlugin(v)`：name 非空字符串 + apply 是函数 |
| 目录布局与 `plume.server.entry` | `apps/server/src/serverFramework/pluginLoader.ts` + `apps/server/src/plugins/pluginRoots.ts` | 扫 `<数据根>/plugins` 与随包 `assets/plugins`；读各插件 `package.json` 的 `plume.server.entry`；拒绝绝对路径与 `..` |
| 入口 import 方式 | `apps/server/src/serverFramework/pluginLoader.ts` `importPluginModule` | 优先 `import(fileUrl + '?t=<13 位数字>')`；失败退回 `import('data:text/javascript,...')` |
| 五能力段类型声明 | `apps/server/src/serverFramework/capabilityTypes.ts` | `declare module '@plume-canvas/kernel'` 给 PluginCapabilities 补 routes/agent/store/jobs/mcp |
| 每作用域一套注册器 | `apps/server/src/serverFramework/capabilityLayer.ts` | `buildSegments(ctx, scopeName)` 逐段 `createXxxRegistrar(ctx, scopeName)` |
| routes 方法集与鉴权 | `apps/server/src/serverFramework/routes.ts` | `RouteRegistrar`：get/post/put/patch/delete/all/use/mount/adopt；可选 `auth: 'admin' \| 'public' \| 'legacy'` |
| store 命名空间五方法 | `apps/server/src/serverFramework/store.ts` | `namespace(name)` → get/set/delete/keys/clear；文件 `<root>/plugin-data/<ns>.json`；卸载即清 |
| jobs 四方法 | `apps/server/src/serverFramework/jobs.ts` | `every/once/soon/on`，最小间隔 50ms，卸载统一清定时器 |
| mcp 工具简表 | `apps/server/src/serverFramework/mcp.ts` | `McpToolDef { name, description, input?, required?, handler }`，input 值限 string/number/boolean 或 `{type,description?}` |
| agent 中间件与系统提示 | `apps/server/src/serverFramework/agent.ts` | `AgentMiddleware(turn, next)`，blocked 短路，order 小者在外层；`systemPrompt` 存 `server/agent-prompt`，`tool` 落 `server/mcp-tool` |
| 启动扫描 + 登记 + 失败不拖垮服务 | `apps/server/src/server.ts`（③.5 段） | `loadServerPluginsFromPluginDirs(pluginRoots)` → `host.ctx.plugin(mod)`，failure 逐条 warn |
| 运行期热装 / 热卸 | `apps/server/src/serverFramework/hotLoad.ts` | `hotInstallServerPlugin(ctx, pluginsDir, id)` 按 `plume.server.entry` 装载，失败回滚旧模块；`hotUninstallServerPlugin` 按 id 候选名摘除 |
| 信任边界 = 目录可写 | `pluginLoader.ts` 文件头 | 「谁能写数据根下的插件目录」就是信任边界 —— 与「谁能改服务器代码」等价 |

## 常见坑

1. **在 `apply` 外面（模块顶层）注册路由**：模块顶层执行时 ctx 还不存在。所有注册必须写在 `apply(ctx)` 里、且同步完成 —— 异步等回来再注册的路由在启动装载场景下没有代理，会 404。
2. **只放了一个 `.js`，没写 `package.json`**：加载器按插件目录读 `package.json` 的 `plume.server.entry`，没有声明就跳过（不是报错）。手工放插件时目录和清单都要齐。
3. **写了相对 import 又落到 data: URL 加载路径**：退化路径没有基准目录，相对 import 解析不了。要复用代码就打进一个文件（esbuild bundle）。
4. **指望卸载后 store 数据还在**：私有存储是「卸载即清」的刻意设计。想留底就在卸载前自己导出，或写到 `/api/kv` 的公共域（但那是宿主的公共存储，别塞私货）。
5. **MCP 工具名不带插件前缀**：`add` 这种通用名容易和内置或别的插件撞名（注册场按 name 为 key）。统一 `插件名.动作` 形式，如 `demo.add`。
6. **把 provider 当后台插件装**：provider（平台提供方）有自己的目录与加载器（`apps/server/src/providers/load.ts`）。它靠插件目录里的 `providers/` 随插件扫描，不是写在 `dist/server.js` 里。
7. **同 path 的路由谁生效分不清**：注册场按插入序取第一条 —— 先注册者优先。想让你的路由赢，要么先装你的插件，要么换一个不冲突的 path。
