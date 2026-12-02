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

## 八、自测

1. 设置 → 集成 → 平台，找到你的平台，表单字段和你声明的 `config` 一致。
2. 填一个明显错误的地址，点发送，看失败原因里有没有带上这个地址（方便定位）。
3. 点「添加账号」，给两个号填不同的 key，确认底栏能选号、两次请求用的是不同的 key。
4. 把 `secret` 字段的掩码原样保存一次，再发请求，确认还是有 key（没被覆盖成掩码）。
