<script setup lang="ts">
import { computed } from 'vue'
import type { DropdownMenuTriggerProps } from 'reka-ui'
import { DropdownMenuTrigger, useForwardProps } from 'reka-ui'

const props = defineProps<DropdownMenuTriggerProps>()

const forwardedProps = useForwardProps(props)
/** as-child 时交给子元素（Button）保留自己的 data-slot；否则给触发器自己一个标记 */
const ownProps = computed(() =>
  props.asChild ? {} : { 'data-slot': 'dropdown-menu-trigger' },
)
</script>

<template>
  <!--
    用 as-child 时**不能**再写 data-slot：它会顺着 cloneVNode 合并到子元素（Button）上，
    把 Button 自己的 data-slot="button" 覆盖掉。后果是 host.css 里
    [data-slot='button'] 的圆角规则选不中，按钮退回 Tailwind 的 rounded-4xl（32px），
    同一排里「上传」是 8px 方角、旁边这个下拉触发器却是胶囊（用户 2026-12-03 截图）。
  -->
  <DropdownMenuTrigger
    v-bind="{ ...ownProps, ...forwardedProps }"
  >
    <slot />
  </DropdownMenuTrigger>
</template>
