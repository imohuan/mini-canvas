# 常见坑（复盘沉淀）

> 插件：可视化节点 node-ui · [返回总览](/plugins/parsed/node-ui/)

**一句话**：这一页是 AI 写界面时最容易踩的几条，都是真机上撞出来的。

## 给 AI 的七条

1. **别去翻项目源码。** 手册给的是**稳定契约**，源码是**实现**、随时会变。
   要"有哪些脚本 / 动作"用运行时接口（`{type:"list"}`、`generation_actions`），或直接看手册尾部那两节（都现读）。
2. **看到"可视化节点 / ui 节点 / 面板"第一个动作是 `canvas_ui_guide`**，
   别和"生成图片"（`generation_*`）混起来：那是调模型出媒体，这是画界面，**两条轨道**。
3. **产物一律走宿主通道**（`CanvasUI.save` / `ctx.save`），
   别自己跨源 `POST /api/canvas/nodes` 当主路 —— 沙箱是不透明源，会**静默失败**。
   **2026-10-20 起**：界面里读画布 / 下单 / 改节点也要走 `CanvasUI.api(path, init)`，
   不要直接 `fetch` —— 后台的请求边界会拒绝 `Origin: null`，而管理令牌不该交给沙箱页面。
4. **新建带后台能力的节点，主动写 `data.uiScripts`**，别指望自动补。
   （`canvas_fn_call` 会替你把这次跑的脚本补上；`CanvasUI.task("名字", …)` 与
   `{ type:"call", name:"名字" }` 两种写法，`canvas_ui_write` 也会扫出来补 ——
   但**只认这台机器上真实存在的脚本名**，写错一个字母就补不上。）
   > 2026-11-26 真机：节点里只有旧的 `_pixelize`，界面按手册调的是 `pixelize`，
   > 而当时的扫描只认 `name:` 写法 —— 声明没补上，用户点「生成」直接 403。
5. **一个节点一份产物**（槽位覆盖）；上游产物会同时出现在"注入素材"和"节点字段"两条路上，
   展示端必须按**干净 URL** 合并去重、按**扩展名**判类型。
6. **改一小块用 `canvas_ui_update`**（old → new），不要整段重写。
7. **长任务把 `runId` 写进节点字段**，刷新后还能接上订阅。

## 开发期撞出来的坑（写实现时别重踩）

| 坑 | 现象 | 修法 |
| --- | --- | --- |
| 上游读的是节点里的旧快照 | 连线全删了，节点右上角还写「上游 图片 1」，看着像写死的假数据 | 上游只认**连线**（2026-11-26 已修：`UiContent.vue` 不再读 `uiUpstream` 快照） |
| 桥接只回调 onChange、不改全局 | 界面现读 `window.__CANVAS_UPSTREAM__` 的话永远拿到页面加载那一刻的值 | `data` 消息要把这两个全局一起改写（2026-11-26 已修，`buildUiBridge`） |
| computed 读的是非响应式 store | 删了连线、`getEdges()` 变了，界面却不重算 | 订阅 `doc.subscribe`，用版本号把它唤醒（`UiContent.vue` 的 `docRev`） |
| 自动补声明只认 `name:` 写法 | 手册教的是 `CanvasUI.task("pixelize", …)`，这个写法扫不出来 → 声明空着 → 用户点「生成」403，而且看上去像登录问题 | 扫描要同时认 `CanvasUI.task("名字", …)`（2026-11-26 已修） |
| `canvas_fn_call` 只给一个 id | 只给画布没节点 / 只给节点没画布 = 写错了，直接报错 | 两个都不给（落到 `fn-probe-default` 草稿画布只验脚本）或两个都给（产物写进那个节点的槽位） |
| 界面里读上游图的像素 | `getImageData` 抛 SecurityError：沙箱是不透明源，图算跨源，画布被污染；加 `crossOrigin="anonymous"` 只会换成 CORS 失败 | 像素运算交给后台脚本（`ctx.file(url)` + node 解码）；界面只负责显示 |
| 手写 `url` 却没写 `outputType`，或用旧字段 `imageUrl` / `uiOutputUrl` | 文件在、右边没端口、下游读不到；旧字段也不会被读取 | 让产物走一次 `save`（界面 `CanvasUI.save` / 脚本 `ctx.save`），它会把槽位 + `url` / `outputType` / `resourceId` 一次写全 |
| 脚本令牌没签 | `ctx.save` 报「需要登录：请在 cloud-client 的登录面板输入密码」—— 连像素运算都跑通了，只挂在保存 | 脚本子进程没有登录 cookie，**必须**由宿主签 `x-task-token`（绑定画布+节点）并传给 `runScript` |
| 依赖声明没并进同一次写盘 | 界面照写、返回值正常，但**声明空着**（之后一点就 403） | 声明必须与 `uiHtml` **同一次写盘**交上去 |
| 页面全屏时把 iframe 复制一份，或者搬进浮层 | 复制等于重启活文档：正在输的内容丢、脚本重跑。搬父级更隐蔽：`moveBefore` 不可用时只能 `appendChild`，而**这一步必然重载文档** —— 用户看到的是「全屏里是另一份文档、输入不互通」 | **原地放大**：iframe 永远待在 `.ui-frame-host` 里，只改它自己的内联样式（`fixed` + 祖先变换的逆矩阵）。一笔 DOM 都不搬（2026-12-04，`nodeUiFullscreen.ts`） |
| 缩小画布后节点里的界面整体偏到右下角 | 卡片框还在原处，内容只露出四分之一：画布缩到 32%（清晰度补偿 2 倍）时，iframe 的绘制起点跑到了宿主中心 | 内联样式表用的键是驼峰的 `transformOrigin`，而 `style.setProperty('transformOrigin', …)` **不报错也不生效**（浏览器退回默认的 `50% 50%`）。写样式前必须把驼峰键转成真正的 CSS 属性名（`transform-origin`）；`applyFrameStyle` 已修（2026-11-28） |
| 把「全屏」做成浏览器原生全屏 | 浏览器全屏会连地址栏一起藏掉；用户要的是页面内铺满，而且 `requestFullscreen` 还会和 F11 打架 | 页面全屏 = iframe 原地铺满 + 自己监听 `Esc`；想连浏览器外壳一起去掉再按 F11（2026-11-27 用户口径，2026-12-04 改实现） |
| 命令靠模块级状态通知组件 | 插件热重载换了模块实例，画布上已挂载的组件还在听旧实例 → 命令静默失效（`j` 有用、`k` 没用） | 命令在节点元素上派自定义事件（`view.queryNodeEl` + `plume-ui:toggle-fullscreen`，见 `nodeUiFullscreen.ts`）；跨模块的「信号 → watcher」在热重载下不可靠 |
| 全屏时逐个祖先写内联 `overflow` / `z-index` | 祖先多、层数深，一旦中途有动画或动画帧写样式就会打架；退出时还要精确回滚（回滚写错就把别处的样式抹掉） | **只注入一条规则**：`:where(:has(iframe.ui-frame.is-page-fullscreen):not(html):not(body))` 一次性覆盖 `overflow` 与 `z-index`，退出时删掉整条规则，一个祖先元素都不碰（2026-12-04 用户指出的第 2 种做法） |
| 用 `position: fixed` 让 iframe 在画布里铺满，却不抵消祖先变换 | VueFlow 的缩放/平移在祖先 `transform` 上，fixed 会以它为包含块：尺寸被夹小、起点偏移，叠上 `overflow:hidden` 直接空白 | 给 iframe 一个**祖先链连乘的逆矩阵**（外层在左、内层在右，并把各层 `transform-origin` 归一到左上）；`fixed` + 视口像素尺寸，再临时放开沿途 `overflow`、抬高祖先 `z-index`。**不要**清祖先 transform（会重置画布坐标） |
| 直接拿 `computed transform` 乘起来用，不管 `transform-origin` | 卡片是 `transform-origin: center`，缩放围绕中心做；只算 M 会漏掉原点偏移，全屏后内容整体缩小并向上跳（实测卡片缩到 62%） | 用 `normalizeTransformOrigin` 把每层换成「围绕左上角」的等价矩阵：`T(-origin) × M × T(+origin)`（2026-12-04） |
| 重建 iframe 只换引用、不摘旧元素 | 旧 iframe 还留在 `.ui-frame-host` 里，和新文档上下叠着 —— 看起来像「节点里有另一份文档」，输入也落在被盖住的那颗上 | 重建前 `stale.remove()`，并让 `ensureFrame` 清理宿主里所有不等于当前引用的 iframe；`pageFullscreen.dom.test.ts` 盯着「始终只有一颗」 |
| 焦点在生成页面里时按 k / Esc / g 没反应 | 按键落在 iframe 文档里，宿主窗口收不到（DOM 事件不跨文档冒泡） | 沙箱桥接把**裸键** `k` / `g`（非输入态）与**任何情况下的** `Esc` 用 `host-key` 消息报给宿主；宿主再按当前状态切全屏 / 退全屏 / 转交画布。带 Ctrl/Cmd/Alt 的组合键不透传，不抢生成页面自己的 Ctrl+K（2026-12-04） |
| 全屏里再按 K 退不出去 | 页面按键透传那条路径只写了「不在全屏时才进」，漏了「全屏时要退」 | 两条入口（宿主键盘 / 沙箱桥接）都必须走 **toggle**，不能写 `if (!fullscreen) enter()`；`pageFullscreen.dom.test.ts` 有一条专打这条路径 |
| 改完代码、刷新页面还是旧行为 | 后台 `/plugins/<id>/<entry>` 发的是**数据根里的安装副本**（`<数据根>/plugins/...`），不是仓库 `dist`；watch 只上报地址，不替换那份副本，刷新多少次都是旧字节 | 先确认 `GET /plugins/<id>/<entry>` 里有没有新代码（如 `rg` 搜新标识符）；没有就把仓库 `dist` 覆盖进安装副本（`plugin-node-ui.js` 与 `web.js` 两份都要），再刷新 |
| 事件派在 `view.queryNodeEl` 返回的元素上，组件却收不到 | 它给的是 **VueFlow 节点外层元素**，组件监听的是内部的 `.ui-home`；DOM 事件只向上冒泡、不会往下传 → 「按 k 一点反应都没有」 | 命令里先 `host.querySelector('.ui-home')` 再派事件（`nodeUiFullscreen.ts`）。测试要**从外层节点元素**发起，不能直接派给 `.ui-home`，否则会假绿 |
| 把 `view.queryNodeEl` 当函数拆下来传走 | 它是 `ViewService` 的实例方法（内部用 `this.viewport`），脱开对象后 `this` 是 undefined → `Cannot read properties of undefined (reading 'viewport')` | 用 `(id) => view.queryNodeEl?.(id) ?? null` 包一层再传；`nodeUiFullscreen.test.ts` 与字段级源码断言都盯着这条 |
| 聚焦参数顺手复用了 F 键的设置 | F 键会避界面条、算节点顶部标题条，框出来是「卡片 + 标题条」；节点快捷键只要「内容四周 50px」 | `j` 直接给 `view.fitTo` 传 `padding: 50` / `includeBars: 'none'` / `includeNodeTopBar: false`（`nodeUiShortcuts.ts`） |
| `canvas_ui_write` 第一版不带 `extra` | 带数据建节点（导入包）**静默丢字段**，节点建出来是空的 | `create(position, extra)` 必须带上 `extra` |
| 轮询中删节点 | 页内 `PAGEERROR [nodeStore] no node` | `writeRuntime` 对不存在的节点**静默跳过**（任务还在跑，只是没地方写进度） |
| 等待比脚本超时短 | 报出来的是"等超时了"，把脚本自己的报错盖掉 | 等待比脚本超时**多留 5 秒** |

## 注意事项

0. **写完先看 `lint` 再看 `canvas_ui_check`**：前者只管这一份 HTML（外链、直接 fetch、
   缺 `onChange`、调了没声明的脚本），后者管整个节点（再加上声明里脚本在不在、有没有说明书、
   产物落没落）。两个都过，才算交付；别让用户替你发现问题。

1. **报错要带"可用的有哪些"**：例如"脚本 scale 里没有导出函数 run（可用的：run2、debug）" ——
   否则调用方只能猜自己写错了哪个字母。
2. **别把能力藏起来**：函数没写说明书**照样列出来**（标一句"没写说明书"），不因为作者偷懒就整个不可见。

| 调试「邀请」按快照算 | 后台明明写了邀请，确认框不弹；或者框里还是上一轮的会话，点「同意」后台回 409 | 邀请在**画布数据**里，组件手里的 `props.data` 是渲染快照。要传 getter（`data: () => props.data`）并订阅 `doc.subscribe` 用版本号顶它重算（2026-11-29 已修） |
| 后台重启后 SDK 每秒刷 404 | 右侧控制台一屏一屏「未知调试会话」，节点看着像一直在连 | 后台的会话表在内存里，重启 / 插件重装就清空。SDK 遇到 404 / 「未知调试会话」要**停下并清凭据**，不能一直重试（2026-11-29 已修，`isSessionGone`） |
| 同一会话重复回执回 409 | 手快点两次「同意调试」，第二条红字 409，看着像功能坏了 | 回执要**幂等**：后台会话表里就是这次 session 时直接返回成功；只有旧会话才拒（2026-11-29 已修） |
