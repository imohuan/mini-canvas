# 平台配置与启停

**一句话定位**：后台的每个平台（provider）都能在「设置 → 集成 → 平台」里看到、开关、填配置；自己放进数据目录的还能删掉，不用改文件也不用重启。

## 平台从哪来（三种来源）

同一个平台页会列出三个位置扫到的平台，靠行上的标记区分：

| 来源 | 放在哪 | 能做什么 | 删不掉的原因 |
| --- | --- | --- | --- |
| 数据目录 | `<数据根>/providers/*.js` | 开关、配置、账号、关模型、删除 | — |
| 插件自带 | `<插件目录>/providers/*.js`（或 `package.json` 的 `plume.providers`） | 开关、配置、账号、关模型 | 它是插件的一部分，删了装回来又会出现 |
| 随包自带 | 安装目录里的 `providers/*.js` | 开关、配置、账号、关模型 | 它随服务发布，重启/升级会补回 |

插件自带的平台装插件就出现、卸插件就消失。随包自带的平台**不再复制**进数据目录，
所以 `.plume/providers` 里只会有你自己放的文件。

三个位置出现同一个平台 id 时，以**数据目录 > 插件自带 > 随包自带**为准，
其余被跳过，服务日志会写明「id 冲突，保留哪个来源」。

需要关掉自带平台时，用它的开关停止加载即可（不用删文件）；只想关几个模型，就在平台的「模型」区逐条关。

## 插件怎么带自己的平台

插件里放一个 `providers/` 目录就行，不用写代码上报：

```
packages/plugins/my-plugin/
├── package.json
├── providers/
│   └── my-platform.js     ← 和放数据目录里的是同一种文件
└── dist/
```

想换个目录或文件名，就在 `package.json` 里声明（只接受插件包内的相对路径）：

```json
{ "plume": { "providers": ["providers/my-platform.js", "extra/another.js"] } }
```

写了 `plume.providers` 就只扫列出来的文件；没写就扫 `providers/*.js`。
发布和从 NPM 安装时，这些文件会跟着插件一起拷过去，平台在别人机器上同样可用。

## 这个功能能做到什么

打开画布右上角的设置，进入「集成 → 平台」，你会看到一张表：

- 每个平台一行：名字、来源、文件名、动作数、启停开关、配置，数据目录里的还有删除；
- 列表上方有一排分类：**全部 / 已启用 / 已停用 / 自带 / 我的**，默认「全部」，每项带数量；
  「自带」= 随包自带 + 插件自带 + 没有文件的内置平台，排序时统一放在用户自己的平台前面；
- 关掉开关 = 该平台的动作立刻从底栏消失，文件还在；再打开就回来；
- 「配置」按平台声明的字段自动画出表单，一个平台可以存多个账号；
- 「删除」只删数据目录里的文件，并记住「别再装回来」；插件 / 随包自带的不给删除按钮；
- 「强制刷新」= 立刻重扫目录，等价于启动时那一遍。

「内置」只指没有文件的平台（例如 Agent 对话），右边不给配也不给删。

## 启停与删除改的是什么

启停、删除、账号配置都记在 `<数据根>/providers-config.json`。启停按**平台 id** 记
（`disabledPlatforms: ['some-platform']`），因为同一个文件名可能同时出现在数据目录和插件里。
配置值用**平铺的点分隔 key**，
相同前缀的 key 天然共用一份值：

```json
{
  "config": {
    "token01.baseUrl": "https://token01.net",
    "token01.apiKey.[0]": "sk-第一个号",
    "token01.apiKey.[1]": "sk-第二个号"
  },
  "platforms": {
    "token01": {
      "accounts": [
        { "id": "main", "name": "主号", "default": true },
        { "id": "backup", "name": "备用" }
      ],
      "title": "Token01 中转站",
      "description": "New API 中转站"
    }
  },
  "defaults": { "图片": "web2api:doubao-image-seedream45" }
}
```

- `pid.field` = 平台通用，所有账号共用一份；
- `pid.field.[n]` = 第 n 个账号；读的时候把同前缀的 `[n]` 聚成数组，某个账号没写就沿用通用值；
- `platforms[pid].accounts` = 账号清单（名字、默认号）；
- `defaults` = 按生成类型存的默认模型（全局，不分平台）。

`disabledPlatforms` 是平台 id 列表；老版本的 `disabledFiles`（文件名）仍然能读，
装载时会按文件名映射回平台，升级后开关状态不会丢。

旧结构（`files[文件名].accounts`）仍然能读；新结构优先。

旧版（v2，只有账号）的结构长这样，仅供参考：

```json
{
  "version": 2,
  "disabledFiles": ["web2api-video.js"],
  "deletedFiles": ["my-old-provider.js"],
  "files": {
    "token01.js": {
      "accounts": [{ "id": "main", "name": "默认", "values": { "baseUrl": "https://token01.net" } }]
    }
  }
}
```

key 是**文件名**而不是平台 id：装载器要先知道文件才能 import，配置注入发生在执行之前。
所以同一个平台做多账号，是在这里加同文件的多个 `accounts`，不是复制文件。

`deletedFiles` 里的名字，重启时不会再从随包自带的默认平台里补回来。

## 平台怎么声明配置项

平台自己的名字、介绍、图标与 `id` / `config` 同级直接写：

```js
// 文件：<数据根>/providers/token01.js
const provider = {
  id: 'token01',
  title: 'Token01 中转站',
  description: 'New API 中转站，提供文本 / 图片 / 音频 / 视频',
  icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">…</svg>',
  config: [ /* 见下 */ ],
}
```

`icon` 支持 SVG 字符串、`data:image/...;base64,...`、或图标名；没写就用平台名首字母兜底。
它既显示在平台管理列表，也作为该平台模型的**兜底图标**（动作图标、品牌图标都认不出时用它）。

平台停用后仍能显示名字/介绍/图标 —— 后台会把这些信息快照进配置，停用时不再读文件。

平台文件里写 `export const config`：

```js
// 文件：<数据根>/providers/my-provider.js
export const config = [
  { key: 'baseUrl', label: '服务地址', type: 'string', default: 'http://localhost:8033',
    description: '留空 = 用默认地址。' },
  { key: 'apiKey', label: 'API Key', type: 'secret', description: '开了鉴权才需要。' },
  { key: 'mode', label: '模式', type: 'select', default: 'fast',
    options: [{ label: '快速', value: 'fast' }, { label: '精细', value: 'slow' }] },
]
```

`type` 六选一：`string` / `text` / `number` / `boolean` / `select` / `secret`。
设置页按这个数组画控件，平台作者不用写任何前端代码。

## 平台的三个可选能力：自算文案、走代理、多账号

### 动作文案钩子：selectLabel / sendLabel

动作上可以给两个**函数**，让平台自己决定「界面显示什么字」（用户 2026-11-17）：

| 钩子 | 显示在哪 | 典型用法 |
| --- | --- | --- |
| `selectLabel(input)` | 参数下拉的标题 | 当前档位，如 `1:1 · 4K` |
| `sendLabel(input)` | 发送按钮内（图标右侧） | 本次花费，如 `¥0.33`（界面会自动加上「约」）|

`input` 里有 `values`（当前参数值）与 `resources`（素材计数），可以用来查价格表、
读配置。函数在**后台执行**，前端只拿到最终字符串（函数过不了 JSON，见
`apps/server/src/routes/actionLabels.ts`）。返回空串 = 回落默认表现。

```js
// 文件：<数据根>/providers/apimart.js（makeAction 里的两条动作各写一份）
selectLabel(input) {
  const v = input.values || {}
  return String(v.size || '1:1') + ' · ' + String(v.resolution || '1k').toUpperCase()
},
sendLabel(input) {
  const p = priceOf(input.values || {})
  return p.cny > 0 ? '¥' + p.cny.toFixed(2) : '—'
},
```

后台路由：`POST /api/actions/labels`，请求体 `{ items: [{ actionId, values, resources, resourceItems }] }`，
返回 `{ ok, items: [{ actionId, selectLabel?, sendLabel? }] }`。单个动作抛错只影响自己那一条。

界面显示花费时会统一写成「约 ¥0.33」（用户 2026-12-03）：这个数是按定价表估的，
实际扣费由平台结算，可能有一点出入。你在 `sendLabel` 里写不写「约」都行 ——
已经写了就不会再叠一层；返回 `—` 表示这次算不出价，界面原样显示，不会变成「约 —」。

### 声明模型收哪些素材：`caps`

画布上的视频节点本身图片 / 视频 / 音频都能连，但**单个模型往往只吃一部分**。
动作上写 `caps` 把能力说清，前端就能当场拦住模型不收的素材：

```js
// 上限写数字；0 或省略 = 这种素材不收
caps: { maxReferenceImages: 9, maxReferenceVideos: 0, maxReferenceAudios: 0 }

// 也可以直接列类型，比推上限更清楚
{ caps: { accepts: ['image', 'video'] } }
```

声明后前端会：把不收的节点在选择态灰掉；拖到参考格/上传本地文件时当场提示
「当前模型不支持视频输入」；已经连着的边变红、卡片出红色感叹号。

两类问题的处理不一样：**类型不收会挡住发送**（按钮整颗变红，点下去说明原因）；
**同类数量超上限只提醒**（卡片琥珀色角标），多出来的素材平台会自己裁，按钮照常可点。

`text` 不用声明 —— 文本是直接拼进提示词的正文，不是可上传的资源，前端永远放行。
不写 `caps` 等于不限制，所以新 provider 都要补。上限照抄模型的
`capabilities.constraints.multi_reference`（`max_images` / `max_videos` / `max_audios`）。

### 参考素材怎么交：`mediaInput` 与 `ctx.media`

平台默认收到的是**宿主转好的 data URL**，旧 provider 不用改。声明 `mediaInput` 可以换成交付方式：

| 取值 | 收到什么 | 适合谁 |
| --- | --- | --- |
| `dataUrl`（默认） | `resources[].url` = 原图 data URL | 老 provider，行为完全不变 |
| `url` | `resources[].url` = 原始资源地址；`resources[].previewUrl` = 压缩后的显示地址 | 想自己控制压缩、上传或本地落盘的 provider |
| `both` | 上面两个，再加 `resources[].dataUrl` | 迁移期过渡 |

声明 `url` 后，`submit(action, input, signal, ctx)` 会拿到第四个参数 `ctx.media`：

| 方法 | 用途 |
| --- | --- |
| `toDataUrl(ref, opts?)` | 读字节并转 data URL；图片会按 `maxSide` / `quality` / `format` 压缩 |
| `toLocalPath(ref, opts?)` | 拿本机路径；带处理参数时返回压缩后的缓存文件 |
| `toUrl(ref, opts?)` | 画布资源转同源地址；可加压缩参数或转绝对地址 |
| `info(ref)` | 读宽高、字节数、MIME |

参考图默认最大边 2048、质量 82。平台配置里可以加这两项让用户改：

```js
config: [
  { key: 'referenceMaxSide', label: '参考图最大边', type: 'number', default: 2048,
    min: 512, max: 4096, step: 128, description: '只压参考图，原图不改。' },
  { key: 'referenceQuality', label: '参考图质量', type: 'number', default: 82,
    min: 40, max: 95, step: 1, description: '数字大更清楚，请求体更大。' },
]
```

推荐写法：优先用 `previewUrl`，拿不到再退回 `url`；`ctx.media` 不存在时保持旧地址。

```js
const ref = r.previewUrl || r.url
const dataUrl = ctx?.media
  ? await ctx.media.toDataUrl(ref, { maxSide: 2048, quality: 82, format: 'webp' })
  : ref
```

原图永远保留：压缩结果只用于本次请求，不会覆盖画布资源目录里的文件。

### 按输入素材计费：`input.resourceDetails`

按 token 计价的模型会把**参考素材**也算进费用：图片按像素面积，视频按「秒 × 宽 × 高 × 帧率」。
界面上只有素材地址，所以底栏会额外上报 `resourceItems`（`[{ kind, url }]`），
后台读字节、量出宽高与时长，再作为 `input.resourceDetails` 交给你的函数：

```js
// input.resourceDetails（量不到的项直接不出现，不要按条数猜尺寸）
[{ kind: 'video', width: 1280, height: 720, durationMs: 10080, bytes: 786090 },
 { kind: 'image', width: 1024, height: 1024 }]
```

- `input.resources` 是**条数**（决定「首尾帧 / 参考图 / 视频生视频」这类档位）。
- `input.resourceDetails` 是**尺寸**（决定输入 token）。两个一起看。
- 量不到就回落到按条数估，别抛错：拿不到数据也得显示一个价。
- 只读本服务的资源地址；外部地址不会被下载（探测函数直接返回空）。

### 计价参考：APIMart 的积分 → 人民币折算

平台按积分扣费，但用户按人民币结算（用户 2026-11-18 要求「统一以人民币为准」）。
`apimart.js` 的做法可以直接抄：

| 项 | 值 | 来源 |
| --- | --- | --- |
| 积分口径 | 10 积分 = 1 美元 | 平台定价页 |
| 汇率 | `usdToCny` 配置项，默认 7.0 | 「平台」页可改，按当期汇率填 |
| 手续费 | `feeRate` 配置项，默认 0.03（3%） | 覆盖充值/支付渠道成本 |
| 显示 | `¥x.xx`（< 10 元两位小数，更大一位） | `fmtCny` |

`价格(人民币) = 积分 ÷ 10 × 汇率 × (1 + 手续费)`。汇率写成配置而不是写死：
汇率天天变，写死会出现「显示价 ≠ 实际扣款」。

### 代理：本机解析错误时的逃生口

有些网络环境会把 API 域名解析到错误的 IP（实测把 `api.apimart.ai` 解析成了
Facebook 网段，直连必超时）。平台可以声明一个 `proxyUrl` 配置项：

```js
{ key: 'proxyUrl', label: '代理地址', type: 'string',
  placeholder: 'http://127.0.0.1:7900',
  description: '可选。HTTP 代理地址。留空 = 直连。' }
```

- **留空 = 直连**，行为与不写这项完全一样；填了才走代理。
- 只支持 **HTTP 代理**（Clash / v2ray 常见形态）：先 `CONNECT` 建隧道，再在隧道里跑 TLS。
  实现见 `apimart.js` 的 `proxyFetch`（Node 内置 http/https/tls，运行环境没有 undici 包，
  用不了 `ProxyAgent`）。
- **踩坑记录（2026-11-18）**：隧道里发请求必须显式补 `Host` 头。用 `createConnection`
  时 Node 不知道目标主机，`Host` 会默认成 `localhost`，Cloudflare 校验不过直接回
  403 Forbidden（HTML）。表现为界面报「返回的不是 JSON（HTTP 403）」。
  修复：`if (!headers.Host) headers.Host = host`。
- 参考图下载这类**取素材**的请求也要走同一条代理，否则出图会卡在「读取参考素材失败」。
- 排查连通性**用免费的接口**（如 `GET /v1/models`），不要用计费的生成接口反复试 ——
  每次都会真实扣费。

## UI 提示（悬停说明）用哪个组件

给底栏 / 面板上的按钮写悬停说明时，分两种情况（用户 2026-11-18 口径：
「不要用浏览器默认的 title 提示」）：

| 场景 | 用什么 | 原因 |
| --- | --- | --- |
| 普通 icon 按钮（不触发其它浮层） | shadcn `Tooltip`（`useUiComponent` 取件，`TooltipProvider + Tooltip + TooltipTrigger as-child + TooltipContent`） | 项目统一的提示样式，可两行（标题 + 描述），不延迟半秒 |
| 按钮同时是 `DropdownMenuTrigger` / `PopoverTrigger` | **不包 Tooltip** | 两个浮层抢同一个锚点，菜单会被定位到屏幕外（2026-11-02、2026-11-18 两次实测：菜单 y=-760 看不见）；此时把说明写进菜单内的 `DropdownMenuLabel` / 行内文字，或用 `title` 兜底 |

`DropdownMenuContent` 里的菜单项需要悬停说明时，`TooltipTrigger as-child` 包住**行内容元素**
（不是菜单项本身），`TooltipContent side="right"`；菜单开合不受影响，实测可用。

嵌套浮层防误关：面板里再开二级下拉时，关闭内层会把焦点甩给编辑器，外层收到
`focus-outside`（真实事件名是 `dismissableLayer.focusOutside`，带命名空间前缀）。
面板宿主在 `focus-outside` 上 `preventDefault()` 即可保住外层（见
`ToolParamGroup.vue` 的 `onOutside`）—— 只拦 pointer 那一支挡不住焦点链。

## 自带的两个火山引擎音频平台

随包自带两个音频平台，名字很像，接口其实不一样：

| 平台 | 接口 | 能干什么 |
| --- | --- | --- |
| 火山引擎 · 音频生成 | 方舟 POST /api/v3/contents/generations，模型 doubao-seed-audio-1-5-261128 | 文本生成音频；参考音频克隆音色；音视频参考（1 段视频 + 最多 6 段音频）给视频配音 |
| 51KIK · 音频生成 | 51KIK 网关，模型 seed-audio-1.0 | 参考音频 + 自然语言描述 |

「火山引擎 · 音频生成」是 1.5：旧版 1.0 用的 openspeech 接口（/api/v3/tts/create，
X-Api-Key / App ID 双头）已经不再使用，两套 Key 也不能混用。

### 填什么

打开 **设置 → 集成 → 平台 → 火山引擎 · 音频生成 → 配置**：

| 配置项 | 必填 | 说明 |
| --- | --- | --- |
| 方舟 API Key | 是 | 方舟控制台「API Key 管理」创建；会以 Authorization: Bearer 发送 |
| 服务地址 | 否 | 默认 https://ark.cn-beijing.volces.com/api/v3 。从 1.0 升级时旧配置项不再沿用，重新填一遍即可 |
| 模型 ID | 否 | 默认 doubao-seed-audio-1-5-261128，也可以填推理接入点 ID |
| 视频公网上传地址 | 要配音时填 | 本地视频先 POST 到这里换公网地址，读返回 JSON 的 url |
| 上传服务 token | 否 | 作为 Authorization: Bearer &lt;token&gt; 发给上传地址 |

### 怎么用

底栏模型下拉里选 **Seed Audio 1.5**，然后按连了什么素材决定走哪条路：

| 连了什么 | 走哪条路 | 提示词怎么写 |
| --- | --- | --- |
| 只有文字 | 文生音频 | 直接写台词和场景；必须写具体台词，纯音乐不支持 |
| 文字 + 音频 | 音频参考（TA2A） | 写 @音频1 指定音色，最多 6 段，总时长不超过 180 秒 |
| 文字 + 视频 | 视频参考（TV2A） | 描述要生成的音频即可，提示词里不能用 @视频 引用 |
| 文字 + 视频 + 音频 | 音视频参考（TAV2A） | 用 @音频1 绑音色，模型按画面节奏给视频配音 |

图片参考（TI2A）这个平台没有开放：接口规定图片不能和音频 / 视频同时传，
而这个动作的目标就是音视频参考，所以 caps 里明确写了不收图片，拖进来会当场被拦住。

参考音频会先用后台本机的 `ffmpeg` 统一预处理成 WAV（24 kHz / 单声道）再提交。
这样画布里的 MP3（宿主默认会标成 `audio/mpeg`）不会被方舟以
`supported audio subtypes: wav, mp3` 拒绝，m4a / ogg 等格式也能直接当参考音频。
转换只产生临时文件，不改画布里的原音频；后台需要安装 `ffmpeg`。

视频必须是方舟能自己下载的公网 http(s) 地址。视频在本地时：

- 配了「视频公网上传地址」→ 先上传换地址，再提交；
- 没配 → 直接报错说明去哪里配，不会先发一个注定失败的请求。

### 产物、价格和限制

- 返回 content.audios[]，可能多条（分轨场景最多 6 条），都会落到画布节点 / 资源库。
- 音频 URL 保存 24 小时、最多下载 100 次，画布会立刻转存，不用担心过期。
- 价格按输出时长（usage.duration_ms）算：文生音频 / 不含视频的参考 1 元/分钟，
  含视频参考 6 元/分钟。按钮上显示的是按提示词字数估的「约 ¥x.xx」。
- 单次输出最长 6 分钟；参考音频每段 2～30 秒、不超过 15 MB；参考视频 4～360 秒、不超过 200 MB。
- 同一模型最多 5 个并发、120 RPM。
- 带视频参考时不要调语速：变速只作用于音轨，画面还是原速，会音画不同步。

## 平台怎么读到填进去的值

装载器会在你的源码前注入常量 `__mcProviderConfig`：

```js
const cfg = typeof __mcProviderConfig === 'undefined' ? null : __mcProviderConfig
const values = (cfg && cfg.byId[accountId]) || cfg?.values || {}
const baseUrl = values.baseUrl || 'http://localhost:8033'
```

| 字段 | 含义 |
| --- | --- |
| `cfg.accounts` | 全部账号 `[{ id, name?, values }]` |
| `cfg.values` | 第一个账号的 values（单账号最常用） |
| `cfg.byId` | `{ 账号id → values }` |

没配过时是空结构（不是 undefined），所以 `?.` + `||` 兜底就够了。

## 多账号怎么用

一个平台常有好几个号（几个中转站、几把 key）。在设置里点「添加账号」，每个账号一个 id、
一份字段值；底栏选动作时可以按账号 id 选，平台从 `input.values.__accountId` 拿到是谁，
再用 `cfg.byId[accountId]` 取对应那套配置。

账号 id 不能重复、不能空 —— 它是选号的键，重复了就会选错人，所以保存前会被拦下。

## 密钥怎么保存

`secret` 类型的值只存在服务端的 `providers-config.json` 里；接口返回给界面的是掩码
（例如 `sk-1…7890`）。把掩码原样保存回去 = 没改，服务端保留原值；只有输入一串新值才会覆盖。

## 调用记录：每次生成到底发了什么

排障时最想知道的是「这次任务实际发出的请求是什么、对方回了什么」。后台会把 provider 发出的
每一次 HTTP 调用记下来，写在 `<数据根>/provider-calls/<jobId>.json`。

设置里打开「集成 → 平台」，右上角切到「调用记录」：

- 列表按时间倒序，一行一次生成：模型名、打到了哪个主机、耗时、成功/失败；
- 点开一行看详情：先是你下单时给的提示词分段与可视化参数，然后是每一次请求的
  URL、状态码、耗时、请求体、响应体；请求头默认折叠；
- `Authorization` / `x-api-key` 一律打码（只留头尾几位），复制出去也不会泄露密钥；
- 参考素材（图片 / 视频 / 音频）在请求体里只留「类型 + 名字 + 地址」，内嵌 base64 缩成摘要，
  所以一个视频参考不会把记录撑到几百 MB。

文件按任务一个一个存，只保留最近 500 条；单条记录里的请求体超过 256KB 会截断并标注。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/provider-calls?limit=50` | 最近的调用记录列表 |
| GET | `/api/provider-calls/:jobId` | 单条详情（含原始请求与响应） |

两个都是只读，和 `/api/history` 同级，不要令牌。

### 把一次记录交给 Agent / 贴进 issue

打开任意一条记录，详情页顶部会显示它的**完整地址**，例如：

```
http://127.0.0.1:8865/api/provider-calls/e4080078-5f41-4820-9b2e-1de9221326bd
```

这个地址不需要令牌，`GET` 一次就拿到 `{ ok, record }` 的完整 JSON，适合直接粘给 Agent。

详情页顶部只有两个复制按钮，和「← 返回记录列表」同一行：

| 按钮 | 复制什么 |
| --- | --- |
| 复制整个内容 | 整份可读文本：下单参数 + 每次请求的地址 / 请求体 / 响应体 / 请求头 |
| 复制链接 | 上面那个 HTTP 地址 |

下面的「下单参数」和每一次请求都是可折叠板块：点标题行收起，再点展开；请求头默认收起。

列表页顶部的那句说明只保留最短一行「原始请求与回复（密钥已打码）」，刷新按钮在同一行右侧。

## 接口一览

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/providers` | 平台清单（含来源 `origin` / 能否删除 `deletable`、声明字段、启停、掩码后的账号值） |
| POST | `/api/providers/reload` | 强制重扫目录 |
| POST | `/api/providers/:file/enable` | 启用 |
| POST | `/api/providers/:file/disable` | 停用 |
| DELETE | `/api/providers/:file` | 删数据目录里的文件；插件 / 随包自带回 **403**，无文件的内置平台回 404 |
| PUT | `/api/providers/:file/config` | 整体替换该文件的账号清单 |

写接口要管理令牌；`GET /api/providers` 与 `/api/actions` 同级，不要令牌。

## 注意事项

- 内置平台（没有文件的那种）既不能配也不能删，接口会明确报错，不会假装成功。
- 插件自带 / 随包自带的平台**可以开关、可以配账号、可以关模型**，只是不能删文件。
- 同名平台按「数据目录 > 插件自带 > 随包自带」只保留一个，其余跳过并在日志里说明。
- 停用只改配置，不动文件；删除才真删文件，且不能再从默认包里补回来。
- 改了账号配置会立刻重载平台，正在跑的任务不受影响，但新下单会读到新值。
- 开发模式（`pnpm -C apps/web dev`）下，实时通道 `/api/kv/events` 由独立插件转发，
  不走 vite 内置代理 —— 内置代理转发这条长响应会卡住响应头，页面进度就不动了。
