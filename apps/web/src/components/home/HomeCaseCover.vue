<script setup lang="ts">
/**
 * 案例封面：直接内联画稿，颜色走主题变量。
 *
 * 用 v-html 而不拼 <img>：内联的 SVG 能读到 --ui-* 变量，
 * 用户改强调色 / 切亮暗后，首页案例会立刻跟着变。
 */
import { computed } from 'vue'
import { THEME_PALETTE, coverSvg, type HomeArtKind } from './homeArt'

const props = defineProps<{ kind: HomeArtKind }>()
const svg = computed(() => coverSvg(props.kind, THEME_PALETTE))
</script>

<template>
  <div class="home-cover" v-html="svg"></div>
</template>

<style scoped>
.home-cover { width: 100%; height: 100%; }
.home-cover :deep(svg) { display: block; width: 100%; height: 100%; }
</style>
