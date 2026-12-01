# 同步、异步、进度、取消

用户点「发送」之后发生的事，全由这一页的三个函数决定。
先记住一条：**`submit` 必须明确返回「做完了」「给你个任务号」「失败了」三者之一。**

## 一、一次任务的流程

```mermaid
sequenceDiagram
    participant UI as 底栏
    participant TM as 后台 TaskManager
    participant P as 你的 provider
    UI->>TM: POST /api/jobs（actionId + prompts + values + resources）
    TM->>TM: 立刻写第一帧「排队中」
    TM->>P: submit(action, input)
    alt 同步完成
        P-->>TM: done true 加产物
        TM->>UI: 写节点产物并标完成
    else 异步
        P-->>TM: 任务号 taskId
        loop 每 pollIntervalMs
            TM->>P: poll(taskId, action)
            P-->>TM: running 加进度
            TM->>UI: 写 runState 进度帧
        end
        P-->>TM: done 加产物
        TM->>UI: 落盘并标完成
    else 失败
        P-->>TM: error 加原因
        TM->>UI: 写失败原因
    end
```

后台会把进度写进节点自己的 `data.runState`，前端只是照着画。
所以关掉页面任务照跑，回来还能看到进度。

## 二、三种返回，写错会卡住

```js
async submit(action, input) {
  // 1. 同步完成
  if (action.id === 'my:echo') return { done: true, text: '收到了' }

  // 2. 异步：先建任务，再返回它的号
  if (action.id === 'my:async') {
    const r = await fetch(url, { method: 'POST', body })
    if (!r.ok) return { error: '上游拒绝了：HTTP ' + r.status }
    const body = await r.json()
    return { taskId: body.data.taskId }
  }

  // 3. 失败：error 会原样显示在节点卡片上
  return { error: '这条动作没有实现' }
}
```

| 返回 | 结果 |
| --- | --- |
| `{ done: true, urls, text }` | 立刻终态，产物写进节点 |
| `{ taskId }` | 进入轮询，直到 poll 给出终态 |
| `{ error }` | 立刻失败，原因显示给用户 |
| 空对象 `{}` | 后台把 taskId 当 undefined 去 poll，一直问到超时才失败 |
| `undefined` / 抛错 | 立刻失败（抛错的原因会被收成失败文案） |

所以：**每个分支都要 return 明确结果**，网络异常也要 `try/catch` 后转成 `{ error }`。

## 三、poll 怎么写

```js
async poll(taskId, action) {
  const res = await fetch(baseUrl + '/tasks/' + encodeURIComponent(taskId), { headers })
  if (!res.ok) {
    // 查不到不是终态：交给超时兜底，别把偶发的 502 判成任务失败
    return { status: 'running', message: '查询失败，稍后重试', taskId }
  }
  const t = await res.json()

  if (t.state === 'failed') return { status: 'error', error: t.message || '生成失败' }
  if (t.state === 'done') {
    if (!t.urls || t.urls.length === 0) return { status: 'error', error: '任务成功但没有产物地址' }
    return { status: 'done', urls: t.urls }
  }

  return {
    status: 'running',
    progress: typeof t.percent === 'number' ? t.percent : undefined,
    message: t.stage || '生成中',
    taskId,
  }
}
```

轮询里能被吞掉的异常只有「暂时查不到」这一类。业务失败要返回 `status: 'error'`，
并在 `error` 里写用户看得懂的原因。

## 四、进度怎么显示

`poll` 返回的这些字段，决定加载界面长什么样：

| 字段 | 画在哪 | 例子 |
| --- | --- | --- |
| `progress` | 0–100 的进度条（会夹到区间内） | `42` |
| `message` | 进度条下面那行状态字 | `'正在渲染第 3/8 帧'` |
| `value` | 加载层的大数字，**不设上限** | `1234` |
| `suffix` | 大数字后面的单位，默认 `%` | `'tokens'` |
| `progressText` | 整段文案，优先于 value + suffix | `'≈1.2k tokens'` |
| `tail` | 进度下方滚动的小尾巴（给人看，不进作品） | `'正在写：春天来了，'` |
| `partialText` | 文本生成的部分正文，**整段覆盖写进 data.text** | `'春天来了，'` |
| `stats` | `{ chars, tokens }`，显示「已输出 N 字」 | `{ chars: 320, tokens: 210 }` |
| `waiting` | 这一拍不计入超时 | `true` |

三个必须记住的点：

1. **token 数用 `value`，不要用 `progress`。** `progress` 是百分比，超过 100 会被夹掉。
   对话类动作写 `{ status: 'running', value: n, suffix: 'tokens' }`。
2. **`partialText` 是整段，不是增量。** 每次给「到目前为止的全文」，后台直接覆盖 `data.text`。
3. **`tail` 和 `partialText` 是两件事。** `tail` 只是提示，不会进作品和历史；
   想让用户看到正文长出来，用 `partialText`。

首帧的口径可以在动作上预先声明，免得用户先看到 0% 再跳成 token：

```js
{
  id: 'my:chat',
  progressDisplay: { suffix: 'tokens', startValue: 0 },
}
```

## 五、等外部条件：waiting

有些任务会卡在「等用户在浏览器里过验证码」「等扫码」。
这种等待多久不由程序决定，拿它去顶 `pollTimeoutMs` 会把还在操作的任务判成超时。

```js
if (t.state === 'paused' && t.reason === 'captcha') {
  return { status: 'running', message: '请在浏览器里完成验证', waiting: true }
}
```

`waiting: true` 的那一拍耗掉的时间从超时预算里扣掉，其它拍照常计时。

## 六、取消

「取消」按钮出现的前提是**动作上声明了 `cancel`**：

```js
{
  id: 'my:video',
  async submit(action, input) { /* 返回 { taskId } */ },
  async poll(taskId) { /* ... */ },
  async cancel(taskId) {
    await fetch(baseUrl + '/tasks/' + taskId + '/cancel', { method: 'POST' })
  },
}
```

后台的顺序是：先中断本地等待，再让 provider 去服务端真取消。
只中断本地、不通知上游，那边还在跑、还在花钱。

`/api/actions` 下发的每条动作都带 `cancellable`，就是这里算出来的：
动作有 `cancel` 或平台有 `cancel` 才算能取消。不能取消的动作不会画那个按钮。

服务端取消失败不影响「本地已取消」这个事实，只会记一条日志。

## 七、超时节奏

| 设置 | 默认 | 写在哪 |
| --- | --- | --- |
| 轮询间隔 | 1500ms | `action.pollIntervalMs` |
| 总超时 | 5 分钟 | `action.pollTimeoutMs` |

参考值：

| 类型 | 间隔 | 超时 |
| --- | --- | --- |
| 文本对话 | 1000ms | 5 分钟 |
| 图片 | 1500ms | 10 分钟 |
| 视频 | 1500～3000ms | 10～20 分钟 |
| 音频 | 3000ms | 10 分钟 |

长任务被共享的短超时误杀，是实际踩过的坑：一条 10 分钟的视频配了默认 5 分钟超时，
跑到一半就变成「任务超时」。给每条动作单独写清楚。

## 八、产物地址

`urls` 里放什么都可以，后台会先取字节、收进本画布资源目录，再写回节点：

- **data URL 最稳**（`data:image/png;base64,…`），跨机器也能用。
- 绝对地址也行，但必须能从**后台这台机器**下载到；返回对方内网地址会取不到字节。
- 一次回多张（生图常见）就都给，第一张写回原节点，其余各建一个同类型节点。
- 内容相同的多张会按哈希去重，不会凭空多出重复节点。
- 单张取不到只跳过那一张，不会把整次任务判失败。

产物类型由动作的 `nodeTypes` 和节点自身类型决定：
图片写 `imageUrl`，视频写 `videoUrl`，音频写 `audioUrl`，文本写 `text`。

## 九、拼提示词

输入框里可能混着文字和素材标签，`input.prompts` 是分段数组，**没有 `input.prompt`**：

```js
function promptText(input) {
  // 资源在数组里的位置就是它的编号，平台通常只认序号
  const labels = new Map()
  for (const [i, r] of (input.resources || []).entries()) {
    if (!r || typeof r.id !== 'string' || !r.id) continue
    const prefix = r.kind === 'image' ? '图片'
      : r.kind === 'video' ? '视频'
      : r.kind === 'audio' ? '音频' : '文本'
    labels.set(r.id, prefix + (i + 1))
  }

  let out = ''
  for (const seg of input.prompts || []) {
    if (!seg || typeof seg.value !== 'string') continue
    if (seg.type === 'tag') out += '@' + (labels.get(seg.value) || '')
    else out += seg.value
  }
  return out.trim()
}
```

几个容易错的点：

1. **只遍历 `prompts`**，别读 `input.prompt`（它是 undefined）。
2. **编号和数组必须同一次遍历产生**。分两遍遍历很容易错位，
   用户实测过「@音频1 变成了别人在说话」。
3. **认不出的 tag 要丢掉或给空串**，不能留一个指向不存在素材的 `@音频9`。
4. 文本素材的正文在 `resources[].value`，`url` 可能是空的。

## 十、素材怎么拿

| kind | url | value |
| --- | --- | --- |
| image / video / audio | data URL 或绝对地址，可直接取字节 | 通常为空 |
| text | 可能为空 | 文本内容 |

宿主在调用 `submit` 之前就把画布内的 `res:` 引用解析成 data URL 了，
所以不用再自己去画布接口换地址。参考图很大的话，注意上游的体积限制。

## 十一、自测清单

1. 同步动作：点发送 → 节点立刻完成 → 产物显示出来。
2. 异步动作：节点先显示「排队中」，再看到进度条 / 大数字在动。
3. 跑到一半点取消：节点显示「已取消」，上游那边也真的停了（看平台后台）。
4. 故意让上游返回 500：节点显示可读的失败原因，而不是一直转圈。
5. 故意把 `pollTimeoutMs` 设成 10 秒：能看到「任务超时」这类文案。
