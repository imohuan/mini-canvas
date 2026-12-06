<script setup lang="ts">
import type { SliderRootEmits, SliderRootProps } from 'reka-ui'
import type { HTMLAttributes } from 'vue'
import { reactiveOmit } from '@vueuse/core'
import { cn } from 'cn'
import { SliderRange, SliderRoot, SliderThumb, SliderTrack, useForwardPropsEmits } from 'reka-ui'

const props = withDefaults(defineProps<SliderRootProps & {
  class?: HTMLAttributes['class']
  /** 与 Button / Input 共用的五档控件尺寸 */
  size?: '2xs' | 'xs' | 'sm' | 'default' | 'lg'
}>(), {
  size: 'default',
})
const emits = defineEmits<SliderRootEmits>()

const delegatedProps = reactiveOmit(props, 'class', 'size')

const forwarded = useForwardPropsEmits(delegatedProps, emits)

const rootSizeClass: Readonly<Record<NonNullable<typeof props.size>, string>> = {
  '2xs': 'data-horizontal:h-4',
  'xs': 'data-horizontal:h-5',
  'sm': 'data-horizontal:h-6',
  'default': 'data-horizontal:h-7',
  'lg': 'data-horizontal:h-8',
}

const trackSizeClass: Readonly<Record<NonNullable<typeof props.size>, string>> = {
  '2xs': 'data-horizontal:h-0.5 data-vertical:w-0.5',
  'xs': 'data-horizontal:h-1 data-vertical:w-1',
  'sm': 'data-horizontal:h-1.5 data-vertical:w-1.5',
  'default': 'data-horizontal:h-2 data-vertical:w-2',
  'lg': 'data-horizontal:h-2.5 data-vertical:w-2.5',
}

const thumbSizeClass: Readonly<Record<NonNullable<typeof props.size>, string>> = {
  '2xs': 'h-2.5 w-4 data-vertical:h-4 data-vertical:w-2.5',
  'xs': 'h-3 w-[18px] data-vertical:h-[18px] data-vertical:w-3',
  'sm': 'h-3.5 w-5 data-vertical:h-5 data-vertical:w-3.5',
  'default': 'h-4 w-6 data-vertical:h-6 data-vertical:w-4',
  'lg': 'h-5 w-7 data-vertical:h-7 data-vertical:w-5',
}
</script>

<template>
  <SliderRoot
    v-slot="{ modelValue }"
    data-slot="slider"
    :data-size="props.size"
    :data-horizontal="props.orientation !== 'vertical' ? '' : undefined"
    :data-vertical="props.orientation === 'vertical' ? '' : undefined"
    :class="cn(
      'data-vertical:min-h-40 relative flex w-full touch-none items-center select-none data-disabled:opacity-50 data-vertical:h-full data-vertical:w-auto data-vertical:flex-col',
      rootSizeClass[props.size],
      props.class,
    )"
    v-bind="forwarded"
  >
    <SliderTrack
      data-slot="slider-track"
      :data-horizontal="props.orientation !== 'vertical' ? '' : undefined"
      :data-vertical="props.orientation === 'vertical' ? '' : undefined"
      :class="cn(
        'bg-input/90 rounded-full relative grow overflow-hidden data-horizontal:w-full data-vertical:h-full',
        trackSizeClass[props.size],
      )"
    >
      <SliderRange
        data-slot="slider-range"
        :data-horizontal="props.orientation !== 'vertical' ? '' : undefined"
        :data-vertical="props.orientation === 'vertical' ? '' : undefined"
        class="bg-primary absolute select-none data-horizontal:h-full data-vertical:w-full"
      />
    </SliderTrack>

    <SliderThumb
      v-for="(_, key) in modelValue"
      :key="key"
      data-slot="slider-thumb"
      :data-vertical="props.orientation === 'vertical' ? '' : undefined"
      :class="cn(
        'ring-black/10 not-dark:bg-clip-padding ring-1 rounded-full bg-white shadow-md transition-[color,box-shadow,background-color] hover:ring-4 hover:ring-ring/30 focus-visible:ring-4 focus-visible:ring-ring/30 focus-visible:outline-hidden block shrink-0 select-none disabled:pointer-events-none disabled:opacity-50',
        thumbSizeClass[props.size],
      )"
    />
  </SliderRoot>
</template>
