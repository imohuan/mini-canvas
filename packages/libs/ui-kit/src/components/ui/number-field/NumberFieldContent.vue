<script setup lang="ts">
import type { HTMLAttributes } from 'vue'
import { cn } from 'cn'

const props = defineProps<{
  class?: HTMLAttributes['class']
}>()
</script>

<template>
  <!-- 输入框自己要为两侧按钮留出的内边距，写在 NumberFieldInput 的尺寸变体里。 -->
  <div data-slot="number-field-content" :class="cn('relative flex h-fit', props.class)">
    <slot />
  </div>
</template>
