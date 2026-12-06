<script setup lang="ts">
import type { HTMLAttributes } from 'vue'
import { useVModel } from '@vueuse/core'
import { cn } from 'cn'

const props = defineProps<{
  defaultValue?: string | number
  modelValue?: string | number
  class?: HTMLAttributes['class']
  /**
   * 与全局「控件尺寸」共用五档。
   *
   * 声明 size 后，注册薄层才会把全局档位注入进来；否则输入框永远停在 36px。
   */
  size?: '2xs' | 'xs' | 'sm' | 'default' | 'lg'
}>()

const emits = defineEmits<{
  (e: 'update:modelValue', payload: string | number): void
}>()

const modelValue = useVModel(props, 'modelValue', emits, {
  passive: true,
  defaultValue: props.defaultValue,
})

const sizeClass: Readonly<Record<NonNullable<typeof props.size>, string>> = {
  '2xs': 'h-6 px-2 py-0 text-sm',
  'xs': 'h-7 px-2.5 py-0 text-sm',
  'sm': 'h-8 px-2.5 py-0 text-sm',
  'default': 'h-9 px-3 py-1 text-base md:text-sm',
  'lg': 'h-10 px-4 py-2 text-base md:text-sm',
}
</script>

<template>
  <input
    v-model="modelValue"
    data-slot="input"
    :data-size="size ?? 'default'"
    :class="cn(
      'bg-input/50 border-transparent focus-visible:border-ring focus-visible:ring-ring/30 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 rounded-3xl border transition-[color,box-shadow,background-color] file:h-7 file:text-sm file:font-medium focus-visible:ring-3 aria-invalid:ring-3 w-full min-w-0 outline-none file:inline-flex file:border-0 file:bg-transparent file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
      sizeClass[size ?? 'default'],
      props.class,
    )"
  >
</template>
