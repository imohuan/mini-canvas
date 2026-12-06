<script setup lang="ts">
import type { MenubarSubTriggerProps } from 'reka-ui'

import type { HTMLAttributes } from 'vue'
import { ChevronRightIcon } from '@lucide/vue'
import { reactiveOmit } from '@vueuse/core'
import { cn } from 'cn'
import { MenubarSubTrigger, useForwardProps } from 'reka-ui'
import { menuItemSizeVariants, type MenuItemSize } from '../menuItemSize'

const props = withDefaults(defineProps<MenubarSubTriggerProps & {
  class?: HTMLAttributes['class']
  inset?: boolean
  size?: MenuItemSize
}>(), {
  size: 'default',
})

const delegatedProps = reactiveOmit(props, 'class', 'inset', 'size')
const forwardedProps = useForwardProps(delegatedProps)
</script>

<template>
  <MenubarSubTrigger
    data-slot="menubar-sub-trigger"
    :data-inset="inset ? '' : undefined"
    :data-size="props.size"
    v-bind="forwardedProps"
    :class="cn(
      'focus:bg-accent focus:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground rounded-2xl font-medium data-inset:pl-9.5! flex cursor-default items-center outline-none select-none',
      menuItemSizeVariants({ size: props.size }),
      props.class,
    )"
  >
    <slot />
    <ChevronRightIcon class="cn-rtl-flip ml-auto size-4" />
  </MenubarSubTrigger>
</template>
