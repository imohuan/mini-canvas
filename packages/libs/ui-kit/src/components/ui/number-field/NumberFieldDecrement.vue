<script setup lang="ts">
import type { NumberFieldDecrementProps } from 'reka-ui'

import type { HTMLAttributes } from 'vue'
import { MinusIcon } from '@lucide/vue'
import { reactiveOmit } from '@vueuse/core'
import { cn } from 'cn'
import { NumberFieldDecrement, useForwardProps } from 'reka-ui'
import { numberFieldStepVariants, type NumberFieldSize } from '.'

/** 与 Button 同一套：自己声明 size，薄层会注入全局档位。 */
const props = withDefaults(
  defineProps<
    NumberFieldDecrementProps & {
      class?: HTMLAttributes['class']
      size?: NumberFieldSize
    }
  >(),
  { size: 'default' },
)

const delegatedProps = reactiveOmit(props, 'class', 'size')
const forwarded = useForwardProps(delegatedProps)
</script>

<template>
  <NumberFieldDecrement
    data-slot="decrement"
    v-bind="forwarded"
    :class="cn(
      'absolute top-1/2 left-0.5 -translate-y-1/2 disabled:cursor-not-allowed disabled:opacity-20',
      numberFieldStepVariants({ size: props.size }),
      props.class,
    )"
  >
    <slot>
      <MinusIcon class="h-4 w-4" />
    </slot>
  </NumberFieldDecrement>
</template>
