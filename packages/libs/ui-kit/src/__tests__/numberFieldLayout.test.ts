import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (rel: string) =>
  readFileSync(new URL(`../components/ui/number-field/${rel}`, import.meta.url), 'utf-8')

describe('数字输入框的加减按钮留白', () => {
  it('不再用只会匹配后代的 :has() 给兄弟按钮让位', () => {
    const content = read('NumberFieldContent.vue')
    expect(content).not.toContain('has-[[data-slot=increment]]')
    expect(content).not.toContain('has-[[data-slot=decrement]]')
    expect(content).toContain('h-fit')
  })

  it('加减按钮从外框向内缩 2px，不再贴着输入框边缘', () => {
    expect(read('NumberFieldDecrement.vue')).toContain('left-0.5')
    expect(read('NumberFieldIncrement.vue')).toContain('right-0.5')
    expect(read('NumberFieldDecrement.vue')).not.toMatch(/left-0(?!\.5)/)
    expect(read('NumberFieldIncrement.vue')).not.toMatch(/right-0(?!\.5)/)
  })

  it('五档输入框都为两侧按钮留出足够的内边距', () => {
    const variants = read('index.ts')
    for (const px of [26, 30, 34, 38, 42]) {
      expect(variants).toContain(`px-[${px}px]`)
    }
  })
})
