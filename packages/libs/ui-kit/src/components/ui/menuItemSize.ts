import type { VariantProps } from 'class-variance-authority'
import { cva } from 'class-variance-authority'

/**
 * 菜单项的公共尺寸。
 *
 * 菜单项必须和触发器、输入框、按钮共用五档；只改触发器而把 item 写死 36px，
 * 「极小」档的下拉就会变成「小触发器 + 大选项」。
 *
 * 高度用 min-h：普通单行项默认就是这档高度；带说明、两行标题这类内容
 * 撑开时不能被 h- 固定高度裁掉（创作模式 / 审核模式都靠这条规则）。
 * 上下留白用 py：py-0 是老写法残留，多行项会把说明文字顶到 item 边缘。
 * 这里 py + min-h 一起生效，单行项高度不变，多行项自动多出上下留白。
 */
export const menuItemSizeVariants = cva('', {
  variants: {
    size: {
      '2xs': 'min-h-6 gap-1.5 px-2 py-1.5 text-sm leading-5 [&_svg:not([class*=size-])]:size-3',
      'xs': 'min-h-7 gap-1.5 px-2.5 py-1.5 text-sm leading-5 [&_svg:not([class*=size-])]:size-3',
      'sm': 'min-h-8 gap-2 px-2.5 py-2 text-sm [&_svg:not([class*=size-])]:size-4',
      'default': 'min-h-9 gap-2.5 px-3 py-2 text-sm [&_svg:not([class*=size-])]:size-4',
      'lg': 'min-h-10 gap-2.5 px-3.5 py-2.5 text-sm [&_svg:not([class*=size-])]:size-4',
    },
  },
  defaultVariants: {
    size: 'default',
  },
})

export type MenuItemSize = NonNullable<VariantProps<typeof menuItemSizeVariants>['size']>
