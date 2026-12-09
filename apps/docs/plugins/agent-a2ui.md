# Agent A2UI：工具审批卡与 HTML 界面

A2UI 用来给工具调用做一张可交互的确认界面。它适合这些场景：

- 生成图片 / 视频 / 音频前，先确认模型、提示词和参数；
- 自定义 MCP 工具执行前，让用户改好参数再放行；
- 用 `ask` 让模型主动询问；
- 用 `render_ui` 展示一张不阻塞执行的观察卡。

## 三种卡从哪里来

1. **询问卡**：模型调用 `ask`，字段由模型直接给出。
2. **生成确认卡**：调用 `generation_create` 时，读取 `/api/actions` 的模型字段和价格。
3. **普通工具确认卡**：命中审批清单后，读取 MCP 工具的 `inputSchema` 自动生成表单。

如果工具在设置页保存过 A2UI，运行时优先用保存的界面，不再临时生成。

## 在设置里生成 A2UI

打开「设置 → 智能助手 → A2UI 工具」：

1. 点「添加工具」，从已连接的 MCP 工具里选一个；
2. 选择「组件」模式或「HTML」模式；
3. 点「生成并预览」；
4. 确认预览可用后，才能点「保存 A2UI」。

工具的参数定义变了以后，列表会出现「schema 已变化」。这时回到编辑页重新生成即可；旧界面不会静默继续使用。

## 组件模式

组件模式会复用底栏同一套参数控件：

- `string` → 输入框或下拉；
- `number` / `integer` → 数字或滑块；
- `boolean` → 开关；
- `enum` → 下拉；
- 复杂嵌套结构 → JSON 编辑器。

这也是没有保存过 A2UI 的自定义工具默认使用的模式。

## HTML 模式

HTML 模式会把一整段页面放进 sandbox iframe。适合做颜色页、画廊、分栏卡片等自由布局。

页面里可以使用 `window.api`：

```js
// 读取宿主传入的 values / params / title
api.onContext((ctx) => {
  console.log(ctx.values, ctx.params)
})

// 用户改了参数，回写给审批卡
api.setValues({ ratio: '16:9' })

// 告诉宿主页面已经准备好、并上报高度
api.ready()
api.resize(document.body.scrollHeight)
```

HTML 可以加载外网图片和第三方脚本。iframe 不给 `allow-same-origin`，所以拿不到宿主 DOM、cookie、localStorage；不要把密钥、账号密码这类敏感信息放进 HTML。

## render_ui 观察卡

`render_ui` 是普通工具调用，不会弹确认、也不会卡住 Agent：

```json
{
  "title": "画布资源统计",
  "html": "<div>...</div>"
}
```

它适合展示图表、图片集合、摘要卡。卡片默认展开，也可以手动折叠。

## 当前限制

- HTML 里可以直接写外部地址和第三方 UI，但暂时没有内置的 Vue 参数组件 runtime bundle；
- 生成默认参数（按图片 / 视频 / 音频 / 文本记住常用模型与参数）留到下一版；
- `ask` 和 `render_ui` 都只接受 HTML / 组件参数，不接受宿主任意脚本。
