# 价格：下拉标题和发送按钮上显示多少钱

这一页只讲一件事：怎么把「这次要花多少钱」算对，并显示在界面上。
动作上声明两个函数就够了，前端不参与计算：

| 函数 | 显示在哪 | 例子 |
| --- | --- | --- |
| `selectLabel(input)` | 参数下拉的标题 | `1:1 · 4K`、`5s · 1080p · 16:9 · 参考图 3` |
| `sendLabel(input)` | 发送按钮（图标右侧） | `¥0.33` |

返回空串 = 回落默认表现。单个动作抛错只影响它自己那一条。
前端只在 `GET /api/actions` 里看到 `hasSelectLabel` / `hasSendLabel` 时，
才会去 `POST /api/actions/labels` 问后台；没声明就一个请求都不发。

## 一、先判断计费单位，不要凭模型名猜

写任何公式之前，先回答两个问题：

1. **按次 / 按秒 / 按 token？**
2. **哪些输入会改变价格？**

答案从平台的定价接口拿，看 `unit` 字段和价格表，不要看模型名字像什么。
真实例子（token01，2026-12-03 核对）：

| 模型 | `unit` | 价格随什么变 | 不随什么变 |
| --- | --- | --- | --- |
| gpt-image-2.6 | 每张固定价 | 只有张数 | 参考图、分辨率都不加价 |
| Seedance 2.0 / 2.5 | `per_million_tokens` | 分辨率、输出时长、**输入视频时长** | **参考图片**（i2v 与 t2v 同价） |
| Seedance 超分 | `per_second` | 目标分辨率、时长 | 参考素材 |
| MiniMax H3 | `per_second` | 分辨率、时长、第 6 张起的参考图 | 前 5 张参考图免费 |
| speech-2.8 / seed-tts | `per_10k_chars` | 文字字符数 | 参考音频 |
| IndexTTS-2 | `per_second` | 生成音频时长 | 文字长度只影响时长 |

三种写法的骨架：

```js
// 按次：一张图一个价
const price = unitPrice * (1 + feeRate)

// 按秒：输出秒数 × 分辨率单价（参考视频可能切到另一档）
const price = seconds * perSecond[resolution] + extraInputFee

// 按 token：(输出 token + 输入素材 token) × 元 / 百万 token
const price = ((outputTokens(values) + inputTokens(input.resourceDetails)) / 1e6) * cnyPerMillion
```

## 二、按 token 的模型：公式去厂商官方文档抄

中转站（token01 这类 New API 站点）的价格接口只给两样东西：
`unit` 和一个**粗略区间**（`group_notes` 里写着「文图生视频：720p≈1.50 元/秒」）。
那个「≈」是把若干典型尺寸平均出来的参考值，**不是单价**。拿它当公式，
界面上的数字会和账单对不上。

**输入素材怎么折算 token，必须去模型厂商的官方计费文档查。**
Seedance 这一套（火山方舟「模型价格」页，2026-12-03 核对）是：

```text
每条视频价格 = token 单价 × token 用量

token 用量 = (输入视频时长 + 输出视频时长) × 输出宽 × 输出高 × 输出帧率 / 1024
```

四个容易理解错的地方：

| 点 | 正确做法 |
| --- | --- |
| 宽高 | 用**输出**的分辨率和比例算，不是输入素材自己的尺寸 |
| 帧率 | Seedance 固定 24fps，写成常量，别从素材里读 |
| 输入视频时长 | 素材不足 4 秒按 4 秒算；量不到时长就不加，别按条数瞎乘 |
| 参考图片 | **完全不计费**，一张 1024×1024 的图不该往公式里塞任何 token |

宽高由一个分辨率档加一个比例决定。短边取档位像素（480 / 720 / 1080 / 2160），
长边按比例放大再取整：

```js
const SHORT_EDGE = { '480p': 480, '720p': 720, '1080p': 1080, '4k': 2160 }

function frameSize(resolution, ratio) {
  const short = SHORT_EDGE[String(resolution || '720p')] || 720
  const [w, h] = String(ratio || '16:9').split(':').map(Number)
  const scale = short / Math.min(w, h)
  return { w: Math.round(w * scale), h: Math.round(h * scale) }
}

function tokensOf(values, inputSeconds) {
  const { w, h } = frameSize(values.resolution, values.ratio)
  const out = Number(values.duration) > 0 ? Number(values.duration) : 5
  return ((Math.max(4, inputSeconds || 0) + out) * w * h * 24) / 1024
}
```

拿官方价格示例对一遍再收工。Seedance 2.5、16:9、输出 5 秒、输入不含视频，
官方给的单价是 480p ¥3.36 / 720p ¥7.56 / 1080p ¥18.71；
上面这段算出来必须落在这三个数上。对不上就是分辨率取错档、帧率写成 30，
或者把参考图的像素当 token 加进去了。

还有一种「最低用量」：Seedance 带输入视频时，token 用量不足下限会按下限收。
拿不到下限表时，宁可把预估标成「预估值」，也不要在代码里编一个数字。

## 三、档位表只能照抄「这个模型真实支持的」

同一系列里，型号和型号能选的档位经常不一样，价格表也跟着不一样。
token01 的 `GET /v1/media/models` 里（2026-12-03 核对）：

| 模型 | 分辨率 |
| --- | --- |
| Doubao-Seedance-2.0 | 480p / 720p / 1080p / 4k |
| Doubao-Seedance-2.5 | 480p / 720p / 1080p（**没有 4K**） |
| Doubao-Seedance-2.5-flash | 480p / 720p |
| Seedance2.0-chaofen | 720p / 1080p / 4k |
| Seedance2.5-chaofen | 720p / 1080p（**没有 4k**） |
| magi-2 | 1080p |

最常见的错是「新型号直接复用旧型号的 `fields` 和价格表」。代价是双向的：
界面多给一个不存在的档位，用户选了算不出价，真发出去还会被站点拒绝。
**每加一个型号，都去核一遍它自己的档位：**

```js
// GET <baseUrl>/v1/media/models  → 数组
// 找 id === 'Doubao-Seedance-2.5'，看 routes[].request_spec.capabilities.resolutions
// routes 有多条（automatic 加各分组）；任一条给的档位就是它支持的
```

## 四、查不到价就显示「—」，绝不拿别的档位顶上

```js
const perMillion = table[res] ?? (res === '480p' || res === '720p' ? table['720p'] : undefined)
if (!Number.isFinite(perMillion)) return undefined   // 按钮显示「—」
```

反面写法是 `table[res] || table['720p']`：缺档位时拿 720p 的单价顶上，
界面照样显示一个数字，看着像算对了，实际差好几倍。宁可空着，也不能给假数。
同一个道理适用于按秒表：`cnyPerSecondByResolution` 查不到就返回 `undefined`，
不要回落到默认档。

## 五、人民币、汇率、手续费

定价接口给美元时，先乘汇率再加手续费，最后统一以 `¥` 开头显示：

```js
function fmtCny(n) {
  if (!Number.isFinite(n) || n <= 0) return '—'
  if (n < 0.01) return '¥' + n.toFixed(4)   // 一句话的语音合成，两位小数会显示成 0.00
  if (n < 10) return '¥' + n.toFixed(2)
  if (n < 1000) return '¥' + n.toFixed(1)
  return '¥' + Math.round(n)
}
```

汇率和手续费做成 `config` 里的可配置项（`number`），不要写死在公式里，
站点调价时用户自己能改。

### 显示时一律写「约」

`sendLabel` 返回的是**预估**：按定价表算出来，真正扣多少由平台结算，
可能因为档位取整、最低用量、汇率波动差一点。所以文案要写成：

```js
sendLabel(input) {
  const n = priceOf(input)
  // 0 或算不出来时给「—」，不要写 ¥0.00（看着像免费）
  return n > 0 ? '约 ¥' + n.toFixed(2) : '—'
},
```

写成 `¥18.70` 这种精确值，用户会当成报价去对账，差一分都觉得是 bug。
前端还有一层兜底（没写「约」会帮你补），但**别依赖它**：
provider 自己写清楚，换平台、换前端都不用再想这件事。

## 六、型号变体要能查到价

价格表常常只写主型号，实际模型名带变体（`-flare` / `-sunburst` / `-fast`）。
只做精确匹配，变体就查不到价，界面显示一条横线。用「系列名 + `-`」前缀匹配：

```js
function unitPriceOf(model) {
  const name = String(model || '')
  if (Number.isFinite(PRICE[name])) return PRICE[name]
  // 只认「系列名 + - 变体」，避免 gpt-image-2.50 被当成 2.5
  const series = Object.keys(PRICE).find((k) => name.startsWith(k + '-'))
  return series ? PRICE[series] : undefined
}
```

## 七、价格不随输入变化，先分清是口径还是 bug

**连上参考图却不涨价，常常是平台的真实口径。** Seedance 2.5 的图生视频（i2v）
和文生视频（t2v）就是同一个价，只有传**参考视频**才落到更便宜的 v2v 档。
所以「拖图进去价格纹丝不动」是对的，换成参考视频才会变。

按这个顺序自查，别一上来就改公式：

1. `POST /api/actions/labels` 手动发一次，对比 `resources.image` 给 0 和给 1 的返回；
   两次一样，说明公式里确实没用到素材。
2. 换一个**该变**的维度再试：改分辨率、改时长、换成参考视频。
   全都不变才是真 bug；只有一个维度不变，多半是平台口径。
3. 看 `input.resourceDetails` 有没有值。空数组 = 后台没量到尺寸，
   常见原因是素材地址不是本服务地址（探测器只读自己）。

手动验证的一条命令：

```bash
curl -s http://127.0.0.1:8865/api/actions/labels -H 'content-type: application/json' \
  -d '{"items":[{"actionId":"<你的动作id>","values":{"duration":5,"resolution":"1080p"},"resources":{"image":0,"video":0,"audio":0,"text":0}}]}'
```

## 八、让「价格变了」这件事看得见

价格该变却没变时，用户没法判断是平台口径还是功能坏了。
把当前**选中了什么参数档位**写进 `selectLabel`，让用户一眼看清价格对应的规格：

```js
selectLabel(input) {
  const v = input.values || {}
  const parts = [String(v.duration || 5) + 's', String(v.resolution || '720p'), String(v.ratio || '16:9')]
  return parts.join(' · ')
}
```

标题栏只有两百来像素，要挑最该看的：时长、分辨率、比例这类影响价格的档位放前面，
被截断时丢的应该是次要信息。

**但别把素材张数塞进标题**（用户 2026-12-03 明确要求去掉「参考视频 1」「参考图 3」）。
参考区本来就有卡片和「参考 N」角标，标题里再写一遍只会把时长、分辨率顶掉。
标题只答「参数选成了什么」，不答「连了几张素材」。下面这种是**错的**：

```js
// 不要这样
selectLabel(input) { return '5s · 1080p · 16:9 · 参考视频 ' + input.resources.video }
```

## 九、素材尺寸从哪来

`input.resources` 只有**条数**，`input.resourceDetails` 才有**尺寸**：

```js
// 取不到的项直接没有，不要按条数猜尺寸
[{ kind: 'video', width: 1280, height: 720, durationMs: 10080, bytes: 786090 },
 { kind: 'image', width: 1024, height: 1024 }]
```

底栏把素材地址报给 `POST /api/actions/labels`，后台读字节、解出宽高和时长，
再交给你的函数。只认 `kind === 'image' || kind === 'video'` 的项；音频和文本不要硬套公式。
量不到尺寸时回落到按条数估，不要抛错 —— 拿不到数据也得能显示一个价。

## 十、自测

1. 改分辨率 / 时长，价格按钮上的数字要跟着变。
2. 拖入参考图：`selectLabel` 里能看到张数；价格不变时确认这是平台口径。
3. 拖入参考视频：按 token 的模型应该落到 v2v 档。
4. 切到一个不支持当前档位的组合：按钮显示「—」，不是别的档位的钱。
5. 每个型号都点一遍，价格不该出现 `NaN`、`¥0` 或一条横线（除了真不支持）。

