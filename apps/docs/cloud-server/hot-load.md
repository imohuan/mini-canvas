# 热装热卸与 NPM 插件

**一句话定位**：不重启服务，把一个后台插件装进去、再卸下来 —— 调试时按本机绝对路径热装（插件调试 / 热重载），或直接从 NPM 安装现成的插件包。这篇讲三种装载形态、热装为什么可行、以及卸载时目录 id 与插件名的对应关系。

## 这篇能让你做什么

读完本篇你会：

- 分得清三种装插件的方式（启动扫描 / 调试热装 / NPM 安装）各自适合什么场景；
- 明白为什么路由必须在 `apply` 里同步注册、卸载为什么能即时生效；
- 用 curl 完整走一遍 NPM「装 → 验证 → 卸 → 验证」与调试「按路径装 → 卸」的循环。

## 具体做法

### 三种装载形态，一张表分清

| 形态 | 怎么发生 | 什么时候用 |
| --- | --- | --- |
| ① 启动时扫插件目录 | 服务启动时扫 `<数据根>/plugins/<插件目录>/` 与随包 `assets/plugins`，读每个插件 `package.json` 的 `plume.server.entry` 装载 | 正常安装的插件随服务启动生效 |
| ② 调试热装（热重载插件） | `POST /api/hot-reload/server/install` 传本机**绝对路径**，当场读文件装进内核 | `pnpm watch` 调试仓库里的插件产物；不改数据根 |
| ③ NPM 安装 | `POST /api/npm-plugins/install` 下载 tarball、把前后端两半落到 `<数据根>/plugins/<目录>/`，后台半当场热装 | 从 npm 装现成插件包（插件管理页走这条） |

三种形态最终都走同一个动作：**把一个 `{ name, apply }` 模块交给内核登记**（启动是 `ctx.plugin(mod)`，热装是 `ctx.runtime.install(mod)`），差别只是「模块从哪来、什么时候来」。

> 没有 `<数据根>/server-plugins/` 平铺目录，也没有 `/api/server-plugins/*` 上传代码接口。后台半和前端半在同一个插件目录里，靠 `package.json` 的 `plume.web.entry` / `plume.server.entry` 区分。

### 热装为什么可行（三条根因）

1. **内核支持运行期装载**：`installPlugin(mod)` / `uninstallPlugin(name)` 是内核提供的运行态方法；宿主通过能力段 `ctx.runtime` 把它们交给热装钩子（`hotLoad.ts` 与插件调试的后台半都从这里拿）。
2. **路由代理每请求现查注册场**：插件路由不是一次性烙进 Hono 的死表，而是每条代理 handler 每次请求都现查注册场 —— 注册场变了，行为立刻跟着变。
3. **Hono 路由表冻死，靠 catch-all 兜底**：Hono 首次请求后路由表冻结，运行期新注册的 path 在 Hono 里没有条目。所以启动时挂了一条 `app.all('*')` 的兜底代理：请求按 `method + path` 现查注册场，命中就调真 handler。这三条合起来（`hotLoad.ts` 文件头注释），热装才真正做到「装完即可用」。

### 用 curl 走一遍 NPM 安装 / 卸载

前提：要装的包已经发布到 npm，且包名前缀在白名单里（默认只允许 `plume-canvas-` 与 `@plume-canvas/`，可用环境变量 `PLUME_NPM_SCOPES` 放宽）。写接口都要管理令牌（`x-admin-token`，见 [管理鉴权](/cloud-server/admin-auth)）。

```bash
# ① 看已安装的 NPM 插件记录
curl http://127.0.0.1:8865/api/npm-plugins/installed

# ② 安装：confirm 必填（安装 NPM 插件 = 以服务端权限运行它的后台半）
curl -X POST http://127.0.0.1:8865/api/npm-plugins/install ^
  -H "Content-Type: application/json" ^
  -H "x-admin-token: <令牌>" ^
  -d "{\"package\":\"@plume-canvas/plugin-demo\",\"confirm\":true}"

# ③ 验证后台半：装完立刻可用（不用重启）
curl http://127.0.0.1:8865/api/demo/hello

# ④ 卸载
curl -X POST http://127.0.0.1:8865/api/npm-plugins/uninstall ^
  -H "Content-Type: application/json" ^
  -H "x-admin-token: <令牌>" ^
  -d "{\"package\":\"@plume-canvas/plugin-demo\"}"

# ⑤ 验证：后台路由立刻失效，前端半刷新页面后消失
curl http://127.0.0.1:8865/api/demo/hello
```

- ① `GET /api/npm-plugins/installed` 读的是 `.npm-installed.json` 来源记录（装了什么、版本、时间、后台半哈希）；另有 `GET /api/npm-plugins/browse|search|readme` 给市场页用。
- ② 安装一般不用 curl 手拼 —— 插件管理页会替你下载、校验并带上 `confirm: true`。
- ③④⑤ 卸载会删掉 NPM 副本目录（只删 `package.json.name` 与包名一致的那份，不动你的源码包）、删来源记录，并当场 `hotUninstallServerPlugin` 把后台半从内核摘掉；下次启动不会复活。

### 调试热装：按绝对路径装卸

插件调试（热重载）插件的后台半注册了两条路由，都声明 `auth: 'admin'`，且只有宿主提供 `ctx.runtime` 时才注册：

```bash
# 按仓库里的构建产物热装（file 必须是绝对路径；id 可选，用于卸载映射）
curl -X POST http://127.0.0.1:8865/api/hot-reload/server/install ^
  -H "Content-Type: application/json" ^
  -H "x-admin-token: <令牌>" ^
  -d "{\"file\":\"D:/Code/Git/mini-canvas/packages/plugins/plugin-node-ui/dist/server.js\"}"

# 卸载：name / id / file 至少给一个，逐个按内核里登记的名字试
curl -X POST http://127.0.0.1:8865/api/hot-reload/server/uninstall ^
  -H "Content-Type: application/json" ^
  -H "x-admin-token: <令牌>" ^
  -d "{\"name\":\"demo\"}"
```

- `file` 只收绝对路径（相对路径的含义取决于服务进程 cwd，容易装错文件）；读文件后走 `data:text/javascript` import，所以调试产物必须是**自包含单文件**。
- 替换语义：先按导出的 `name` 与传入的 `id` 尝试卸载同名旧版本，再装新的；内核里本来没有不算错（第一次安装）。
- **只活在当前进程内存里**：服务重启就没了（它本来就不在插件目录里）。这是调试语义，不是安装语义；要持久化就走 NPM 安装。

### NPM 安装：一条请求背后发生什么

服务端按顺序做这些事（`apps/server/src/routes/npmPlugins.ts` 的 `doInstall`）：

1. **鉴权与确认**：路由要管理令牌；`confirm: true` 必填，否则 400。
2. **包名形状 + 前缀白名单**：默认只允许 `plume-canvas-` / `@plume-canvas/` 开头的包（环境变量 `PLUME_NPM_SCOPES` 可放开），防止装进 npm 上任意包；同时解析包的 `plume.dependencies`。
3. **查 packument** 定版本（缺省 `dist-tags.latest`），并校验插件元数据（`plume.pluginName` + `web.entry` 或 `server.entry`）——不是合法插件就拒装。
4. **下载 tarball**（`npmClient.ts`，默认 30 秒超时）并解包；只接受安全的相对路径条目（`.js` / `.mjs`）。
5. **前后端两半落到同一目录** `<数据根>/plugins/<dirNameOf(pkg)>/`：包名去 scope、`/` 换成 `__`（如 `@scope/plugin-demo` → `scope__plugin-demo`）。`web.entry` 必填；`server.entry` 可选，没声明时按约定退回 `dist/server.js`。同时复制 `plume.assets` 声明的资源目录与 `providers/`（或 `plume.providers` 列表）。改写落盘后的 `package.json`：补 `installable: true`、`npmInstalled: true`，入口改为实际相对路径。
6. **记录来源与哈希**：对后台半文本算 sha256，写进 `<数据根>/plugins/.npm-installed.json` —— 这份哈希是**审计记录**（方便排查装的是哪份代码），不是安装时的安全校验。
7. **热装后台半**：调用 `hotInstallServerPlugin(ctx, pluginsDir, id)`，按落盘后的 `plume.server.entry` 现读现装；装完即时可用。热装失败会回滚同名旧插件并保留错误信息（见 `hotLoad.ts` `installServerPluginFile`）。
8. **前端半**：刷新页面即可见（插件目录动态扫描收录，带 `npmInstalled: true` 标记的副本优先于同名源码包）。

更新（`POST /api/npm-plugins/update`）= 按最新版本重走一遍安装，同样要 `confirm: true`，版本一致返回「已是最新」；`hotInstallServerPlugin` 会先卸同名旧版再装新版，失败回滚。卸载（`POST /api/npm-plugins/uninstall`）会检查反向依赖（别的插件 `plume.dependencies` 是否引用它的 `plume.provides`），通过后只删除包名匹配的 NPM 副本目录、来源记录，并热卸后台半。

### id 与插件名：为什么可能不同

- **id** = 插件目录名 / 来源记录里的落盘目录名，比如 NPM 包 `@scope/plugin-demo` 落盘成 `scope__plugin-demo`；
- **插件名** = 模块里 `export const name`，比如 `demo`。

两者可以不同。热装卸两套实现都在处理这层差异：

- `hotLoad.ts` 的 `hotInstallServerPlugin` 用落盘后的 `package.json` 的 `plume.server.entry` 定位文件，不猜文件名；装载时记下 `id → 真名`。`hotUninstallServerPlugin` 按候选序列摘：装时记下的真名 → 从 id 逐步剥离包前缀（`@plume-canvas/plugin-showcase` → `showcase`、`plume-canvas-plugin-showcase` → `showcase` 等）→ id 本身，摘到就停。
- 插件调试的后台半（`/api/hot-reload/server/uninstall`）按 `name` → `id` → `file` 逐个尝试 `runtime.uninstall`。

## 每一步在干什么

- **路由必须在 apply 里同步注册**：Hono 首次请求后路由表冻结，启动装载的路由靠「start 时一次性把注册场里已有的 path 翻成代理」命中；运行期热装的靠 catch-all 兜底命中。两条路都只认**注册场里已经有的条目** —— 如果在 `apply` 里 `setTimeout` 之后再注册路由，注册场里暂时没有这条，请求就打不到。
- **卸载/重装即时生效**：注册场是活的表。重装（同名插件再次 `install`）会先卸旧再装新；卸载（`uninstall`）让条目连同路由、定时器、私有存储一起消失。
- **`serverPluginsLoaded` 快照怎么保持「活着」**：启动登记的外挂后台插件名存进一个共享数组，`bindHotLoadedTracking(ctx, sink)` 把它绑到热装/热卸上 —— 热装时把名字推进去、热卸时摘掉，而绑定那一刻已在数组里的启动名单**永不摘除**。这样插件自省（`ctx.tryGet('serverPluginsLoaded')`）看到的始终是最新集合。
- **内核按插件名索引**：同名插件第二次 `install` 会报 `Duplicate plugin name`，所以所有热装路径（`hotLoad.ts`、调试热重载）都先卸同名旧版本；核心插件不能动态卸载，替换它会明确失败并保留旧插件。
- **NPM 安装的安全关**（`routes/npmPlugins.ts`）：
  1. 管理令牌（`x-admin-token` 或登录会话）；
  2. `confirm: true` 必填 —— 界面必须让用户看到「以服务端权限运行」并显式确认；
  3. 包名前缀白名单（默认 `plume-canvas-` / `@plume-canvas/`，可用 `PLUME_NPM_SCOPES` 覆盖）；
  4. 包元数据校验（`plume.pluginName`、入口声明）+ 解包条目路径安全（只收包内相对路径的 `.js` / `.mjs`）；
  5. 落盘只写 `<数据根>/plugins/<dirNameOf(pkg)>/`，后台入口由 `plume.server.entry` 决定且拒绝绝对路径 / `..`。

## 源码出处

| 这篇里的说法 | 真实文件 | 真实行为 |
| --- | --- | --- |
| 插件目录布局与 `plume.server.entry` | `apps/server/src/serverFramework/pluginLoader.ts`、`apps/server/src/plugins/pluginRoots.ts` | 扫 `<数据根>/plugins` 与随包 `assets/plugins`；内置插件默认用随包那份，NPM 副本（`plume.npmInstalled: true`）优先 |
| 启动装载 + 失败逐条记录 | `pluginLoader.ts` `loadServerPluginsFromPluginDirs` | 读入口文本 → `importPluginModule`（优先 file URL，退 data URL）→ `isValidServerPlugin` 校验 name/apply |
| 热装可行三根因 | `apps/server/src/serverFramework/hotLoad.ts` 文件头 | 内核支持运行期装载；路由代理现查注册场；Hono 冻死靠 catch-all 兜底 |
| id→真名映射与卸载候选序列 | 同上 `hotInstallServerPlugin` / `hotUninstallServerPlugin` | 按 `plume.server.entry` 找文件；卸载先真名，再剥离前缀，最后 id；摘到就停 |
| 热替换回滚 | 同上 `installServerPluginFile` | 先导入校验新模块，再卸同名旧版装新版；新版失败时恢复旧模块 |
| `serverPluginsLoaded` 活快照 | 同上 `bindHotLoadedTracking` | 热装推入、热卸移除；启动名单永不摘除 |
| 调试热装两条路由 | `packages/plugins/plugin-hot-reload/src/server.ts` | `POST /api/hot-reload/server/install`（`{file(abs),id?}`）与 `/uninstall`（`{file?,id?,name?}`），均 `admin`；无 `ctx.runtime` 时不注册 |
| 调试热装只在内存 | 同上文件头 | 按绝对路径读文件，data: URL import；重启丢失 |
| NPM 前缀白名单 | `apps/server/src/routes/npmPlugins.ts` | 默认 `plume-canvas-` / `@plume-canvas/`；环境变量 `PLUME_NPM_SCOPES` 可覆盖 |
| NPM 路由集合 | 同上 | GET `readme` / `browse` / `search` / `installed`；POST `install` / `update` / `uninstall` |
| 下载与解包 | `apps/server/src/npm/npmClient.ts` | `packument` / `search` / `downloadTarball`（30s 超时），解包用系统 tar |
| 两半落盘 + 哈希记录 | `npmPlugins.ts` `doInstall` | 都落 `<pluginsDir>/<dirNameOf(pkg)>/`；后台半 sha256 记入 `.npm-installed.json` |
| 卸载反向依赖检查 | 同上 `uninstall` | 别的插件 `plume.dependencies` 引用了它的 `plume.provides` → 拒绝卸载 |
| 打包插件资源 | `apps/server/scripts/plugin-assets.mjs` | 把插件构建产物、providers、assets 复制进 `assets/plugins/<dir>/`，写 `dist/web.js` / `dist/server.js` 入口 |

## 常见坑

1. **手工把 `.js` 丢进 `<数据根>/plugins/` 不生效**：加载器只认插件子目录里 `package.json` 的 `plume.server.entry`，且入口路径必须是包内相对路径。至少要有 `<目录>/package.json` + 声明的入口文件。
2. **以为 NPM 装完还要重启才能用后台半**：正常安装会在落盘后立即 `hotInstallServerPlugin` 热装后台半；只有插件包本身没声明 `plume.server.entry`（或没有 `dist/server.js` 兜底），才没有后台能力。
3. **卸载后后台路由还在 / 报幽灵项**：先确认卸载传的是真实包名（`package.json.name`），不是插件名或目录名；卸载只删 `package.json.name` 匹配的 NPM 副本目录。
4. **NPM 装完前端列表里没有**：目录扫描靠落盘的 `package.json` 判定。安装路由会强制补 `installable: true`；如果手工改过那份 package.json 把它关了，列表就不收录 —— 别手工动 NPM 副本的清单。
5. **在 apply 里 setTimeout 再注册路由**：注册场里那条会晚于热装动作出现，catch-all 兜底查不到就 404。路由注册必须同步完成。
6. **以为装 NPM 包只影响前端**：只要包里有后台半，它就会以服务端权限运行 —— 所以 `confirm: true` 必填、包名前缀白名单默认收紧、管理令牌必带，都是同一件事的两面。
7. **调试热装传了相对路径**：`/api/hot-reload/server/install` 只收绝对路径；相对路径会按服务进程的 cwd 解析，很容易装错文件，接口会直接 400。
