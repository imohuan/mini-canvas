<script setup lang="ts">
/**
 * SettingsNav —— 设置面板左导航的数据占位。
 *
 * 外观统一由设置面板按 settings.nav 的 meta（title / category / icon / page）渲染；
 * 保留文件是为了与其它设置页同一个装配形状。
 */
defineProps<{ group: string; active?: boolean; onSelect?: (key: string) => void }>()
</script>

<template>
  <span class="sat-nav-anchor" aria-hidden="true" />
</template>

<style scoped>
.sat-nav-anchor {
  display: none;
}
</style>
