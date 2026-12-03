# 先调查接口，再写代码

用户抱怨过一件事：模型没调通就先去画布里点发送，反复调、反复花钱，
最后才发现接口字段写错了。**顺序应该是：先把接口摸清，再一次写对。**
这一页是那份可执行的调查清单。

## 一、找接口文档，不要靠猜

优先找这几类来源，按可信度排：

| 来源 | 拿什么 | 例子 |
| --- | --- | --- |
| 模型厂商官方文档 | 参数、字段名、计费公式、限制 | 火山方舟的「模型价格」「创建视频生成任务」 |
| 中转站的模型目录接口 | 这个 key 能用哪些模型、每个模型真实支持哪些档位 | `GET <baseUrl>/v1/media/models` |
| 中转站的接口文档 | 提交路径、轮询字段、错误码 | `https://token01.apifox.cn/`（有 `llms.txt` 索引） |
| 中转站定价接口 | `unit` 和粗略价格区间 | `GET <baseUrl>/api/pricing` |

很多站点有给 AI 读的索引，先试这两个路径，比翻网页快：

```bash
curl -s https://token01.net/llms.txt        # 站点说明
curl -s https://token01.apifox.cn/llms.txt  # 接口文档目录
```

`llms.txt` 里每条都带 `.md` 链接，直接下载就是全文（含 OpenAPI YAML），
比在浏览器里翻页准确得多。

## 二、模型目录接口：先确认这个模型到底能选什么

token01 这类 New API 站点有 `GET /v1/media/models`，返回 `{ object, data, routing }`，
真正的内容在 `data` 数组里，每个模型带 `routes`：

```js
// 取一个模型真实支持的分辨率 / 时长 / 比例 / 参考素材上限
const res = await fetch(baseUrl + '/v1/media/models', { headers })
const body = await res.json()
const list = Array.isArray(body) ? body : body.data
const m = list.find((x) => x.id === 'Doubao-Seedance-2.5')
// 第一条常常没有 request_spec，别直接取 routes[0]
const caps = m.routes.map((r) => r.request_spec?.capabilities).find(Boolean)
caps.resolutions     // 480p / 720p / 1080p
caps.durations       // -1 与 4..30
caps.aspect_ratios   // 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 21:9
```

三个注意点：

1. `routes` 是多条（automatic 加各分组），**任一条**给出的档位就是它支持的；
   不要只看第一条 —— 有的模型第一条是空壳（`request_spec` 为空）。
2. 这里能拿到「参考图 / 视频 / 音频」各自的上限（在 `caps.constraints` 里），
   直接抄进动作里，别自己猜。
3. 这个接口要 API Key，未鉴权时返回 401 和 `Invalid token`。
   写脚本时把 key 从 `<数据根>/providers-config.json` 读出来，键名是
   `config["<providerId>.apiKey.[0]"]`（多账号时按序号）。

## 三、同步还是异步：先看提交返回什么

文档里会写清楚，但最可靠的是看提交响应的结构：

| 返回 | 类型 | 怎么写 |
| --- | --- | --- |
| `data[0].url` / `data[0].b64_json` | 同步 | `submit` 直接返回 `{ done: true, urls }` |
| `task_id` / `id` 加状态字段 | 异步 | `submit` 返回 `{ taskId }`，再写 `poll` |

token01 的实际口径（2026-12-03 核对）：

| 类型 | 接口 | 同步 / 异步 |
| --- | --- | --- |
| 图片（gpt-image 系列） | `POST /v1/images/generations` | **同步**，直接回图 |
| 视频 | `POST /v1/video/generations` | **异步**，回 `task_id` |
| 视频查询 | `GET /v1/video/generations/{id}` | 看 `data.status === "SUCCESS"` |
| 视频下载 | `GET /v1/videos/{id}/content` | 二进制，要带同一认证头 |
| 音频 | `POST /v1/audio/speech` 或异步任务 | 按模型而定 |

**图片没有任务查询接口。** 想「先提交再轮询」是做不到的，别去试
`/v1/images/generations/{id}` 这类路径 —— 只会 404。
同步接口的超时给长一点（图片 180 秒），并在失败时给出可读原因。

## 四、异步的状态机：别把「查询成功」当成「生成成功」

token01 的视频查询返回 `{"code":"success","data":{...}}`。
**`code=success` 只表示查询成功**，真正的结果在 `data.status`：

```text
SUCCESS                                                 成功，读 data.result_url
FAILURE                                                 失败，看 data.fail_reason
NOT_START / SUBMITTED / QUEUED / IN_PROGRESS / UNKNOWN  都还在跑
```

写成集合判断，别用字符串包含：

```js
const OK = new Set(['succeeded', 'success', 'completed', 'complete', 'SUCCESS'])
const BAD = new Set(['failed', 'failure', 'error', 'cancelled', 'canceled', 'rejected', 'FAILURE'])
```

不同中转站的大小写和叫法不一样（`SUCCESS` / `succeeded` / `done`），
所以用集合覆盖，然后再用 `toUpperCase()` 兜一层。

## 五、字段名要按文档逐个核，不要凭空造

真实踩过的例子：

| 错写 | 正确 | 后果 |
| --- | --- | --- |
| `metadata.parameters.ratio`（Seedance） | `metadata.ratio` 或顶层 `ratio` | 比例不生效 |
| 把 `duration: -1` 当成 5 秒 | `-1` 是「让模型自己决定」 | 时长不对 |
| 同一请求里既有 `reference_images` 又有 `first_frame_url` | 二选一 | 站点直接报错 |

Seedance 的一组硬规则（文档原文，2026-12-03）：

- 首尾帧各最多 1 张，尾帧必须有首帧；**不能**和参考图片 / 视频 / 音频组合。
- 2.0 的音频输入必须配至少 1 张图或 1 条视频。
- 2.5 的首尾帧 `ratio` 只能是省略或 `adaptive`。
- `camera_fixed=true` 不能和 `reference_image` 组合。
- 2.0 / 2.5 都不接受 `seed`；2.0 还不接受 `draft` / `output_format`。

这类互斥规则要写进 `fields` 的 `description`，让用户在下拉里就看到。

## 五点五、参考素材：节点能连不等于模型能吃

画布上的视频节点本身图片 / 视频 / 音频都能连，**但单个模型往往只吃一部分**：
有的只收图片，有的收图片加视频、不收音频。写 provider 时必须把能力声明出来，
否则用户能拖进来、能点发送，最后才被上游拒绝。

在动作上写 `caps`，数字是上限，`0` 或省略表示不收：

```js
{
  id: 'my:video',
  caps: { maxReferenceImages: 30, maxReferenceVideos: 10, maxReferenceAudios: 10 },
}

// 只收图片：不收视频、不收音频
{ caps: { maxReferenceImages: 9, maxReferenceVideos: 0, maxReferenceAudios: 0 } }
```

也可以显式列类型，比推上限更清楚：

```js
{ caps: { accepts: ['image', 'text'] } }
```

**`text` 永远放行**：文本不是可上传资源，它是直接拼进提示词的正文。
所以只写 `maxReferenceImages` / `maxReferenceVideos` / `maxReferenceAudios` 就行，
不用为了放行文本额外写 `accepts`（写了反而要自己把 `text` 列进去，漏了就会误拦文本节点）。

前端拿到这份声明后会做三件事：参考选择态里把不收的节点**灰掉**；
拖到参考格时当场提示「当前模型不支持视频输入」；上传本地文件也先拦一次。
已经连着的素材也会被标出来：那条边变红、参考卡片右上角出现红色感叹号，
悬停换成删除按钮，发送按钮整颗变红（鼠标停上去/点下去给出原因）。
用户不需要先点一次发送才知道模型不吃。
**不写 `caps` 就等于不限制**（老 provider 行为不变），所以新写的一定要补。

上限从哪来：`GET /v1/media/models` 的 `capabilities.constraints.multi_reference`，
那里有 `max_images` / `max_videos` / `max_audios`，照抄即可。

### 类型不收 = 拦住；数量超了 = 只提醒

这两件事在前端是**分开处理**的，写 provider 时也要按这个预期来：

| 情况 | 前端表现 |
| --- | --- |
| 模型不吃这种素材（类型） | 灰节点、拒绝落格、连线变红、卡片红底感叹号、**发送被拦** |
| 同类素材超过上限 | 卡片琥珀色角标 + 说明「最多 3 段，现在连了 5 段，这段用不上」 |

**超限不拦发送**（用户 2026-12-03）：多出来的那段只是用不上，各平台对超限的
处理方式不一样（有的自动截断、有的报错），所以在 provider 里自己按平台的规矩裁，
前端只负责告诉用户「这段没算进去」。把它做成硬拦截会让整颗按钮变红、完全发不出去，
反应过度。

所以 `caps` 里的数字要填**准确**：它是提示的依据。填大了用户看不到提醒，
填小了会误报「用不上」。

### 拦下发送时，必须说清原因

模型不吃某种素材时，底栏会做三件事：整颗发送按钮变红、左侧图标换成警告、
悬停/点击给出那句原因（例如「当前模型不支持视频输入，移除后才能发送」）。
这几句文案由底栏按 `caps` 自动生成，provider 不用自己写，但要注意：

1. **别在 provider 里再拦一次**。发不出去的时候前端根本不会调用 `submit`；
   如果你在 `submit` 里又抛一个自定义错误，用户会看到两层互相矛盾的提示。
2. **别指望 `submit` 帮你兜底**。用户点了红色按钮时，前端直接弹原因、
   不会发请求，所以「让上游报错来告诉用户」这条路走不通。

## 六、先在后台验证，别在画布里烧钱



1. `node .codex/skills/write-provider/scripts/check-provider.mjs <file>` 查语法和字段。
2. `GET /api/actions` 确认动作真的注册上了。
3. `POST /api/actions/labels` 验证价格和标题（**不发真实请求，不花钱**）。
4. 最后才在画布里真跑一次。

价格这一步尤其要先验，因为它不需要真的生成：

```bash
curl -s http://127.0.0.1:8865/api/actions/labels -H 'content-type: application/json' \
  -d '{"items":[{"actionId":"token01:video-Doubao-Seedance-2.5","values":{"duration":5,"resolution":"1080p"}}]}'
```

## 七、每次真实调用都有原始记录

后台把 provider 的每一个 `fetch` 都记下来了，**不用你在代码里加日志**：

| 位置 | 内容 |
| --- | --- |
| `<数据根>/provider-calls/<jobId>.json` | 一条任务一个文件，含全部请求 / 响应 |
| `GET /api/provider-calls?limit=50` | 列表（不带大字段） |
| `GET /api/provider-calls/<jobId>` | 单条的完整记录 |
| 设置 → 集成 →「调用记录」 | 同一份数据的界面 |

记录里有：请求方法、URL、请求头（`Authorization` 等已打码）、请求体、
响应状态、响应头、响应体、耗时、错误。内嵌的 base64 会压成摘要
（`<已省略 12345 字节，hash>`），避免文件爆炸。

记录的顶层还存了**这次任务的用户输入**：`input.prompts`（提示词分段）、
`input.values`（可视化参数）、`input.resources`（素材的 kind / name / url）。
所以一条记录能还原：用户输入了什么、参数是什么、实际发出什么、对方回了什么、
失败原因是什么。

**排障顺序：先看这条记录，别先怀疑代码。** 常见结论：

- 请求体里字段名写错 → 记录里能看到实际发出去的 JSON。
- 上游返回 400 但界面只说「失败」→ 记录里有完整错误体。
- 素材地址取不到 → 请求体里是 data URL、响应说 URL 不可访问。

## 八、调查清单（照着打勾）

1. 模型 id 写对了？从 `/v1/media/models` 里复制，不要手打。
2. 支持的档位抄全了？分辨率 / 时长 / 比例 / 参考素材上限。
3. 同步还是异步？异步的话查询路径和状态字段名是什么？
4. 素材字段叫什么？有没有互斥规则？
5. 计费单位是哪个？输入素材怎么折算？（见 [pricing.md](./pricing.md)）
6. 错误响应的形状是什么？失败原因从哪个字段读？
7. 都写完了，先用 `/api/actions/labels` 验价，再去画布里真跑一次。

接口摸清后，先用**零成本或低成本**的方式验证：
