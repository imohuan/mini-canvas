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
/* 更新通知（class: plume-notify）：标题与按钮同一行、按钮贴右；插件清单独占第二行（用户 2026-12-01） */
[data-sonner-toast][data-styled='true'].plume-notify {
  align-items: flex-start;
  flex-wrap: wrap;
  row-gap: 6px;
}
[data-sonner-toast][data-styled='true'].plume-notify [data-content] {
  flex: 1 1 auto;
  min-width: 0;
}
[data-sonner-toast][data-styled='true'].plume-notify [data-button] {
  margin-top: 0;
}
[data-sonner-toast][data-styled='true'].plume-notify [data-description] {
  white-space: pre-line;
  overflow-wrap: anywhere;
}
</style>
