/** 插件卡片的数据形状：页面负责拼数据，卡片只负责画。 */
export type PluginCardTone = 'on' | 'off' | 'warn' | 'err' | 'builtin'

export type PluginServerTone = 'on' | 'off' | 'warn' | 'err'

export type PluginCardButtonVariant =
  | 'default'
  | 'outline'
  | 'secondary'
  | 'destructive'
  | 'ghost'
  | 'link'

export interface PluginCardAction {
  key: string
  label: string
  variant?: PluginCardButtonVariant
  disabled?: boolean
  title?: string
  ariaLabel?: string
}

export interface PluginManagerCardView {
  id: string
  title: string
  description: string
  /** 版本、包名等第二行信息 */
  meta?: string
  /** 有更新时的递进版本行（渲染成样式化的 旧版本 → 新版本）；与 meta 二选一，versionDiff 优先 */
  versionDiff?: { from: string; to: string }
  /** 目标版本的更新说明（package.json 的 plume.changelog）；有 versionDiff 时展示在单独一行 */
  updateNotes?: string
  status: string
  tone: PluginCardTone
  busy?: boolean
  /** 正在进行的动作 key：对应按钮进入加载态（转圈 + 文案） */
  busyAction?: string
  builtin?: boolean
  server?: { text: string; tone: PluginServerTone }
  error?: string
  warning?: string
  note?: string
  actions: PluginCardAction[]
  /** 点击卡片时触发的动作；没有就不做整卡点击 */
  primaryAction?: string
  clickHint?: string
  footerNote?: string
}
