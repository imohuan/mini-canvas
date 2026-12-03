# 参数控件（fields）

`fields` 决定底栏参数区长什么样。先说结论：
**`type` 管控件，`kind` 只剩 `ratio` 一个**，其它 `kind` 写了也不生效。

## 一、五种基础控件

| `type` | 还要给什么 | 画成什么 |
| --- | --- | --- |
| `select` | `options` | 下拉，永远下拉（只有 2 个选项也是下拉） |
| `grid` | `options`，可选 `columns` | 按钮网格，点一下就切换 |
| `number` | `options` | 按钮网格（几档里选一个） |
| `number` | `min` / `max`（可加 `step` / `unit`） | 滑块 + 右侧数字框 |
| `number` | 都不给 | 普通数字输入框 |
| `string` | 可给 `placeholder` | 单行文本输入框 |
| `boolean` | 无 | 开关，标签在右边 |

`type: 'text'` 是 `string` 的老写法，仍然认，两者都画单行输入框。

### `number` 的三种形态

```js
// 1. 按钮网格：几档里选一个
{ key: 'count', label: '数量', type: 'number', default: 1,
  options: [{ label: '1 张', value: 1 }, { label: '2 张', value: 2 }] }

// 2. 滑块 + 数字框
{ key: 'durationSec', label: '时长', type: 'number', default: 6,
  min: 4, max: 15, step: 1, unit: '秒' }

// 3. 普通输入框（没有范围）
{ key: 'seed', label: '种子', type: 'number', default: 42 }
```

`unit` 只对滑块有意义，显示在数值那一侧。

## 二、按钮网格和 `columns`

`type: 'grid'`（以及带 `options` 的 `number`）是按钮网格。
`columns` 控制一行几格，省略时按选项数自动排，最多 6 列。

| 写法 | 结果 |
| --- | --- |
| 不写 `columns`，3 个选项 | 一行 3 格 |
| 不写 `columns`，9 个选项 | 一行 6 格，第二行 3 格 |
| `columns: 1` | 竖排一列，适合「低 / 中 / 高」 |
| `columns: 2` | 两列两行 |
| `columns: 4` | 一行 4 格 |

什么时候自己定列数：选项字很短（两个字）铺成 3 列会空，铺 1 列反而清爽；
12 个选项排一行每格只剩 30px，得折成 2～3 列。

## 三、比例网格：`kind: 'ratio'`

只有比例参数需要它 —— 每格画一个按真实宽高比缩放的描边小矩形，
一眼能分出 16:9 与 9:16，普通下拉表达不了这个信息。

```js
{
  key: 'ratio', kind: 'ratio', label: '比例', type: 'select', default: '16:9',
  columns: 6,
  options: [
    { label: '1:1', value: '1:1' },
    { label: '16:9', value: '16:9' },
    { label: '9:16', value: '9:16' },
  ],
}
```

几条边界：

1. `kind: 'ratio'` 必须给 `options`，没给就回落成 `type` 的普通控件。
2. 值解析不出比例（如 `auto`）时画虚线方块，与真比例区分。
3. `columns` 在这里同样生效。

## 四、已废弃的 `kind`

以前有 12 个 kind（`quality` / `resolution` / `background` / `count` / `camera` /
`duration` / `model` / `style` / `speaker` / `format` / `speed`），
它们画出来的东西和基础控件一模一样，现在都删了。

**写旧名字不会报错，只是不起作用** —— 控件按 `type` 画。
但有一个例外必须记住：

> `kind: 'style'` 会被底栏**整条过滤掉**，参数既不显示也不可改。
> 它的 `default` 仍会进 `values`，用户却看不到。要展示风格选项，用 `type: 'grid'` 或 `type: 'select'`。

## 五、参数区怎么排

1. 参数按声明顺序渲染，一个参数一整块：第一行标题，第二行控件。
2. 恰好只有 1 个参数、且它是普通下拉时，不套面板，直接铺在模型下拉旁边。
3. 面板宽 340～420px，高度封顶约 420px / 60vh，超出由面板内部滚动。
4. 按钮网格与比例网格自己画标题，外层不会重复画。

## 六、`description` 会显示

写一句人话，前端按控件类型放在不同位置：

| 控件 | 说明显示在哪 |
| --- | --- |
| 下拉 | 展开后的列表顶部（钉住，不随选项滚走） |
| 网格 / 比例 / 滑块 | 标题下面一行灰字 |
| 文本 / 数字 / 开关 | 控件下面一行灰字 |

写法建议：说清「改了它会怎样」，有推荐值就写，有代价就写。一两句即可。

## 七、`templates` 预设

预设是「一组提示词 + 一组参数」，用户点一下就连提示词带参数一起填：

```js
templates: [
  {
    id: 'my:tpl-poster',
    name: '竖版海报',
    description: '9:16 + 超清',
    prompt: '一张竖版海报，主体居中，顶部留标题空间。',
    values: { ratio: '9:16', quality: 'uhd', count: 2 },
  },
]
```

- `values` 的键就是 `fields` 里的 `key`，值要和选项的 `value` 对得上。
- `id` 全局唯一，建议用 `动作id:tpl-名字`。
- `prompt` 会覆盖输入框里的文字；不想动提示词就别写它。
- 预设弹窗会复用同一份模型图标与参数，不需要额外适配。

## 八、常见错误

| 写法 | 结果 | 改成 |
| --- | --- | --- |
| `kind: 'quality'` | 不起作用 | `type: 'grid'` |
| `kind: 'style'` | 整条参数消失 | `type: 'grid'` |
| `type: 'number'` 写 `min` 但没写 `max` | 仍是滑块（有一端范围就会画） | 两端都给，或都不给 |
| `options` 里 `value` 用了数字、`default` 用了字符串 | 选中态对不上 | 两处保持同一类型 |
| 参数超过 6 个 | 面板变长、要点开滚动 | 只留常用的，其它放进 `panelHtml` |


## 九、其它字段说明

1. `default`：`select` / `grid` 没给时取第一个选项；其余类型没给就是空。
2. `unit`：只对滑块生效。
3. `placeholder`：只对 `string` 和无范围的 `number` 生效。
4. `columns`：只对 `grid` / 带选项的 `number` / `kind: 'ratio'` 生效。
5. `span`：底栏参数面板不读它。
6. `component`：作者自带 Vue 组件，优先级最高，什么都不抢（说明文字也不画，自己决定放哪）。

`kind: 'style'` 为什么会被过滤，看 `packages/plugins/plugin-bottom-bar/src/node-bottom-bar/useBottomBarActions.ts`：
那里有一句 `.filter((p) => p.kind !== 'style')`。风格应该写进提示词，底栏故意不留位置。

