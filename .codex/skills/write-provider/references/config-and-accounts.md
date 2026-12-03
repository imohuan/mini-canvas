# 配置项与多账号

平台要填的服务地址、API Key、模式这类东西，写进 `config` 就不会再写在源码里。
设置页会按这个数组自动画表单，一个账号一张卡片。

## 一、声明配置项

`config` 和 `id` / `actions` 同级：

```js
export default {
  id: 'my-provider',
  title: '我的平台',
  config: [
    {
      key: 'baseUrl', label: '服务地址', type: 'string',
      default: 'http://localhost:8033', placeholder: 'http://localhost:8033',
      description: '留空 = 用默认地址。',
    },
    {
      key: 'apiKey', label: 'API Key', type: 'secret',
      description: '开了鉴权才需要，只存在服务端。',
    },
    {
      key: 'mode', label: '模式', type: 'select', default: 'fast',
      options: [{ label: '快速', value: 'fast' }, { label: '精细', value: 'slow' }],
    },
    { key: 'retry', label: '失败重试次数', type: 'number', default: 1, min: 0, max: 5 },
  ],
  actions: [ /* ... */ ],
  async submit() { /* ... */ },
}
```

`type` 六选一：

| type | 画成 | 说明 |
| --- | --- | --- |
| `string` | 单行输入框 | 地址、用户名这类短文本 |
| `text` | 多行文本域 | 长提示词、额外说明 |
| `number` | 数字输入框 | 可加 `min` / `max` / `step` |
| `boolean` | 开关 | 按布尔值存 |
| `select` | 下拉 | 必须配 `options` |
| `secret` | 密码框 | 界面只回显掩码 |

`description` 会显示在字段下面，写一句「留空会怎样」就够了。

## 二、运行时怎么读值

装载器会在源码**最前面**注入一个常量 `__mcProviderConfig`：

```js
const cfg = typeof __mcProviderConfig === 'undefined'
  ? { accounts: [], values: {}, byId: {}, defaultId: '' }
  : __mcProviderConfig

// cfg.accounts  [{ id, name?, default?, values }]   全部账号
// cfg.values    第一个账号的 values                  单账号最常用
// cfg.byId      { 账号id → values }                  按号取
// cfg.defaultId 被标成「默认」的账号 id
```

为什么要 `typeof` 兜底：直接 import 源文件跑单测时这个常量不存在，
不兜底会直接 `ReferenceError`。

处理多账号的标准函数（照抄即可）：

```js
function injected() {
  return typeof __mcProviderConfig === 'undefined'
    ? { accounts: [], values: {}, byId: {}, defaultId: '' }
    : __mcProviderConfig
}

/** 本次任务用哪套配置：选中的号 → 默认号 → 第一个号 */
function accountValues(values) {
  const inj = injected()
  const picked = values && typeof values.__accountId === 'string' ? values.__accountId : ''
  if (picked && inj.byId && inj.byId[picked]) return inj.byId[picked]
  const fallback = inj.defaultId && inj.byId && inj.byId[inj.defaultId]
  if (fallback) return fallback
  const first = (inj.accounts || [])[0]
  return (first && first.values) || inj.values || {}
}
```

在 `submit` 里这样用：

```js
async submit(action, input) {
  const v = accountValues(input.values)       // 配置值
  const baseUrl = String(v.baseUrl || 'http://localhost:8033').replace(/\/+$/, '')
  const key = String(v.apiKey || '')
  const res = await fetch(baseUrl + '/v1/images', {
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: promptText(input) }),
  })
}
```

关键点：**参数值在 `input.values`，配置值在 `__mcProviderConfig`，两边不是同一个东西。**
`input.values.__accountId` 是宿主在提交时自动塞进去的「这次用哪个号」，
不是用户填的普通参数 —— 它不在 `fields` 里，也不用你声明，**不要**把它写进 `fields`。

## 三、不要做的事

1. **不要把密钥写死在源码里**。写死的话，文件一分享出去 key 就跟着走了。
2. **不要每次调用都重读文件**。配置已经注入成常量了，直接读。
3. **不要用 `process.env` 当主路径**。环境变量可以留作兜底（老部署兼容），
   但平台的正式配置应该走 `config`，用户才能在界面里改。
4. **不要让读配置抛错**。没配过时注入的是空结构，用 `||` / `??` 兜底就行。

## 四、配置文件长什么样

值存在 `<数据根>/providers-config.json`，是**平铺的点分隔 key**：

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
      ]
    }
  },
  "defaults": { "图片": "web2api:doubao-image-seedream45" }
}
```

| key | 含义 |
| --- | --- |
| `pid.field` | 平台通用，所有账号共用一份 |
| `pid.field.[n]` | 第 n 个账号的值，覆盖通用值 |
| `platforms[pid].accounts` | 账号清单（id、名字、默认号） |
| `defaults` | 按生成类型存的默认模型（全局） |

`pid` 是平台 id；读配置时按「同前缀」聚成数组。
某个账号没写 `apiKey` 就沿用通用的那份。

写这个文件不用你来做 —— 管理页会写。你只要保证 `config[].key` 和读的时候用的键一致。

## 五、密钥的掩码行为

`type: 'secret'` 的值**只存在服务端**，`GET /api/providers` 回给界面的是掩码
（例如 `sk-1…7890`）。

- 把掩码原样保存回去 = 没改，服务端保留原值。
- 输入一串新值才会覆盖。
- 所以在 provider 里拿到的 `apiKey` 始终是明文真值，不会拿到掩码。

## 六、多账号在界面上怎么出现

一个文件可以在 `platforms` 里配多个账号。当动作的 `accounts` 多于一个时，
底栏的模型行右侧会出现「账号」二级菜单，选中后 `input.values.__accountId` 就是那个 id。

账号 id 不能重复、不能为空 —— 它是选号的键，重复就会选错人，保存前会被拦下。

## 七、可选：下拉标题和发送按钮上显示文字

动作可以声明两个**函数**，让平台自己决定「界面显示什么字」：

| 钩子 | 显示在哪 | 例子 |
| --- | --- | --- |
| `selectLabel(input)` | 参数下拉的标题 | `'1:1 · 4K'` |
| `sendLabel(input)` | 发送按钮内（图标右侧） | `'¥0.33'` |

`input` 里有 `values` / `labels` / `summary` / `resources`（按 kind 的计数），
适合做价格表、档位摘要。函数在后台执行，前端只拿到最终字符串。

### 按 token 计费：用 `input.resourceDetails`

有的模型按输入素材的 token 算钱（图片按像素面积，视频按「秒 × 宽 × 高 × 帧率」）。
这些数字界面拿不到，得后台量：底栏把参考素材的地址报给 `POST /api/actions/labels`，
后台读字节、用 `probeMedia` 解出宽高 / 时长，再作为数组交给你的函数：

```js
// input.resourceDetails 的样子（取不到的项直接没有，不要按条数猜尺寸）
[{ kind: 'video', width: 1280, height: 720, durationMs: 10080, bytes: 786090 },
 { kind: 'image', width: 1024, height: 1024 }]
```

写价格时把两类都算进去：出片本身的费用 + 输入素材折算的 token。
只认 `kind === 'image' | 'video'` 的项，`audio` 和文本不要硬套公式。
量不到尺寸时回落到按条数估，不要抛错（拿不到数据也得能显示一个价）。

注意：`input.resources` 只是「条数」，`input.resourceDetails` 才是「尺寸」。
两个都要看 —— 条数决定档位（例如首尾帧 vs 参考图），尺寸决定 token。

```js
selectLabel(input) {
  const v = input.values || {}
  return String(v.size || '1:1') + ' · ' + String(v.resolution || '1k').toUpperCase()
},
sendLabel(input) {
  const p = priceOf(input.values || {})
  return p > 0 ? '¥' + p.toFixed(2) : '—'
},
```

返回空串 = 回落默认表现。单个动作抛错只影响它自己那一条。
前端只在看到 `hasSelectLabel` / `hasSendLabel` 时才发 `POST /api/actions/labels`。

### 先弄清平台的**计费单位**，再写价格（最容易猜错的一步）

写价之前必须回答两个问题，答错了界面看着「没反应」，用户会以为是 bug：

1. **按次 / 按秒 / 按 token？**
2. **哪些输入会改变价格？**

拿到定价接口后**先看 `unit` 字段**，不要凭模型名猜。真实例子（token01）：

| 模型 | `unit` | 价格随什么变 | 不随什么变 |
| --- | --- | --- | --- |
| gpt-image-2.6 | 每张固定价 | 只有张数 | 参考图、分辨率都不加价 |
| Seedance 2.0 / 2.5 | `per_million_tokens` | 分辨率、时长、**参考视频时长** | **参考图片**（`i2v` 与 `t2v` 同价） |
| Seedance 超分 | `per_second` | 目标分辨率、时长 | 参考素材 |
| MiniMax H3 | `per_second` | 分辨率、时长、**第 6 张起的参考图**、参考视频 | 前 5 张参考图免费 |
| speech-2.8 / seed-tts | `per_10k_chars` | 文字字符数 | 参考音频 |
| IndexTTS-2 | `per_second` | 生成音频时长 | 文字长度只影响时长 |

**关键认知：连上参考图却不涨价，常常是平台的真实口径，不是代码坏了。**
Seedance 2.5 的 `i2v`（图生视频）和 `t2v`（文生视频）是同一个价；
只有传**参考视频**才会落到更便宜的 `v2v` 档。所以「拖图进去价格纹丝不动」是对的，
换成参考视频才会变。写价格前一定去定价接口把这个对照表核出来，并写进代码注释。

### 中转站只给「约」，真正的公式要去模型官方文档找

中转站（token01 这类 New API 站点）的价格接口只有两条信息：
`unit`（按次 / 按秒 / 按 token）和一个**粗略的区间**（`group_notes` 里写着「≈0.70 元/秒」）。
拿它当公式会算不准 —— 那个「约」是把若干典型尺寸平均出来的，不是单价。

**输入素材怎么折算 token，必须去模型厂商的官方计费文档查。** 以 Seedance 为例
（火山方舟「模型价格」页，2026-12-03 核对）：

```text
每条视频价格 = token 单价 × token 用量
token 用量   = (输入视频时长 + 输出视频时长) × 输出宽 × 输出高 × 输出帧率 / 1024
```

四个容易理解错的地方：

| 点 | 正确做法 |
| --- | --- |
| 宽高 | 用**输出的**分辨率和比例算，不是输入素材自己的尺寸 |
| 帧率 | Seedance 固定 24fps（写成常量，别从素材里读） |
| 输入视频时长 | 素材不足 4 秒按 4 秒算；量不到时长就不加，不要按条数瞎乘 |
| 参考图片 | **完全不计费**，一张 1024×1024 的图不该往公式里塞任何 token |

算完拿官方价格示例对一遍再收工。比如 Seedance 2.5、16:9、输出 5 秒、
输入不含视频，官方给的单价是 480p ¥3.36 / 720p ¥7.56 / 1080p ¥18.71；
你算出来的数应该在同一量级、差不到一分钱。对不上就是下面某一项错了：
分辨率取错档、帧率写成 30、把参考图的像素当 token 加了进去。

还有一种「最低用量」：Seedance 带输入视频时，token 用量不足下限会按下限收。
这种预估公式拿不到下限表时，宁可标注「预估值」，也不要在代码里编一个数字。

### 档位表只能照抄「这个模型真实支持的」

同一个系列的不同型号，支持的档位可以完全不一样。token01 的 `/v1/media/models` 里：

| 模型 | 分辨率 |
| --- | --- |
| Doubao-Seedance-2.0 | 480p / 720p / 1080p / 4k |
| Doubao-Seedance-2.5 | 480p / 720p / 1080p（**没有 4K**） |
| Doubao-Seedance-2.5-flash | 480p / 720p |
| Seedance2.0-chaofen | 720p / 1080p / 4k |
| Seedance2.5-chaofen | 720p / 1080p（**没有 4k**） |
| magi-2 | 1080p |

**别为了省事让新型号复用旧型号的 `fields`。** 多给一个不存在的档位，用户选了会：
价格算不出来、发出去被站点拒绝，两头都不对。
查法：`GET <baseUrl>/v1/media/models`，看目标模型 `routes[].request_spec.capabilities.resolutions`。

### 价格查不到时给「—」，不要悄悄换成别的档位价

```js
const perMillion = table[res] ?? (res === '480p' || res === '720p' ? table['720p'] : undefined)
if (!Number.isFinite(perMillion)) return undefined   // 显示成「—」
```

以前写的是 `table[res] || table['720p']`，缺档位时会拿 720p 的单价顶上，
界面上照样显示一个数字，看着像算对了，实际差好几倍。宁可空着，也不能给假数。

### 价格没变化时，先这样自查

1. `POST /api/actions/labels` 手动发一次，对比 `resources.image` 0 与 1 的返回；
   两次一样就说明公式里没用到 `input.resources` / `input.resourceDetails`。
2. 换一个**该变**的维度再试：改分辨率、改时长、换成参考视频。
   全都不变才是真 bug；只有一个维度不变，多半是平台口径。
3. 看 `input.resourceDetails` 有没有值。空数组 = 后台没量到尺寸，
   常见原因是素材地址不是本服务地址（探测器只读自己）。

### 让「变了」这件事能被看见

价格没涨时，用户无法判断是「平台就这么算」还是「坏了」。
用 `selectLabel` 把当前识别到的输入模式显示出来，等于给用户一个确认信号：

```js
selectLabel(input) {
  const v = input.values || {}
  const counts = input.resources || {}
  // 例：5s · 1080p · 16:9 · 参考视频 1（价格按视频生视频档）
  const mode = Number(counts.video) > 0 ? '参考视频 ' + counts.video : Number(counts.image) > 0 ? '参考图 ' + counts.image : '文生'
  return [String(v.duration || 5) + 's', String(v.resolution || '720p'), String(v.ratio || '16:9'), mode].join(' · ')
},
```

标题栏空间有限，模式放最后一段（被截断时先丢的是它）。
只要价格确实随某个输入变化，`selectLabel` 里就要能看到那个输入的数量或档位。

## 八、自测

1. 设置 → 集成 → 平台，找到你的平台，表单字段和你声明的 `config` 一致。
2. 填一个明显错误的地址，点发送，看失败原因里有没有带上这个地址（方便定位）。
3. 点「添加账号」，给两个号填不同的 key，确认底栏能选号、两次请求用的是不同的 key。
4. 把 `secret` 字段的掩码原样保存一次，再发请求，确认还是有 key（没被覆盖成掩码）。
