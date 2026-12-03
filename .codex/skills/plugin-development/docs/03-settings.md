# 设置：配置项与设置页

设置只有一个数据源：`ctx.get('settings')`（内核 `SettingsStore`）。
插件在模块级导出 `Config` 声明字段，内核校验并补默认值，然后**自动登记**进设置面板。

## 声明字段

```ts
import type { ConfigSchema } from '@plume-canvas/plugin-sdk'

export const Config: ConfigSchema = {
  apiKey: {
    type: 'string', default: '',
    label: 'API Key', group: '我的插件',
    placeholder: '在这里粘贴',
    description: '只保存在你自己的设置里。',
  },
  quality: {
    type: 'select', default: 'high',
    label: '质量', group: '我的插件',
    options: [{ label: '高', value: 'high' }, { label: '低', value: 'low' }],
  },
  concurrency: { type: 'number', default: 2, min: 1, max: 8, step: 1, label: '并发', group: '我的插件' },
}
```

字段类型：`string` / `number` / `boolean` / `select` / `color` / `array` / `object`。
`group` 是设置面板里的分组名，默认取插件名；同名字段不能重复声明
（`SettingsStore.define` 对重复 key 抛错）。

**没有 `secret` 类型**。要藏密码就用 `string` + 设置页里 `<Input type="password">`，
别指望控件级掩码。明文会随 `settings.json` 落盘，这一点要在 UI 里写清楚。

## 读写

```ts
const settings = ctx.get('settings')
const key = settings.get('apiKey')                       // string | number | boolean
settings.set('apiKey', 'sk-...')                         // 立即生效并落盘
settings.onChange(name, (k, v) => { /* 只收本插件的变化 */ })
```

- `get` 未声明的 key 返回 `undefined`；`set` 未声明的 key **抛错**。
- 订阅返回 `{ dispose() }`，记得登记进 `ctx.effect`。
- 数字越界会被静默夹到 `min/max`；select 收到不在 options 里的值会在激活时校验失败、
  插件进 FAILED（这是故意的，能及早发现写错）。

## 设置页（整页）

配置项会自动长成表单；想控制版式或写说明「token 去哪拿」，用整页：

```ts
import { markRaw } from 'vue'

ctx.slots.register('settings.nav', {
  id: 'my-plugin/nav',
  order: 18,
  component: markRaw(MyNav),     // 可以只是个占位（外观由设置面板画）
  meta: {
    title: '我的插件',            // 左侧显示名
    category: '集成',             // 一级分类：常规 / 集成 / 画布 / 开发
    icon: MyIcon,                // lucide 图标组件
    page: markRaw(MySettingsPage),
    pageGroup: '我的插件',         // 与 Config 的 group 同名
  },
})
```

页内直接读写 settings：

```vue
<script setup lang="ts">
import { ref } from 'vue'
import { useCanvasRender, useUiComponent } from '@plume-canvas/canvas-render'

const { ctx } = useCanvasRender()
const Input = useUiComponent('Input')
const Button = useUiComponent('Button')
const s = ctx.get<{ get(k: string): string | number | boolean; set(k: string, v: string | number | boolean): boolean }>('settings')
const key = ref(String(s.get('apiKey') ?? ''))
</script>

<template>
  <label>
    <span>API Key</span>
    <Input v-model="key" type="password" />
  </label>
  <Button @click="s.set('apiKey', key)">保存</Button>
</template>
```

## 分类名要能对上

一级分类只有四个值最稳：`常规` / `集成` / `画布` / `开发`。
写别的名字会被收进「常规」（见 `navCategory.ts` 的 `LEGACY_CATEGORY_ALIASES`）。
分组名（`Config.group` 与 `pageGroup`）必须一致，否则正文与左侧入口对不上。

## 易错点

1. **不要在设置页里新建第二份状态再同步**；直接读写 `settings`，否则刷新丢值或两处不一致。
2. 不要在「保存」时逐项 `set` 一个不存在的 key —— 直接抛错，页面看起来「点了没反应」。
3. 设置页里需要确认框时用 `ctx.get('feedback')`，不要 `window.confirm`。
4. 滚动容器用 `ScrollArea`，父容器给确定高度（`min-h-0` / `flex-1`）。

