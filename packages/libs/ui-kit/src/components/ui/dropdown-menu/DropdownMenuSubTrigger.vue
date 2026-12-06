<script setup lang="ts">
import type { DropdownMenuSubTriggerProps } from 'reka-ui'

import type { HTMLAttributes } from 'vue'
import { ChevronRightIcon } from '@lucide/vue'
import { reactiveOmit } from '@vueuse/core'
import { cn } from 'cn'
import {
  DropdownMenuSubTrigger,
  useForwardProps,
} from 'reka-ui'
import { menuItemSizeVariants, type MenuItemSize } from '../menuItemSize'

const props = withDefaults(defineProps<DropdownMenuSubTriggerProps & {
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
  <DropdownMenuSubTrigger
    data-slot="dropdown-menu-sub-trigger"
    :data-inset="inset ? '' : undefined"
    :data-size="props.size"
    v-bind="forwardedProps"
    :class="cn(
      'focus:bg-accent focus:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground rounded-sm font-medium data-inset:pl-9.5! flex cursor-default items-center outline-hidden select-none [&_svg]:pointer-events-none [&_svg]:shrink-0',
      menuItemSizeVariants({ size: props.size }),
      props.class,
    )"
  >
    <slot />
    <ChevronRightIcon class="cn-rtl-flip ml-auto" />
  </DropdownMenuSubTrigger>
</template>
