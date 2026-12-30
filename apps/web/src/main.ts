/**
 * 应用入口（浏览器启动用）：挂共享全局 / KV 通道 / 插件重装器，再把 Root 挂到 #app。
 *
 * 库入口是 `src/index.ts`（package.json 的 main/types 指向它）：导出 CanvasApp、
 * APP_PLUGINS、mountCanvasApp 给别的宿主复用。两者用途不同，不要互相替代：
 * - 入口文件（本文件）→ 跑这一版成品应用；
 * - 库入口（index.ts）→ 让别人装进自己的 Vue 应用。
 */
import { createApp } from "vue";
import "./app.css";
/**
 * 富文本编辑器的样式（@ 菜单 / 悬停预览 / 标签行高）**必须由宿主显式引入**。
 *
 * 为什么会有这一行（用户 2026-11-25 实测）：编辑器的 `package.json` exports 指向
 * `dist/prosemirror-editor.es.js`，vite lib 构建把 CSS 抽成独立文件、**不会**随 JS 注入。
 * 只在源码里 `import "./style.css"` 的副作用因此在构建版整个消失 ——
 * `.mention-menu` 失去 `position:fixed`，@ 下拉变成文档流里的静态块，跑到屏幕外；
 * `.preview-box` 同理。排查时最迷惑的是“功能都在、DOM 也在”，只是没有样式。
 *
 * 放在这里而不是 app.css：这是第三方包导出的样式入口，跟着应用入口加载最直白。
 */
import "@plume-canvas/editor/style.css";

// ===== 性能探针（2026-10-15 卡死排查后留档：lt=长任务数 ms=总毫秒 wall=运行秒）=====
// longtask 观察器 + 每 5 秒把最近任务统计写 localStorage（主线程卡死前的数据已落，
// 同源任意标签页可读，供 CDP 不可用时取证。attribution 带容器名，尽量指认来源组件。
//
// 为什么不写 document.title：早先会在下次打开页面时把上一轮统计写进标题（PERF 前缀），
// 用户看到的是「PERF lt=12 ms=4300 wall=95s」这种调试串而不是画布标题（2026-10-30 扫描）。
// 取证要的数据 localStorage 里都有。
//
// 只在 dev 构建启用：生产版不跑 5 秒定时器、不装 PerformanceObserver、不写 localStorage。
if (import.meta.env.DEV) {
  (function perfProbe() {
    try {
      const KEY = 'plume-perf-probe';
      const state = { tasks: [] as Array<{ t: number; d: number; who: string }>, win0: performance.now() };
      const po = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          const anyE = e as unknown as { attribution?: Array<{ containerName?: string; containerSrc?: string }> };
          const a = anyE.attribution?.[0];
          state.tasks.push({ t: Math.round(e.startTime), d: Math.round(e.duration), who: a?.containerName || a?.containerSrc || '?' });
        }
        if (state.tasks.length > 400) state.tasks = state.tasks.slice(-200);
      });
      po.observe({ entryTypes: ['longtask'] });
      (window as unknown as Record<string, unknown>).__readPerfProbe = () => {
        const now = performance.now();
        const total = state.tasks.reduce((s2, t) => s2 + t.d, 0);
        const byWho: Record<string, { count: number; ms: number }> = {};
        for (const t of state.tasks) {
          const k = byWho[t.who] ?? (byWho[t.who] = { count: 0, ms: 0 });
          k.count++; k.ms += t.d;
        }
        const top = Object.entries(byWho).sort((x, y) => y[1].ms - x[1].ms).slice(0, 8);
        return JSON.stringify({ wallSec: Math.round(now / 1000), longTasks: state.tasks.length, longMs: Math.round(total), top });
      };
      setInterval(() => {
        try {
          const now = performance.now();
          const total = state.tasks.reduce((s2, t) => s2 + t.d, 0);
          const snapshot = 'lt=' + state.tasks.length + ' ms=' + Math.round(total) + ' wall=' + Math.round(now / 1000) + 's';
          localStorage.setItem(KEY, snapshot);
          localStorage.setItem('plume-perf-probe-last', snapshot);
        } catch { /* 忽略 */ }
      }, 5000);
    } catch { /* 探针失败不影响应用 */ }
  })();
}
// ===== 探针结束 =====
import "@vue-flow/core/dist/style.css";
import "@vue-flow/core/dist/theme-default.css";
import Root from "./Root.vue";
import { exposeSharedGlobals } from "./sharedGlobals";
import { exposePluginReloader } from "./pluginReload";
import { exposeSharedKvEvents } from "./composables/kvEvents";
import { router } from "./router";
import { adoptInjectedAdminToken } from './adoptInjectedAdminToken'
import { installAuthCredentials } from './authCredentials'

// 托管版后台把令牌注进页面时，在挂载前接住它（见那个文件头的说明）。
adoptInjectedAdminToken();
// 登录凭据（HttpOnly cookie）对所有 /api 请求生效：必须在任何插件发请求之前装好。
installAuthCredentials();

// 先挂共享运行时全局（Vue / PlumeCore / …），再挂载应用 ——
// 外部 UMD 插件（经「插件管理」安装）靠这些全局取依赖，必须在它们加载前就位。
exposeSharedGlobals();

// 共享 KV 实时通道：全应用（含外部插件 bundle）只开**一条** /api/kv/events。
// 不挂这个，首页/画布/插件各自 new EventSource，几条长连接就把浏览器对单个域名的
// 并发额度（6 条）占满，普通请求全部排队 —— 用户看到的是"网页卡住"。
exposeSharedKvEvents();

// 开发便利：把"重装插件"挂成 window 函数（改完插件产物后一句 window.PlumePlugin.reload('style-library') 生效）。
// 函数内部调用时才去取 window.PlumeUI，所以这里宿主还没起也没关系。
//
// 注意：本模块在 build 里也会被打包（发布版安装 plugin-hot-reload 时，它的「重装」按钮
// 转发到 window.PlumePlugin.reload，见 packages/plugins/plugin-hot-reload/src/data/hotReload.ts）。
//
// 想"自动监听、产物一变就重装"：去 设置 → 热重载 里登记链接（见 @plume-canvas/plugin-hot-reload）——
// 那边支持**多条、跨源**的链接，比在这里写死一条同源地址更通用。
exposePluginReloader();

createApp(Root).use(router).mount("#app");

// 调试快捷键只在 dev 构建启用（生产版不挂监听，也不含 debugger 语句）。
if (import.meta.env.DEV) {
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.shiftKey && e.key === "D") {
      debugger;
    }
  });
}

