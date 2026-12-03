---
name: write-provider
description: 写或修改 plume-canvas 后台 provider（<数据根>/providers/ 里丢一个 .js 文件）时使用。覆盖平台与模型的名称、描述、图标，参数控件、预设与 HTML 面板，同步完成 / 异步轮询 / 取消 / 进度显示，配置项与多账号，以及写完之后怎么自测。前端插件开发不走这份。
---

# 写一个后台 provider

一句话：往 `<数据根>/providers/` 丢一个 `.js` 文件，后台 3 秒内自动装载。
它的 `actions` 直接出现在画布底栏的模型下拉里，**前端一行都不用改**。

默认数据根是启动目录下的 `.plume`，所以最常见的位置是 `.plume/providers/`。
目录不存在就自己建：缺目录等于「没有 provider」，不报错，也不影响启动。

## 先走完这五步

1. **问清三件事**：平台叫什么、接哪个接口、模型是同步返回还是异步任务。
2. **照 [references/example-provider.js](./references/example-provider.js) 起步**，
   先用同步回显跑通（能生成、能显示、图标和参数都在）。
3. **再接真实接口**。异步的照 [references/execution.md](./references/execution.md) 写
   `submit` / `poll` / `cancel`。
4. **补名字、描述、图标**。模型标题和图标决定用户能不能在下拉里找到它，
   按 [references/naming-and-icons.md](./references/naming-and-icons.md) 写。
5. **自测**：跑 [scripts/check-provider.mjs](./scripts/check-provider.mjs)，
   再按本文最后一节在真实画布里逐项看一遍。

要一次看全所有能力，读 [references/demo-provider.js](./references/demo-provider.js)。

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

## 参数控件、预设、HTML 面板

- `fields` 每一项是 `{ key, label, description?, type, default, options?, min?, max?, step?, unit?, columns?, kind? }`。
  `type` 是主体，五个值够用：`select` / `grid` / `number` / `string` / `boolean`。
  `kind` 只剩一个 `ratio`（按真实宽高比画的网格）。
- `description` 会显示出来，写一句人话解释这个参数干什么、推荐值是什么。
- `templates` 是预设，选中时连提示词带参数一起填。
- `panelHtml` 用自带 HTML 顶替参数控件，跑在沙箱 iframe 里。

每种控件画成什么样、`columns` 怎么排、`kind: 'style'` 为什么会被过滤，见
[references/fields-and-panels.md](./references/fields-and-panels.md) 与
[references/panel-html.md](./references/panel-html.md)。

## 参数和价格的合格清单

写完一个动作，拿这张表逐条对一遍。这些都是真实做过、被用户挑出问题的地方，
少一条界面上就会出一次「看着像坏了」的效果。

| # | 要求 | 怎么写 | 写错的后果 |
| --- | --- | --- | --- |
| 1 | 尺寸 / 比例用专属控件 | `{ key: 'ratio', kind: 'ratio', type: 'select', options: [...] }` | 普通下拉看不出 16:9 和 9:16 的区别 |
| 2 | 选项少的档位改成宫格 | 分辨率、质量、格式、张数这类枚举写 `type: 'grid'`（`select` 只在选项多到 7 个以上时用） | 用户要点开下拉才知道只有三个值，多一步操作 |
| 3 | 下拉标题自己写 | 动作上声明 `selectLabel(input)`，回 `'1:1 · 4K'` 这种 | 标题只剩默认的「参数」二字，看不出当前选了什么 |
| 4 | 发送按钮显示价格 | 动作上声明 `sendLabel(input)`，回 `'¥0.33'` | 按钮只有图标，用户点之前不知道要花多少钱 |
| 5 | 价格用人民币 | 定价接口是美元就先乘汇率再加手续费，统一 `¥` 开头 | 价格和用户钱包对不上，等于没算 |
| 6 | 分清按次 / 按秒 / 按 token | 先看定价接口的 `unit`，再决定公式（见下） | 把 token 模型写成固定价，改分辨率价格不动 |
| 7 | 价格要随输入变 | 该变的维度（时长、分辨率、参考视频、字数）都要进公式 | 用户拖入素材价格不动，会以为功能坏了 |
| 8 | token 口径写在 provider 里 | 后台量好 `input.resourceDetails`，换算公式留在你自己文件里 | 平台之间算法不同，共用一套公式必然算错 |
| 9 | 型号变体要能查到价 | 价格表按「系列名 + `-` 变体」匹配，不要只写主型号 | 变体型号查不到价，界面显示一条横线 |
| 10 | 公式去模型官方文档找 | 中转站只给「≈0.7 元/秒」这种区间，拿它当公式算不准；去厂商计费页拿真公式 | 价格看着有，跟账单对不上 |
| 11 | 档位照抄这个模型真实支持的 | 用 `GET <baseUrl>/v1/media/models` 看 `capabilities.resolutions`，新型号别复用旧型号的 `fields` | 给了不存在的 4K，选了算不出价、发出去也被拒 |
| 12 | 缺档位给「—」不给替代价 | `table[res]` 查不到就返回 `undefined`，不要 `|| table['720p']` | 4K 显示成 720p 的钱，差好几倍还看不出来 |

第 6 条展开成三种写法：

```js
// 按次：一张图一个价，参考图不额外收（gpt-image 这类）
const price = unitPrice * (1 + feeRate)

// 按秒：输出秒数 × 分辨率单价，参考视频可能切到另一档
const price = seconds * perSecond[resolution] + extraInputFee

// 按 token：输出 token + 输入素材 token，再乘「元 / 百万 token」
const tokens = outputTokens(values) + inputTokens(input.resourceDetails)
const price = (tokens / 1e6) * cnyPerMillion
```

按 token 的视频模型，公式要从**模型厂商的官方计费页**抄，不要从模型名猜，
更不要拿中转站那句「≈0.7 元/秒」当公式。以 Seedance 为例（火山方舟口径）：

```text
token 用量 = (输入视频时长 + 输出视频时长) × 输出宽 × 输出高 × 输出帧率 / 1024
```

宽高和帧率都取**输出**规格（Seedance 恒定 24fps）；参考图片不进公式。
抄完拿官方价格示例对一遍，对不上就是这四项里错了某一项。

**别急着怀疑公式**：连上参考图不涨价，很多时候是平台的真实口径
（比如 Seedance 的图生视频和文生视频同价）。先用 `POST /api/actions/labels` 手动对比
0 张和 1 张，再看换分辨率 / 时长 / 参考视频会不会变。只有该变的维度也不变，才是代码问题。
判定方法和自查步骤见
[references/config-and-accounts.md](./references/config-and-accounts.md) 的「先弄清平台的计费单位」。

第 3、7 条要配着用：价格不随某个输入变化时，就把那个输入的数量写进 `selectLabel`
（例如 `5s · 1080p · 16:9 · 参考图 3`）。用户看到「3 被识别到了」，
再看到价格没动，就能自己判断这是平台口径；看不到就只会觉得坏了。

## 写完怎么验

1. 先跑静态检查（会提示语法错误、字段名写错、图标名认不出、旧字段写法）：

   ```bash
   node .codex/skills/write-provider/scripts/check-provider.mjs <你的 provider.js>
   ```

2. 文件放进 `<数据根>/providers/`，等 3 秒，后台日志应出现
   `provider 目录已变更，动作清单更新为 N 项`。
3. 请求 `GET http://127.0.0.1:8865/api/actions`，能搜到自己的 `action.id`。
4. 日志里出现 `provider 加载失败 <文件>：<原因>`，就是语法错了或没通过校验。
5. `icon` 想写平台名时，先用 `GET /api/agent/icons/<写法>` 确认 `matched: true`。
6. 回画布底栏下拉里逐项看：**触发器和列表每一行都要看**，再切到分栏视图看一遍；
   亮色 / 暗色各看一次。
7. 同步动作看产物是否落到节点上；异步动作看进度数字会不会跳动、
   「取消」按钮是否只在该出现的动作上出现。

## 常见故障

| 现象 | 先查什么 |
| --- | --- |
| 下拉里没有这个模型 | 日志有没有加载失败；`action.id` 是否和 `GET /api/actions` 一致 |
| 模型行是空白标题 | `action.title` 漏了（校验不查它，但前端要显示） |
| 图标是通用图 | 图标名认不出，或 SVG 缺 `viewBox`；用 `/api/agent/icons/<写法>` 查 |
| 参数控件不出现 | 写了旧 `kind`（如 `'style'` 会被整条过滤），改用 `type` |
| 进度一直 0% | `poll` 返回了空对象，或 `progress` 没给；首帧可用 `progressDisplay` 定口径 |
| 任务永远 running 到超时 | `submit` 返回空对象；检查每条分支都返回三种之一 |
| 点了取消没反应 | 动作上没声明 `cancel`；`/api/actions` 里 `cancellable` 应为 true |
| 提示词是空的 | 读了 `input.prompt`；改成遍历 `input.prompts` 拼字符串 |
| 跨机器图片裂开 | 返回了对方服务器地址；优先返回 data URL |
| 价格不随参考图变化 | 先查平台计费口径，可能本就同价；用 `POST /api/actions/labels` 对比 0 张与 1 张，再试参考视频 / 分辨率 / 时长 |
| 价格完全不变 | 公式里没用 `input.resources` 和 `input.resourceDetails`；或素材地址不是本服务地址，后台量不到尺寸 |
| 下拉标题还是「参数」二字 | 动作上没写 `selectLabel`；写了要确认 `GET /api/actions` 里 `hasSelectLabel` 为 true |
| 图片价格是一条横线 | 价格表只写了主型号，变体（如 `-flare` / `-sunburst`）查不到；改成前缀匹配，或把变体补进表 |
| 比例参数是个普通下拉 | 没写 `kind: 'ratio'`；必须在给 `options` 的同时声明它 |
| 只有两三个选项却是下拉 | 用了 `type: 'select'`；档位类枚举改用 `type: 'grid'` |
| 价格有数但和账单对不上 | 用了中转站「≈X 元/秒」的区间当公式；去模型厂商的计费文档拿真公式（含帧率与宽高口径） |
| 选了某个档位价格离谱 | 这个型号根本不给该档位，价格表缺项时回落到了别的档；先核对模型真实支持的分辨率，再让缺项返回 `undefined` |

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
