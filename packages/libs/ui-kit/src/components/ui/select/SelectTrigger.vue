<script setup lang="ts">
import type { SelectTriggerProps } from 'reka-ui'

import type { HTMLAttributes } from 'vue'
import { ChevronDownIcon } from '@lucide/vue'
import { reactiveOmit } from '@vueuse/core'
import { cn } from 'cn'
import { SelectIcon, SelectTrigger, useForwardProps } from 'reka-ui'

const props = withDefaults(
  defineProps<
    SelectTriggerProps & {
      class?: HTMLAttributes['class']
      /** 与全局组件配置的五档对齐；缺哪档都会在对应设置下失去高度规则 */
      size?: '2xs' | 'xs' | 'sm' | 'default' | 'lg'
    }
  >(),
  { size: 'default' },
)

const delegatedProps = reactiveOmit(props, 'class', 'size')
const forwardedProps = useForwardProps(delegatedProps)
</script>

<template>
  <SelectTrigger
    data-slot="select-trigger"
    :data-size="size"
    v-bind="forwardedProps"
    :class="cn(
      'bg-input/50 border-transparent data-placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/30 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 rounded-3xl border transition-[color,box-shadow,background-color] focus-visible:ring-3 aria-invalid:ring-3 *:data-[slot=select-value]:gap-1.5 [&_svg:not([class*=size-])]:size-4 flex w-fit items-center justify-between whitespace-nowrap outline-none disabled:cursor-not-allowed disabled:opacity-50 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center [&_svg]:pointer-events-none [&_svg]:shrink-0',
      'data-[size=2xs]:h-6 data-[size=2xs]:gap-1 data-[size=2xs]:px-2 data-[size=2xs]:py-0 data-[size=2xs]:text-sm data-[size=2xs]:[&_svg:not([class*=size-])]:size-3',
      'data-[size=xs]:h-7 data-[size=xs]:gap-1 data-[size=xs]:px-2.5 data-[size=xs]:py-0 data-[size=xs]:text-sm data-[size=xs]:[&_svg:not([class*=size-])]:size-3',
      'data-[size=sm]:h-8 data-[size=sm]:gap-1.5 data-[size=sm]:px-2.5 data-[size=sm]:py-0 data-[size=sm]:text-sm',
      'data-[size=default]:h-9 data-[size=default]:gap-1.5 data-[size=default]:px-3 data-[size=default]:py-0 data-[size=default]:text-sm',
      'data-[size=lg]:h-10 data-[size=lg]:gap-1.5 data-[size=lg]:px-3.5 data-[size=lg]:py-0 data-[size=lg]:text-sm',
      props.class,
    )"
  >
    <slot />
    <SelectIcon as-child>
      <ChevronDownIcon class="text-muted-foreground size-4 pointer-events-none" />
    </SelectIcon>
  </SelectTrigger>
</template>
