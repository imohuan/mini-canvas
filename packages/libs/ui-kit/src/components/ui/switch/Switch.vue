<script setup lang="ts">
import type { SwitchRootEmits, SwitchRootProps } from 'reka-ui'
import type { HTMLAttributes } from 'vue'
import { reactiveOmit } from '@vueuse/core'
import { cn } from 'cn'
import {
  SwitchRoot,
  SwitchThumb,
  useForwardPropsEmits,
} from 'reka-ui'

const props = withDefaults(defineProps<SwitchRootProps & {
  class?: HTMLAttributes['class']
  /** 与全局「控件尺寸」共用五档 */
  size?: '2xs' | 'xs' | 'sm' | 'default' | 'lg'
}>(), {
  size: 'default',
})

const emits = defineEmits<SwitchRootEmits>()

const delegatedProps = reactiveOmit(props, 'class', 'size')

const forwarded = useForwardPropsEmits(delegatedProps, emits)

const trackSizeClass: Readonly<Record<NonNullable<typeof props.size>, string>> = {
  '2xs': 'h-4 w-8',
  'xs': 'h-[18px] w-9',
  'sm': 'h-5 w-10',
  'default': 'h-6 w-11',
  'lg': 'h-7 w-12',
}

const thumbSizeClass: Readonly<Record<NonNullable<typeof props.size>, string>> = {
  '2xs': 'size-3 data-checked:translate-x-4',
  'xs': 'size-3.5 data-checked:translate-x-[18px]',
  'sm': 'size-4 data-checked:translate-x-5',
  'default': 'size-5 data-checked:translate-x-5',
  'lg': 'size-6 data-checked:translate-x-5',
}
</script>

<template>
  <SwitchRoot
    v-slot="slotProps"
    data-slot="switch"
    :data-size="size"
    v-bind="forwarded"
    :class="cn(
      'data-checked:bg-primary data-unchecked:bg-input/90 data-checked:border-primary border-2 data-unchecked:border-transparent focus-visible:border-ring focus-visible:ring-ring/30 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 shrink-0 rounded-full focus-visible:ring-3 aria-invalid:ring-3 peer group/switch relative inline-flex items-center transition-all outline-none after:absolute after:-inset-x-3 after:-inset-y-2 data-disabled:cursor-not-allowed data-disabled:opacity-50',
      trackSizeClass[props.size],
      props.class,
    )"
  >
    <SwitchThumb
      data-slot="switch-thumb"
      :class="cn(
        'bg-background dark:data-unchecked:bg-foreground dark:data-checked:bg-primary-foreground rounded-full shadow-sm data-unchecked:translate-x-0 not-dark:bg-clip-padding pointer-events-none block ring-0 transition-transform',
        thumbSizeClass[props.size],
      )"
    >
      <slot name="thumb" v-bind="slotProps" />
    </SwitchThumb>
  </SwitchRoot>
</template>
