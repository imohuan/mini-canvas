/**
 * 发送按钮的两条纯逻辑（不碰 DOM，好单测）。
 *
 * 单独放出来是因为之前只能靠「读源码里有没有这行字」来保证行为，
 * 那种测试改了实现就会误报，也测不出「超上限时按钮不该变红」。
 */

/** 按钮该不该显示成警告态（红底 + 警告图标） */
export function isSendBlocked(input: {
  /** 引用失效的说明 */
  invalidHint?: string
  /** 真正挡住发送的那句话（只有 error 级） */
  blockingHint?: string
}): boolean {
  return Boolean(input.invalidHint || input.blockingHint)
}

/**
 * 花费文案：一律加「约」，实际扣费由平台结算。
 *
 * provider 已经写了「约」就不再叠一层；没价时 provider 常给「—」，原样返回
 * （「约 —」不是人话）。
 */
export function approxCostText(raw: string | undefined | null): string {
  const s = (raw ?? '').trim()
  if (!s) return ''
  if (s === '—' || s === '-' || s === '--') return s
  return s.startsWith('约') ? s : '约 ' + s
}
