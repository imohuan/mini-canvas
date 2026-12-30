# ctx.routes · 后端接口

**一句话定位**：`ctx.routes` 是后台插件最常用的能力段 —— 在 `apply(ctx)` 里写一行 `ctx.routes.get(...)`，cloud-server 就多出一个 HTTP 接口；卸载插件，接口自动消失。

**属于哪一档**：后台框架能力段（`apps/server/src/serverFramework/routes.ts`）。

## 用法

```js
// 文件：<数据根>/plugins/demo-routes/dist/server.js
// 同目录 package.json 的 plume.server.entry 指向它；后台入口推荐自包含单文件
export const name = 'demo-routes'

export function apply(ctx) {
  ctx.routes.get('/api/demo/hello', (c) => c.json({ ok: true }))
  ctx.routes.post('/api/demo/echo', async (c) => c.json({ got: await c.req.json() }))
}
```

Handler 就是 Hono 的 `Handler`：`(c, next) => ...`，`c.json(...)` / `c.text(...)` / `c.req.*` 都可用。

## 完整代码

```js
// 文件：<数据根>/plugins/demo-routes/dist/server.js
// 格式：后台插件入口（同目录 package.json 声明 plume.server.entry）
// 作用：演示 ctx.routes 全部常用方法

export const name = 'demo-routes'

export function apply(ctx) {
  // ① 最简单的查询路由
  ctx.routes.get('/api/demo/todos', (c) => c.json({ ok: true, todos: [] }));

  // ② 带校验的创建路由
  ctx.routes.post('/api/demo/todos', async (c) => {
    const body = await c.req.json().catch(() => undefined);
    if (typeof body?.title !== 'string' || !body.title.trim()) {
      return c.json({ ok: false, error: '需要非空 title' }, 400);
    }
    return c.json({ ok: true, title: body.title.trim() }, 201);
  });

  // ③ 路径参数：:id 写在 path 里，c.req.param() 取出来
  ctx.routes.put('/api/demo/todos/:id', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => undefined);
    return c.json({ ok: true, id, body });
  });

  ctx.routes.delete('/api/demo/todos/:id', (c) => c.json({ ok: true, deleted: true }));
}
```

装上后立即可用：`curl http://127.0.0.1:8865/api/demo/todos`。

## 方法

| 方法 | 签名 | 干什么 |
| --- | --- | --- |
| `get` | `get(path: string, handler: Handler, auth?: RouteAuth): void` | 注册 GET |
| `post` | `post(path, handler, auth?): void` | 注册 POST |
| `put` | `put(path, handler, auth?): void` | 注册 PUT |
| `patch` | `patch(path, handler, auth?): void` | 注册 PATCH |
| `delete` | `delete(path, handler, auth?): void` | 注册 DELETE |
| `all` | `all(path, handler, auth?): void` | 所有方法都收（含 HEAD / OPTIONS） |
| `use` | `use(path: string, mw: Handler): void` | 挂中间件（对该 path 前缀生效，先于方法路由执行） |
| `mount` | `mount(prefix: string, app: Hono, auth?: RouteAuth): void` | 挂子应用（按前缀整段转发；子应用路由要在 mount 之前建齐） |
| `adopt` | `adopt(app: Hono): void` | 把已有子应用的路由**逐条摊平**进来（保持原注册顺序） |

### 鉴权默认值

`auth` 可选 `'admin'` / `'public'`（`adopt` 内部用 `'legacy'` 沿用旧前缀表）：

- 不写时：**写方法**（POST / PUT / PATCH / DELETE）默认 `'admin'`，**读方法**（GET / HEAD / OPTIONS）默认 `'public'`；
- 显式 `'public'` 完全放行（适合资源读取、登录接口、SSE）；
- 显式 `'admin'` 读写都要管理令牌 / 登录会话。

完整鉴权规则见 [管理鉴权与请求边界](/cloud-server/admin-auth)。

### mount 与 adopt 的区别

| | `mount(prefix, subApp)` | `adopt(subApp)` |
| --- | --- | --- |
| 注册形态 | 整段转发（剥前缀给子应用） | 逐条摊平进注册场 |
| path | 子应用内写相对路径，前缀统一给 | 子应用里就写全路径 |
| 顺序 | 子应用路由在 mount 前建齐 | 严格保持子应用原序 |

内置后台插件多数用 adopt（内置路由的鉴权走 `legacy` 前缀表，行为与旧版一致，见 [后台插件系统](/cloud-server/server-plugins)）。

## 注册场

条目落在注册场 `server/route`（`ROUTE_FIELD`），键 = `METHOD path`，id = 注册方插件名；
挂载落 `server/route-mount`（`MOUNT_FIELD`），键 = 前缀。两条都可从 `@plume-canvas/...` 引常量名。

## 匹配语义

- **同 method + 同 path：先注册者优先**（与 Hono 原生一致）。不同插件各成一条、互不覆盖；同一插件重复注册同 path 是「替换自己那条」的热更语义。读取取该键下第一条。
- `mount` 整段转发（剥掉 prefix 再交给子应用）。
- `adopt` 严格保持子应用原本的注册顺序（有静态 / 动态同层冲突时，顺序反了静态路由会被吃掉）。

### 这一步在干什么

- **九个方法**：`get` / `post` / `put` / `patch` / `delete` / `all` / `use` / `mount` / `adopt`。除 `use` / `adopt` 外都接可选的第三/第四参 `auth`。
- **注册场归属**：路由条目登记进内核注册场（场名 `server/route`，条目 id = 插件名）——所以卸载插件时这条路由自动从表里移除，不需要任何清理代码。
- **为什么必须在 apply 里同步注册**：Hono 首次收到请求后路由表就冻结（实测报错「Can not add a route since the matcher is already built」），启动时装的路由靠「start 时把注册场一次性翻成 Hono 代理」命中；运行期热装的路由靠 catch-all 兜底代理（`app.all('*')`）现查注册场命中。两条路都只认**注册场里已有的条目** —— 如果你 `setTimeout` 之后再注册，那条路由查不到，请求会 404。

## 源码出处

| 这篇里的说法 | 真实文件 | 真实行为 |
| --- | --- | --- |
| 九个方法（含 use） | `apps/server/src/serverFramework/routes.ts` 的 `RouteRegistrar` | get / post / put / patch / delete / all / use / mount / adopt；方法路由可带 `auth` |
| 鉴权声明默认值 | 同上 `createRouteRegistrar` 的 `add` + `authDeclForRoute` | 写方法缺省 `admin`、读方法缺省 `public`；显式 `public` / `admin` 覆盖；`adopt` 走 `legacy` |
| 注册场与归属 | 同上 `createRouteRegistrar` | `field.add(method + ' ' + path, entry, { id: scopeName })` |
| Hono 冻结三条实测 | 同上文件头 | 冻结报错 / 无反注册 API / catch-all 可行，三条注释原文 |
| 代理与 catch-all | 同上 `flushRoutes` | 启动时翻代理；`hotFallback` 时挂 `app.all('*')` 兜底 |
| 同 path 先注册者优先 | 同上文件头「匹配语义」段 | 取该 key 下第一条；同插件重复注册 = 替换 |

## 注意事项

1. **路由必须在 `ctx.start()` 之前注册**（装载期）。Hono 首次 `fetch` 后路由表冻结；运行期新注册的 path 靠一条 catch-all 兜底代理命中，不改 Hono 路由表。`setTimeout` 里注册路由也一样：注册场里晚出现，请求打不到（404）。
2. **路径会归一**：`normalizePath` 补前导 `/`、去尾斜杠（根除外）。写全前导斜杠更清晰。
3. **在 apply 外面注册**：ctx 还不存在，直接报错。所有注册都进 `apply(ctx)`。
4. **卸载即摘**：条目归注册方插件，卸载自动从注册场移除，代理每次请求现查注册场。想保留就别卸。
5. **兜底类路由（ui 静态 / SPA 回落）必须在插件路由之后挂**，否则 `get('*')` 会把插件路由全吃掉。
