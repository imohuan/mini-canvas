import type { VariantProps } from 'class-variance-authority'
import { cva } from 'class-variance-authority'

export { default as NumberField } from './NumberField.vue'
export { default as NumberFieldContent } from './NumberFieldContent.vue'
export { default as NumberFieldDecrement } from './NumberFieldDecrement.vue'
export { default as NumberFieldIncrement } from './NumberFieldIncrement.vue'
export { default as NumberFieldInput } from './NumberFieldInput.vue'

/**
 * 数字输入框的尺寸变体 —— 与 Button 完全同一套写法（cva + size 变体）。
 *
 * 用户口径 2026-11-04：为什么 Button 改尺寸会变、输入框不变？
 * 因为 Button 的高度写在 cva 的 size 变体里（h-8 / h-9 / h-10），
 * 而这里原来把 `h-9` 写死在子件的 class 里，改成别的档位没有任何规则命中。
 *
 * 现在高度、内边距、字号都进变体，子件按根节点 provide 的档位取，
 * 全局「控件尺寸」一改，输入框和两侧加减按钮一起变高。
 */
/** 输入框本体：高度与圆角随档位走 */
export const numberFieldInputVariants = cva('', {
  variants: {
    size: {
      /*
       * 左右内边距 = 按钮内缩 2px + 按钮宽度 + 与数字的间隔 4px。
       * 数字框里的加减号是绝对定位的兄弟节点，**不能**靠 `:has()` 从输入框里找它们；
       * 这条留白必须直接写在输入框自己的尺寸变体上（2026-12-05 实测：
       * 原规则一条都没命中，极小档减号按钮左边缘与输入框外框完全重合）。
       */
      '2xs': 'h-6 px-[26px] py-0 text-sm',
      'xs': 'h-7 px-[30px] py-0 text-sm',
      sm: 'h-8 px-[34px] py-0 text-sm',
      default: 'h-9 px-[38px] py-0 text-sm',
      lg: 'h-10 px-[42px] py-0 text-sm',
    },
  },
  defaultVariants: {
    size: 'default',
  },
})

/** 两侧加减按钮：外框和输入框同高，图标随档位缩小，避免溢出输入框 */
export const numberFieldStepVariants = cva('', {
  variants: {
    size: {
      /*
       * 按钮比输入框矮 4px，配合 left/right/top 的 2px 内缩，
       * 四周各留 2px，圆角不会被压到外框边缘上。
       */
      '2xs': 'size-5 [&_svg]:size-3',
      'xs': 'size-6 [&_svg]:size-3.5',
      sm: 'size-7 [&_svg]:size-4',
      default: 'size-8 [&_svg]:size-4',
      lg: 'size-9 [&_svg]:size-5',
    },
  },
  defaultVariants: {
    size: 'default',
  },
})

export type NumberFieldSize = NonNullable<
  VariantProps<typeof numberFieldInputVariants>['size']
>
