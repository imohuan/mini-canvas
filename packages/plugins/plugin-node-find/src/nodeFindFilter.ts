/**
 * nodeFindFilter —— node-find 搜索/标签/类型元数据纯逻辑（零 Vue、零 DOM，可单测）。
 *
 * v2 数据说明：老版 NodeFindOverlay 依赖 data.nodeType + data.label；v2 节点类型在 node.type，
 * 展示文本分散在各节点 data（text 节点 data.text / 媒体节点 data.url / 自定义 data.label）。
 * 这里统一收口成"按 type 取中文名/颜色 + 按节点取展示首行文本"，供浮层与单测共用。
 */
import type { CanvasNode } from '@plume-canvas/canvas-data'

/**
 * 节点类型 → {中文名, 浅色背景, 深色文字}（对齐老版 TYPE_PRESETS，key 改为 node.type）。
 * 这一组是**类型标识色**（每个类型一个固定身份色，用户按颜色认类型），不是主题外观：
 * 主题 token 是"同一语义在亮暗两套主题各一值"，而这里要的是"七个类型彼此可区分"，语义不同。
 */
export const TYPE_PRESETS: Record<string, { label: string; bg: string; fg: string }> = {
  image: { label: '图片', bg: '#ede9fe', fg: '#6d28d9' }, // violet · 主题色白名单: 节点类型徽章标识色
  '3d-preview': { label: '全景', bg: '#cffafe', fg: '#0e7490' }, // cyan · 主题色白名单: 节点类型徽章标识色
  video: { label: '视频', bg: '#fce7f3', fg: '#be185d' }, // pink · 主题色白名单: 节点类型徽章标识色
  audio: { label: '音频', bg: '#ffedd5', fg: '#c2410c' }, // orange · 主题色白名单: 节点类型徽章标识色
  'image-compare': { label: '对比图', bg: '#fef3c7', fg: '#b45309' }, // amber · 主题色白名单: 节点类型徽章标识色
  group: { label: '分组', bg: '#dbeafe', fg: '#1d4ed8' }, // blue · 主题色白名单: 节点类型徽章标识色
  storyboard: { label: '分镜组', bg: '#e0f2fe', fg: '#0369a1' }, // sky · 主题色白名单: 节点类型徽章标识色
  text: { label: '文本', bg: '#dcfce7', fg: '#15803d' }, // green · 主题色白名单: 节点类型徽章标识色
  temp: { label: '临时', bg: '#e5e7eb', fg: '#4b5563' }, // gray · 主题色白名单: 节点类型徽章标识色
  'temp-target': { label: '临时', bg: '#e5e7eb', fg: '#4b5563' }, // gray · 主题色白名单: 节点类型徽章标识色
}
export const TYPE_FALLBACK = { label: '自定义', bg: '#f3f4f6', fg: '#6b7280' } // 主题色白名单: 节点类型徽章标识色（兜底）

/** 按节点 type 取类型元数据（无预设回退自定义） */
export function typeMeta(type: string): { label: string; bg: string; fg: string } {
  const key = String(type || '').trim()
  return TYPE_PRESETS[key] ?? TYPE_FALLBACK
}

/** 取节点展示首行文本：data.label > data.text 首行 > data.url 占位 > id */
export function nodeLabelText(node: Pick<CanvasNode, 'id' | 'data'>): string {
  const d = node.data ?? {}
  if (typeof d.label === 'string' && d.label.trim()) return d.label
  if (typeof d.text === 'string' && d.text.trim()) {
    const firstLine = d.text.split(String.fromCharCode(10))[0].trim()
    return firstLine || node.id
  }
  if (typeof d.url === 'string' && d.url) return '媒体节点'
  return node.id
}

/** 搜索候选过滤（含 temp-target- 隐藏 + 名称/类型/id 匹配）。纯函数便于单测。 */
export function filterNodes(
  nodes: CanvasNode[],
  query: string,
  limit = 20,
): CanvasNode[] {
  const hidden = nodes.filter(
    (n) => !nodeLabelText(n).startsWith('temp-target-') && n.type !== 'temp-target',
  )
  if (!query.trim()) return hidden.slice(0, limit)
  const q = query.toLowerCase().trim()
  return hidden
    .filter((n) => {
      const label = nodeLabelText(n).toLowerCase()
      const type = String(n.type || '').toLowerCase()
      return label.includes(q) || n.id.toLowerCase().includes(q) || type.includes(q)
    })
    .slice(0, limit)
}
