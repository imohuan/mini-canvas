# 下拉菜单：分层、多选、长列表

顶栏按钮点开后的菜单是用户最容易挑毛病的地方（2026-12-03 连续三轮截图反馈）。
这一篇只讲三件事：**几层合适、勾选项别关菜单、长列表怎么放**。

## 1. 层级：能用一层就别用两层

错误写法（真实踩过）：顶栏按钮 → 「Seed Audio 1.5」下拉 → 只有一条「视频翻译」→ 才到操作项。
用户的原话是「只有一个选项，你可以直接放在顶部菜单，点击之后直接打开第二层菜单」。

判断规则：

- 下拉里**只有一条**可选项 → 直接去掉这一层，把那条的内容放到第一层；
- 顶栏按钮只有一种用途（分轨 / 翻译 / 切分）→ 点开就直接显示它的参数，不要先给菜单；
- 只有当按钮真的有两种以上互不相干的动作时，才值得加一层选择。

反例与正例：

```vue
<!-- 错：外面这层只为了一条「视频翻译」 -->
<DropdownMenuContent>
  <DropdownMenuLabel>Seed Audio 1.5</DropdownMenuLabel>
  <DropdownMenuSub>
    <DropdownMenuSubTrigger>视频翻译</DropdownMenuSubTrigger>
    <DropdownMenuSubContent>…真正的操作项…</DropdownMenuSubContent>
  </DropdownMenuSub>
</DropdownMenuContent>

<!-- 对：点开就是操作项；参数用 Sub 展开（语言、强度这类二级选择是合理的） -->
<DropdownMenuContent>
  <DropdownMenuLabel>视频翻译</DropdownMenuLabel>
  <DropdownMenuSub>
    <DropdownMenuSubTrigger>目标语言：{{ label }}</DropdownMenuSubTrigger>
    <DropdownMenuSubContent>…语言列表…</DropdownMenuSubContent>
  </DropdownMenuSub>
  <DropdownMenuCheckboxItem>输出配音视频</DropdownMenuCheckboxItem>
  <DropdownMenuItem @select="run">开始翻译</DropdownMenuItem>
</DropdownMenuContent>
```

## 2. 勾选项 / 单选项：点了不要关菜单

reka 的菜单项点击后会自己关闭菜单。要让用户连续点几个选项，在 `@select` 里阻止默认行为：

```vue
<DropdownMenuCheckboxItem
  :model-value="on"
  @select="(e: Event) => (e.preventDefault(), (on = !on))"
>
  人声
</DropdownMenuCheckboxItem>
```

单选（语言、强度）同样处理：

```vue
<DropdownMenuRadioGroup :model-value="lang" @update:model-value="(v) => (lang = v)">
  <DropdownMenuRadioItem
    v-for="l in LANGS"
    :key="l.value"
    :value="l.value"
    @select="(e: Event) => e.preventDefault()"
  >
    {{ l.label }}
  </DropdownMenuRadioItem>
</DropdownMenuRadioGroup>
```

注意两点：

- 必须用 `@select`，**不能用** `@update:model-value` 做勾选动作 —— 那个事件触发时菜单已经关了；
- 值的切换自己写（`on = !on`）。不写的话勾选标记不会变，用户会以为没点中。

## 3. 长列表：分栏 + 限高 + 面板内滚动

30 种语言排一列会直接铺到屏幕外（真实截图）。做法：

```vue
<DropdownMenuSubContent class="my-lang-panel">
  <DropdownMenuRadioGroup …>
    <div class="my-lang-grid">
      <DropdownMenuRadioItem v-for="l in LANGS" :key="l.value" :value="l.value">…</DropdownMenuRadioItem>
    </div>
  </DropdownMenuRadioGroup>
</DropdownMenuSubContent>
```

```css
/* 两列：每列至少能放下最长的名字 */
.my-lang-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(96px, 1fr));
  gap: 2px;
}
```

**限高必须写在面板根元素上，而且要放在非 scoped 的 `<style>` 里。**

子菜单根元素是 reka 的组件，经 Teleport 挂到 `body`，拿不到组件的 `data-v` 属性；
写在 `<style scoped>` 里选不中，表现出来就是「样式写了但完全没生效」。

```vue
<style scoped>
/* 内层 div 仍受 scoped 控制，可以写这里 */
.my-lang-grid { display: grid; grid-template-columns: repeat(2, minmax(96px, 1fr)); }
</style>

<style>
/* 面板根元素：必须非 scoped */
.my-lang-panel {
  max-height: 340px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
</style>
```

`max-height` 不要同时写在内外两层 —— 会出现「内容被裁掉半行、又出现第二条滚动条」。

## 4. 菜单里的按钮外观：不要自己改圆角

菜单行、勾选项、单选项目由组件库统一给圆角与 hover 底色，**不要在插件里覆盖**。

一个真实坑：`DropdownMenuTrigger as-child` 包住 `Button` 时，
触发器自己的 `data-slot` 会合并到按钮上，把 `data-slot="button"` 覆盖掉，
按钮就退回 Tailwind 的 32px 大圆角，与旁边的「上传」不一样了。

- 这个 bug 已在组件库修好（`packages/libs/ui-kit/src/components/ui/dropdown-menu/DropdownMenuTrigger.vue`）；
- 你不需要在插件里写 `class="rounded-[8px]"` 去补 —— 那只是压住症状，换主题后会再次不一致；
- 如果你发现按钮圆角、高度、hover 底色与同排其它按钮不同，先查
  `getComputedStyle(btn).borderRadius` 与 `data-slot`，再去 `ui-kit` 找根因。

## 5. 自检（写完对着做一遍）

1. 点开顶栏按钮：第一层是不是已经能看到操作项？只有一条的话，合并掉。
2. 连续点两个勾选项：菜单还在吗？勾选标记都变了吗？
3. 展开最长的那份列表：面板高度有没有超过 ~340px？能不能在面板内滚动？
4. 并排的按钮：圆角、高度、hover 底色是否完全一致？（看截图，不只看 DOM）
5. 关掉菜单再打开：之前选的参数还在吗？（参数状态要留在组件里，不能每次重置）

