---
name: write-provider
description: 写或修改 plume-canvas 后台 provider（<数据根>/providers/ 里丢一个 .js 文件）时使用。覆盖先调查接口再写代码的流程、平台与模型的名称图标、参数控件与预设、同步完成 / 异步轮询 / 取消 / 进度、配置项与多账号、价格计算（按次 / 按秒 / 按 token）与人民币展示，以及写完怎么验。前端插件开发不走这份。
---

# 写一个后台 provider

一句话：往 `<数据根>/providers/` 丢一个 `.js` 文件，后台 3 秒内自动装载。
它的 `actions` 直接出现在画布底栏的模型下拉里，**前端一行都不用改**。

默认数据根是启动目录下的 `.plume`，所以最常见的位置是 `.plume/providers/`。
目录不存在就自己建：缺目录等于「没有 provider」，不报错，也不影响启动。

## 按这个顺序做，不要跳步

每一步都在减少「改完再去画布里试，试一次花一次钱」。

| 步 | 做什么 | 交付物 |
| --- | --- | --- |
| 1 | **调查接口**：读文档、拉模型目录、确认同步还是异步 | 心里有张表：路径、字段、状态值、档位 |
| 2 | **写参数**：把能配的都做成 `fields` | 下拉里每个档位都能点 |
| 2.5 | **声明素材能力**：`caps` 说清收图片 / 视频 / 音频各几个 | 用户拖不进模型不吃的素材 |
| 3 | **写执行**：`submit` / `poll` / `cancel` | 三种返回都有明确分支 |
| 4 | **写价格**：`selectLabel` / `sendLabel` | 改参数价格会变 |
| 5 | **静态验**：脚本 + 接口，不花钱 | 没语法错、动作已注册、价格对得上 |
| 6 | **画布验**：最后才真跑一次 | 产物落到节点上 |

第 1 步最容易省，也最贵。跳过它的代价是：在画布里反复试、反复扣费，
最后才发现字段名写错了。**先看 [references/api-research.md](./references/api-research.md)。**

第 4 步单独一页：[references/pricing.md](./references/pricing.md)。

## 四条硬要求

1. **一个自包含文件**。装载方式是
   `import('data:text/javascript,' + encodeURIComponent(源码))`，没有基准目录。
   写 `import './x.js'` 会直接报 `ERR_UNSUPPORTED_RESOLVE_REQUEST`。
2. **只能引 Node 内置模块**（`node:fs`、`node:crypto`、`node:child_process`…）。
   `hono`、`zod` 这类第三方包同样报 `ERR_UNSUPPORTED_RESOLVE_REQUEST`。
   要发 HTTP 就用全局 `fetch`。
3. **必须导出 `id`、`actions`、`submit`**，可选 `poll` 和 `cancel`。
   `export default {...}` 或具名导出都行（装载器取 `mod.default ?? mod`）。
4. **目录是 `<数据根>/providers`**，不是 `server-plugins`。后者是另一套后台插件机制，
   两套不通用。

## 装载规则（写之前先知道）

- 只认目录**第一层**的普通 `.js` 文件；`_` 或 `.` 开头的跳过；不递归、不跟随软链。
- 每 3 秒比对一次目录签名，存盘就自动重载，不用重启服务。
- 单个文件出错只打一行日志，不影响其它 provider，也不会把服务带崩。
- 同 `provider.id` 后加载的覆盖先前的；`action.id` 全局唯一，同名动作后注册的覆盖。
- 校验只看三样：`id` 是非空字符串、`actions` 是数组、`submit` 是函数，
  且每个 action 有字符串 `id`。**不校验 `title`**，但缺了前端会显示空白。
- 删除的文件名会记进 `deletedFiles`，重启不会再从随包默认平台里补回来。

## 最小可用骨架

```js
// 文件：<数据根>/providers/my-provider.js
export default {
  id: 'my-provider',
  title: '我的平台',
  description: '一句话说清这个平台能生成什么',
  icon: 'doubao',
  config: [
    { key: 'baseUrl', label: '服务地址', type: 'string', default: 'http://localhost:8033',
      description: '留空 = 用默认地址。' },
    { key: 'apiKey', label: 'API Key', type: 'secret', description: '开了鉴权才需要。' },
  ],
  actions: [
    {
      id: 'my-provider:image',
      title: '我的模型 1.0',
      description: '一句人话说明这个模型擅长什么、有什么限制',
      group: '我的平台 · 图片',
      nodeTypes: ['image'],
      needsPrompt: true,
      order: 100,
    },
  ],
  async submit() {
    return { done: true, text: '接通了' }
  },
}
```

要一次看全所有能力，读 [references/demo-provider.js](./references/demo-provider.js)。

## 平台和模型分别写什么

| 写在哪 | 字段 | 作用 |
| --- | --- | --- |
| provider | `title` / `description` / `icon` | 「设置 → 集成 → 平台」里的平台卡片，也是模型图标的兜底 |
| action | `title` / `description` / `icon` | 底栏下拉里的模型行 |
| action | `group` / `order` | 下拉行的副标题、下拉里的排序 |
| action | `nodeTypes` | 只在图片 / 视频 / 音频 / 文本节点上出现；省略 = 都适用 |

名字和图标是最容易做错的一步：标题太长会被截断，图标写错会悄悄回落成通用图。
具体口径、能写哪些图标名、怎么写 SVG / Base64，见
[references/naming-and-icons.md](./references/naming-and-icons.md)。

## 参数控件

- `fields` 每一项是 `{ key, label, description?, type, default, options?, min?, max?, step?, unit?, columns?, kind? }`。
  `type` 是主体：`select` / `grid` / `number` / `string` / `boolean`。
  `kind` 只剩一个 `ratio`（按真实宽高比画的网格）。
- 档位类枚举（分辨率 / 质量 / 格式 / 张数）写 `type: 'grid'`，少数长列表才用 `select`。
- `templates` 是预设，选中时连提示词带参数一起填。
- `panelHtml` 用自带 HTML 顶替参数控件，跑在沙箱 iframe 里。

完整控件表、`columns` 怎么排、`kind: 'style'` 为什么会被过滤，见
[references/fields.md](./references/fields.md)；自定义面板见
[references/panel-html.md](./references/panel-html.md)。

## 配置项与多账号

平台要填的地址、密钥写进 `config`，设置页会按这个数组自动画表单，一个账号一张：

```js
config: [
  { key: 'baseUrl', label: '服务地址', type: 'string', default: 'http://localhost:8033' },
  { key: 'mode', label: '模式', type: 'select', default: 'fast',
    options: [{ label: '快速', value: 'fast' }, { label: '精细', value: 'slow' }] },
  { key: 'apiKey', label: 'API Key', type: 'secret' },
],
```

`type` 六选一：`string` / `text` / `number` / `boolean` / `select` / `secret`。
`secret` 只存服务端，回给界面的是掩码，原样保存回来不会覆盖真值。

运行时从装载器注入的 `__mcProviderConfig` 读值，键是 `config[].key`：

```js
const cfg = typeof __mcProviderConfig === 'undefined'
  ? { accounts: [], values: {}, byId: {}, defaultId: '' }
  : __mcProviderConfig
```

多账号时按 `input.values.__accountId` 选号，取不到再用 `cfg.defaultId`。
完整读写规则、`providers-config.json` 的形状、密钥掩码行为见
[references/config-and-accounts.md](./references/config-and-accounts.md)。

## 同步、异步、进度

`submit` 必须返回三种之一：

- `{ done: true, urls?, text? }` —— 同步做完，立刻终态。
- `{ taskId }` —— 异步，之后每 `pollIntervalMs` 进一次 `poll`。
- `{ error: '原因' }` —— 直接失败。

`poll` 每拍返回 `{ status, progress?, message?, value?, suffix?, progressText?, tail?, partialText?, stats?, waiting?, urls?, text?, error? }`。
三个最容易写错的点：

1. **大数字用 `value` + `suffix`**，`progress` 只画 0–100 的进度条。
   token 数要写 `value: 1234, suffix: 'tokens'`，写到 `progress` 会被夹到 100。
2. **等人时标 `waiting: true`**（验证码、扫码），这一拍耗掉的时间不计入超时。
3. **异步必须声明 `cancel`** 才能出现「取消」按钮；只写函数不声明，按钮不会画出来。

返回空对象 `{}` 会被当成 `taskId: undefined` 一直问到超时；
返回 `undefined` 或直接抛错会立刻判失败。

默认 1500ms 问一次、总超时 5 分钟，动作上写 `pollIntervalMs` / `pollTimeoutMs` 可覆盖
（长视频通常 1500–3000ms / 10 分钟）。细节与完整示例见
[references/execution.md](./references/execution.md)。

## 提示词和素材怎么拿

`input` 的字段：`canvasId`、`nodeId`、`actionId`、`prompts`、`values`、`resources`。

- `prompts` 是分段数组：`{ type: 'tag', value: '<资源 id>' }` 表示引用某个资源，
  `{ type: 'prompt', value: '文字' }` 是普通文字；顺序就是输入框里的顺序。
  **没有 `input.prompt` 这个字段**，要自己把分段拼起来。
- `resources[].url` 在提交前已被宿主解析成 data URL（或绝对地址），可以直接取字节；
  `kind` 是 `image` / `video` / `audio` / `text`，文本素材内容在 `value`。
- 要显示素材名字，从 `resources[]` 里按同一个 `id` 找 `name`。

拼提示词的标准写法（把 tag 换成 `@图片1` 这类平台认的编号）见
[references/execution.md](./references/execution.md) 的「拼提示词」一节。

素材还有一件事必须写：**这个模型到底收哪些**。视频节点本身图片 / 视频 / 音频都能连，
但模型往往只吃一部分。在动作上声明 `caps`，`0` 或省略表示不收：

```js
{
  id: 'my:video',
  caps: { maxReferenceImages: 9, maxReferenceVideos: 0, maxReferenceAudios: 0 },  // 只收图片
}

// 或者直接列类型，比推上限更清楚
{ caps: { accepts: ['image', 'video'] } }
```

声明之后，参考选择态会把不收的节点灰掉，拖拽和上传也会当场拦住并提示原因。
而且**连线和参考卡片会一起标红**：换到不收这种素材的模型后，那条边变红、
卡片右上角出现红色感叹号（悬停变成删除按钮），发送按钮也整颗变红，点下去会说清原因。
但**数量超上限只提醒、不拦发送**：多出来的素材平台会自己裁，卡片是琥珀色提示，
按钮照常可点。只有「模型根本不收这种类型」才挡住发送。
**`text` 不用写**：文本是直接拼进提示词的正文，不是可上传资源，底栏永远放行。
**不写 `caps` 等于不限制**（老 provider 行为不变），所以新写的一定要补。
上限照抄 `GET /v1/media/models` 的 `capabilities.constraints.multi_reference`。

## 价格与下拉标题

动作上声明两个函数，界面就会显示「当前选了什么」和「这次要花多少」：

```js
selectLabel(input) {                 // 参数下拉的标题
  return '5s · 1080p · 16:9'        // 只写参数档位，不写素材张数
},
sendLabel(input) {                   // 发送按钮上的价格
  return '约 ¥' + priceOf(input).toFixed(2)   // 一律写「约」，不报精确金额
},
```

价格必须带「约」（用户 2026-12-03）：这是按定价表估的，实际由平台结算，可能有出入。
写成确定金额会让人以为你承诺了这个价。界面上会原样显示 `sendLabel` 的返回值，
所以「约」由 provider 自己带上 —— 前端会兜底补一次，但别指望它。

按次 / 按秒 / 按 token 三种计价怎么分、Seedance 的官方 token 公式、
为什么连上参考图价格不动、缺档位为什么要显示「—」——全部在
[references/pricing.md](./references/pricing.md)。

## 合格清单

写完一个动作，逐条对一遍。这些都是真实做过、被用户挑出问题的地方。

| # | 要求 | 写错的后果 |
| --- | --- | --- |
| 1 | 尺寸 / 比例用 `kind: 'ratio'` | 普通下拉看不出 16:9 和 9:16 的区别 |
| 2 | 档位类枚举用 `type: 'grid'` | 用户要点开下拉才知道只有三个值 |
| 3 | 声明 `selectLabel` | 标题只剩默认的「参数」二字 |
| 4 | 声明 `sendLabel`，人民币 | 用户点之前不知道要花多少钱 |
| 5 | 分清按次 / 按秒 / 按 token | 把 token 模型写成固定价，改分辨率价格不动 |
| 6 | 价格随该变的输入变 | 拖素材价格不动，用户以为坏了 |
| 7 | token 公式从厂商官方文档抄 | 用中转站的「≈」区间，和账单对不上 |
| 8 | 档位照抄这个模型真实支持的 | 给了不存在的 4K，发出去被拒 |
| 9 | 缺档位返回 `undefined` | 4K 显示成 720p 的钱，差好几倍 |
| 10 | 变体型号用前缀匹配价格 | `-flare` 查不到价，界面一条横线 |
| 11 | 参考图 / 视频上限照抄模型目录 | 用户传超了，站点报错 |
| 12 | 互斥规则写进 `description` | 用户同时传首帧和参考图，直接被拒 |
| 13 | 写 `caps` 声明收哪些素材 | 视频节点能连、模型不吃，发出去才被拒 |
| 14 | 不收的类型写 0 或省略，别留空 | 不写等于不限，什么都让拖进来 |
| 15 | 价格写成「约 ¥x.xx」 | 精确数字像承诺价，和实际扣费对不上 |
| 16 | `caps` 里的上限只做提示，别当硬拦截 | 超一张就整颗按钮变红、完全发不出去，过度反应 |

## 写完怎么验

**先花钱少的，再花钱多的。**

1. 静态检查（语法、字段名、图标名、旧字段写法）：

   ```bash
   node .codex/skills/write-provider/scripts/check-provider.mjs <你的 provider.js>
   ```

2. 文件放进 `<数据根>/providers/`，等 3 秒，后台日志应出现
   `provider 目录已变更，动作清单更新为 N 项`。
3. `GET http://127.0.0.1:8865/api/actions`，能搜到自己的 `action.id`。
4. `POST /api/actions/labels` 验证价格与标题 —— **这一步不花钱**。
5. `icon` 想写平台名时，先用 `GET /api/agent/icons/<写法>` 确认 `matched: true`。
6. 回画布底栏下拉里逐项看：**触发器和列表每一行都要看**，再切到分栏视图看一遍；
   亮色 / 暗色各看一次。
7. 最后才真发一次：同步动作看产物是否落到节点上；异步动作看进度会不会跳、
   「取消」按钮是否只在该出现的动作上出现。
8. 出问题时先看 `GET /api/provider-calls`（见 [references/api-research.md](./references/api-research.md)），
   那里有原始请求和响应，不用猜。

## 常见故障

| 现象 | 先查什么 |
| --- | --- |
| 下拉里没有这个模型 | 日志有没有加载失败；`action.id` 是否和 `GET /api/actions` 一致 |
| 模型行是空白标题 | `action.title` 漏了（校验不查它，但前端要显示） |
| 图标是通用图 | 图标名认不出，或 SVG 缺 `viewBox`；用 `/api/agent/icons/<写法>` 查 |
| 参数控件不出现 | 写了旧 `kind`（`'style'` 会被整条过滤），改用 `type` |
| 进度一直 0% | `poll` 返回了空对象，或 `progress` 没给；首帧可用 `progressDisplay` 定口径 |
| 任务永远 running 到超时 | `submit` 返回空对象；检查每条分支都返回三种之一 |
| 点了取消没反应 | 动作上没声明 `cancel`；`/api/actions` 里 `cancellable` 应为 true |
| 提示词是空的 | 读了 `input.prompt`；改成遍历 `input.prompts` 拼字符串 |
| 跨机器图片裂开 | 返回了对方服务器地址；优先返回 data URL |
| 下拉标题还是「参数」二字 | 动作上没写 `selectLabel`；确认 `GET /api/actions` 里 `hasSelectLabel` 为 true |
| 图片价格是一条横线 | 价格表只写主型号，变体查不到；改成前缀匹配，或把变体补进表 |
| 价格不随参考图变化 | 先查平台口径，可能本就同价；用 `POST /api/actions/labels` 对比 0 张与 1 张 |
| 价格完全不变 | 公式里没用 `input.resources` / `resourceDetails`；或后台量不到尺寸 |
| 价格有数但与账单不符 | 用了中转站「≈X 元/秒」；去厂商计费文档拿真公式（含帧率与宽高口径） |
| 某档位价格离谱 | 该型号不支持这档，价格缺项回落到了别的档；让缺项返回 `undefined` |
| 比例参数是普通下拉 | 没写 `kind: 'ratio'`；必须同时给 `options` |
| 只有两三个选项却是下拉 | 用了 `type: 'select'`；档位类枚举改用 `type: 'grid'` |
| 站点报「字段互斥」 | 首帧 / 参考素材不能同时传；把规则写进 `description` |

## 装到别的项目

本目录就是标准 Agent Skill，可以直接用 `npx skills` 安装：

```bash
# 从仓库安装（默认装到当前项目）
npx skills add imohuan/mini-canvas --skill write-provider

# 装成全局，所有项目都能用
npx skills add imohuan/mini-canvas --skill write-provider -g

# 先看看仓库里有哪些技能
npx skills add imohuan/mini-canvas --list
```

本地改完想先试装，把来源换成目录：`npx skills add ./.codex/skills/write-provider`。
细节见 [references/install-with-skills-cli.md](./references/install-with-skills-cli.md)。

