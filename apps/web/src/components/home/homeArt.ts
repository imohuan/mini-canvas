/**
 * homeArt —— 首页「灵感案例」的画稿。
 *
 * 为什么不放图片文件：案例封面要跟着主题变（亮/暗两套底色），
 * 而且画布里的示例图也要能离线打开。这里用一份 SVG 同时做两件事：
 *   - 首页卡片：直接内联 SVG，颜色走 CSS 变量，换主题立刻跟着变；
 *   - 画布里的图片节点：同一份 SVG 转成 data URL，不依赖网络和文件服务。
 *
 * 画稿颜色是**作品内容**（海报本身的样子），不随界面主题变；
 * 只有封面背景/线条这些「界面的部分」用主题 token。
 */

/** 画稿配色：首页内联时用 CSS 变量，画布里用固定颜色 */
export interface ArtPalette {
  bgA: string
  bgB: string
  surface: string
  ink: string
  glow: string
  line: string
}

/** 首页内联用：全部指向主题 token，亮暗自动跟随 */
export const THEME_PALETTE: ArtPalette = {
  bgA: 'var(--ui-thumb)',
  bgB: 'var(--ui-panel)',
  surface: 'var(--ui-ink)',
  ink: 'var(--ui-ink)',
  glow: 'var(--ui-accent)',
  line: 'var(--ui-ink-mute)',
}

/** 画布图片用：作品自身的配色（不随界面主题变） */
export const CANVAS_PALETTE: ArtPalette = {
  bgA: '#0f172a', // 主题色白名单: 案例画稿的作品底色（图片内容，不是界面外观）
  bgB: '#1e293b', // 主题色白名单: 同上
  surface: '#f8fafc', // 主题色白名单: 同上
  ink: '#e2e8f0', // 主题色白名单: 同上
  glow: '#38bdf8', // 主题色白名单: 同上
  line: '#334155', // 主题色白名单: 同上
}

export type HomeArtKind =
  | 'poster'
  | 'product'
  | 'character'
  | 'storyboard'
  | 'interface'
  | 'audio'

/** 六种画稿：每种一眼能认出来，缩到一张卡片也看得清 */
export function coverSvg(kind: HomeArtKind, p: ArtPalette): string {
  const head =
    `<svg viewBox="0 0 320 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="案例预览">` +
    `<defs>` +
    `<linearGradient id="bg-${kind}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="${p.bgA}"/><stop offset="1" stop-color="${p.bgB}"/>` +
    `</linearGradient>` +
    `<linearGradient id="glow-${kind}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="${p.glow}" stop-opacity=".95"/>` +
    `<stop offset="1" stop-color="${p.glow}" stop-opacity=".25"/>` +
    `</linearGradient>` +
    `<radialGradient id="halo-${kind}" cx=".5" cy=".4" r=".6">` +
    `<stop offset="0" stop-color="${p.glow}" stop-opacity=".5"/>` +
    `<stop offset="1" stop-color="${p.glow}" stop-opacity="0"/>` +
    `</radialGradient>` +
    `</defs>` +
    `<rect width="320" height="200" rx="14" fill="url(#bg-${kind})"/>`

  const body = (() => {
    switch (kind) {
      case 'poster':
        return (
          `<ellipse cx="210" cy="96" rx="86" ry="70" fill="url(#halo-poster)"/>` +
          `<circle cx="210" cy="96" r="44" fill="url(#glow-poster)"/>` +
          `<path d="M0 148 L64 118 L120 140 L186 106 L246 138 L320 112 L320 200 L0 200 Z" fill="${p.line}" opacity=".75"/>` +
          `<g stroke="${p.glow}" stroke-opacity=".35">` +
          `<path d="M0 168 H320"/><path d="M0 182 H320"/><path d="M40 150 V200"/><path d="M104 150 V200"/>` +
          `<path d="M168 150 V200"/><path d="M232 150 V200"/><path d="M296 150 V200"/>` +
          `</g>` +
          `<rect x="22" y="22" width="86" height="7" rx="3.5" fill="${p.ink}" opacity=".9"/>` +
          `<rect x="22" y="36" width="54" height="5" rx="2.5" fill="${p.ink}" opacity=".45"/>` +
          `<text x="22" y="180" font-family="system-ui, sans-serif" font-size="9" fill="${p.ink}" opacity=".6">CINEMATIC POSTER</text>`
        )
      case 'product':
        return (
          `<rect width="320" height="200" fill="${p.surface}" opacity=".06"/>` +
          `<ellipse cx="160" cy="160" rx="92" ry="20" fill="${p.bgA}" opacity=".55"/>` +
          `<ellipse cx="160" cy="164" rx="62" ry="12" fill="url(#halo-product)"/>` +
          `<rect x="118" y="58" width="84" height="84" rx="20" fill="url(#glow-product)"/>` +
          `<rect x="118" y="58" width="84" height="84" rx="20" fill="none" stroke="${p.surface}" stroke-opacity=".55"/>` +
          `<circle cx="160" cy="100" r="15" fill="${p.surface}" opacity=".85"/>` +
          `<path d="M214 54 l4 9 9 4 -9 4 -4 9 -4 -9 -9 -4 9 -4 z" fill="${p.glow}" opacity=".9"/>` +
          `<path d="M84 76 l3 6 6 3 -6 3 -3 6 -3 -6 -6 -3 6 -3 z" fill="${p.glow}" opacity=".6"/>` +
          `<rect x="22" y="24" width="46" height="5" rx="2.5" fill="${p.ink}" opacity=".75"/>` +
          `<rect x="22" y="34" width="28" height="4" rx="2" fill="${p.ink}" opacity=".4"/>`
        )
      case 'character':
        return (
          `<circle cx="160" cy="96" r="78" fill="url(#halo-character)" opacity=".5"/>` +
          [0, 1, 2]
            .map((i) => {
              const x = 78 + i * 82
              return (
                `<g transform="translate(${x} 0)">` +
                `<circle cx="0" cy="74" r="12" fill="${p.ink}" opacity=".9"/>` +
                `<path d="M-16 92 Q0 82 16 92 L20 142 Q0 152 -20 142 Z" fill="${p.ink}" opacity=".82"/>` +
                `<rect x="-15" y="146" width="11" height="26" rx="5" fill="${p.ink}" opacity=".7"/>` +
                `<rect x="4" y="146" width="11" height="26" rx="5" fill="${p.ink}" opacity=".7"/>` +
                `<text x="1" y="190" text-anchor="middle" font-family="system-ui, sans-serif" font-size="8" fill="${p.ink}" opacity=".45">${['FRONT', 'SIDE', 'BACK'][i]}</text>` +
                `</g>`
              )
            })
            .join('')
        )
      case 'storyboard':
        return (
          [0, 1, 2]
            .map((i) => {
              const x = 18 + i * 98
              return (
                `<g transform="translate(${x} 40)">` +
                `<rect width="86" height="112" rx="8" fill="${p.surface}" opacity=".07"/>` +
                `<rect x=".5" y=".5" width="85" height="111" rx="8" fill="none" stroke="${p.line}"/>` +
                `<circle cx="${26 + i * 12}" cy="44" r="13" fill="${p.glow}" opacity="${0.8 - i * 0.18}"/>` +
                `<path d="M8 86 L34 66 L58 82 L78 62 L78 104 L8 104 Z" fill="${p.line}" opacity=".9"/>` +
                `<text x="8" y="16" font-family="system-ui, sans-serif" font-size="8" fill="${p.ink}" opacity=".5">SHOT 0${i + 1}</text>` +
                `</g>`
              )
            })
            .join('')
        )
      case 'interface':
        return (
          `<g transform="translate(24 30)">` +
          `<rect width="272" height="140" rx="10" fill="${p.surface}" opacity=".08"/>` +
          `<rect x=".5" y=".5" width="271" height="139" rx="10" fill="none" stroke="${p.line}"/>` +
          `<circle cx="14" cy="14" r="3" fill="${p.ink}" opacity=".35"/>` +
          `<circle cx="24" cy="14" r="3" fill="${p.ink}" opacity=".25"/>` +
          `<circle cx="34" cy="14" r="3" fill="${p.ink}" opacity=".18"/>` +
          `<rect x="10" y="26" width="62" height="104" rx="7" fill="${p.surface}" opacity=".06"/>` +
          `<rect x="18" y="36" width="40" height="5" rx="2.5" fill="${p.ink}" opacity=".5"/>` +
          `<rect x="18" y="48" width="30" height="4" rx="2" fill="${p.ink}" opacity=".25"/>` +
          `<rect x="18" y="58" width="34" height="4" rx="2" fill="${p.ink}" opacity=".25"/>` +
          `<rect x="82" y="26" width="112" height="64" rx="7" fill="url(#glow-interface)" opacity=".85"/>` +
          `<rect x="202" y="26" width="60" height="30" rx="7" fill="${p.surface}" opacity=".1"/>` +
          `<rect x="202" y="60" width="60" height="30" rx="7" fill="${p.surface}" opacity=".06"/>` +
          `<rect x="82" y="98" width="180" height="32" rx="7" fill="${p.surface}" opacity=".06"/>` +
          `</g>`
        )
      case 'audio':
        return (
          `<circle cx="160" cy="100" r="58" fill="none" stroke="${p.line}" opacity=".8"/>` +
          `<circle cx="160" cy="100" r="40" fill="none" stroke="${p.line}" opacity=".55"/>` +
          `<circle cx="160" cy="100" r="17" fill="url(#glow-audio)"/>` +
          [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => {
            const h = 12 + ((i * 37) % 54)
            return `<rect x="${24 + i * 23}" y="${100 - h / 2}" width="9" height="${h}" rx="4.5" fill="${p.glow}" opacity="${0.35 + (i % 3) * 0.2}"/>`
          }).join('') +
          `<text x="24" y="182" font-family="system-ui, sans-serif" font-size="8" fill="${p.ink}" opacity=".45">AUDIO REACTIVE</text>`
        )
    }
  })()
  return head + body + '</svg>'
}

/** 画布图片节点用：把画稿编码成可直接放进 data.imageUrl 的地址 */
export function coverDataUrl(kind: HomeArtKind): string {
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(coverSvg(kind, CANVAS_PALETTE))
}
