<script setup lang="ts">
/**
 * UiToaster —— 应用唯一的 sonner 通知挂载点。
 *
 * 默认主题把它登记到 ui 目录的 `Toaster`，宿主只从目录取一次并挂到路由外。
 * 业务代码不要直接 import `vue-sonner` 或再挂一个 Toaster：所有通知统一走 ctx 的
 * `notify` 服务，视觉与位置才会全项目一致。
 */
import { Toaster, type ToasterProps } from 'vue-sonner'
import 'vue-sonner/style.css'

withDefaults(defineProps<ToasterProps>(), {
  position: 'bottom-right',
  closeButtonPosition: 'top-right',
  /* 错误/成功通知使用危险色/主题色（vue-sonner richColors）——用户口径 2026-11-24 */
  richColors: true,
})
</script>

<template>
  <Toaster v-bind="$props" />
</template>

<style>
/**
 * 通知里的按钮成组、贴着右边。
 *
 * vue-sonner 默认给每个按钮都写 margin-left: auto（见它的 index.css），
 * 两个按钮时两边自动边距会平分剩余空间，被撑成"左一个、右一个"。
 * 这里把自动边距收回到第一个按钮上：整体靠右；
 * 按钮之间的间距直接用 toast 自身的 flex gap（6px），不再额外加边距
 * （用户口径 2026-12-01：两个按钮挨得太远）。
 */
[data-sonner-toast][data-styled='true'] [data-button] {
  margin-left: 0;
}
[data-sonner-toast][data-styled='true'] [data-button]:first-of-type {
  margin-left: auto;
}
/**
 * 更新通知（class: plume-notify）：固定两行网格，任何文字长度都是同一种样子（用户 2026-12-02）。
 *
 * 原来用 flex-wrap：说明一长，右边的「已读 / 去更新」被挤到下一行，看起来像第二种 UI。
 * 现在第一行固定是「图标 + 标题 + 按钮」，第二行整行放插件清单，按钮永远不会掉行。
 */
[data-sonner-toast][data-styled='true'].plume-notify {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: start;
  column-gap: 6px;
  row-gap: 2px;
}
/* content 原本包着标题和清单；用 display: contents 让它们直接参与上面的网格 */
[data-sonner-toast][data-styled='true'].plume-notify [data-content] {
  display: contents;
}
[data-sonner-toast][data-styled='true'].plume-notify [data-title] {
  grid-column: 2;
  grid-row: 1;
  padding-top: 3px;
  line-height: 1.2;
  align-self: start;
}
[data-sonner-toast][data-styled='true'].plume-notify [data-description] {
  grid-column: 1 / -1;
  grid-row: 2;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
[data-sonner-toast][data-styled='true'].plume-notify [data-button] {
  margin-left: 0;
  margin-top: 0;
  align-self: start;
}
[data-sonner-toast][data-styled='true'].plume-notify [data-cancel] {
  grid-column: 3;
  grid-row: 1;
}
/* 没有 cancel（只有 action）时，action 自己也占第 3 列，别跳到最后 */
[data-sonner-toast][data-styled='true'].plume-notify [data-action] {
  grid-column: 4;
  grid-row: 1;
}
[data-sonner-toast][data-styled='true'].plume-notify [data-action]:first-of-type {
  grid-column: 3;
}
</style>
