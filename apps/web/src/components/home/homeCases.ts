/**
 * homeCases —— 首页「灵感案例」的数据与画布内容。
 *
 * 每个案例不是一张静态图：点开会在「灵感案例」项目里新建一张画布，
 * 里面已经放好提示词文本节点和示例图节点，并且连好一条线。
 * 用户打开就能改提示词、换模型、重新生成。
 */
import { coverDataUrl, type HomeArtKind } from './homeArt'

export interface HomeCase {
  /** 稳定 id（仅前端用） */
  id: string
  title: string
  /** 卡片上的一句话说明 */
  desc: string
  /** 卡片上的小标签 */
  tag: string
  kind: HomeArtKind
  /** 写进画布文本节点的提示词 */
  prompt: string
}

export const CASE_PROJECT_NAME = '灵感案例'

export const HOME_CASES: HomeCase[] = [
  {
    id: 'poster',
    title: '秋日电影海报',
    desc: '暖色逆光 + 胶片颗粒，适合做封面与海报。',
    tag: '图片 · 海报',
    kind: 'poster',
    prompt:
      '一张秋日黄昏的电影海报：暖橘色逆光，远处山脊与骑车的人，胶片颗粒感，' +
      '画面低饱和，上方留出标题空白，竖版构图。',
  },
  {
    id: 'product',
    title: '极简产品主图',
    desc: '柔和顶光 + 干净投影，电商主图一条线完成。',
    tag: '图片 · 电商',
    kind: 'product',
    prompt:
      '白色背景的极简产品主图：一支半透明香水瓶居中，柔和顶光，浅灰投影，' +
      '边缘清晰，电商主图风格，留出四周安全边距。',
  },
  {
    id: 'character',
    title: '角色三视图',
    desc: '正面 / 侧面 / 背面，角色设定一次出齐。',
    tag: '图片 · 角色',
    kind: 'character',
    prompt:
      '原创角色三视图：正面、侧面、背面并排，运动感机能风外套，' +
      '干净浅灰背景，概念设定稿，线条清晰，比例一致。',
  },
  {
    id: 'storyboard',
    title: '三段故事分镜',
    desc: '同一个角色、三种镜头，先把故事排顺。',
    tag: '视频 · 分镜',
    kind: 'storyboard',
    prompt:
      '三段式故事分镜：清晨起床、出门骑车、夜晚城市灯光，' +
      '统一冷蓝调，横构图，同一角色服装保持一致，每格标注景别与镜头运动。',
  },
  {
    id: 'interface',
    title: '产品官网首屏',
    desc: '从提示词到界面草图，先看结构再谈视觉。',
    tag: '设计 · 界面',
    kind: 'interface',
    prompt:
      '深色科技风产品官网首屏：左侧大标题与两个按钮，右侧数据可视化卡片，' +
      '顶部细导航栏，留白充足，界面文字用中文。',
  },
  {
    id: 'audio',
    title: '氛围电子乐',
    desc: '低频铺底 + 城市环境声，做一段 30 秒氛围。',
    tag: '音频 · 氛围',
    kind: 'audio',
    prompt:
      '一段 30 秒的氛围电子乐：低频铺底，加入城市夜晚的环境声，' +
      '节奏缓慢推进，结尾自然收束，适合做短片配乐。',
  },
]

/** 画布里的节点（只写最小必要字段，尺寸显式给出，打开就能看见） */
export interface SeedNode {
  id: string
  type: string
  position: { x: number; y: number }
  data: Record<string, unknown>
  size?: { w: number; h: number }
}

export interface SeedEdge {
  id: string
  source: string
  target: string
}

export interface SeedGraph {
  nodes: SeedNode[]
  edges: SeedEdge[]
}

/** 文本节点：左边放提示词，用户打开就能改 */
function textNode(id: string, text: string, x: number, y: number): SeedNode {
  return {
    id,
    type: 'text',
    position: { x, y },
    size: { w: 340, h: 190 },
    data: { text },
  }
}

/** 图片节点：右边放画稿，尺寸按 320×200 的比例给 */
function imageNode(id: string, kind: HomeArtKind, x: number, y: number): SeedNode {
  return {
    id,
    type: 'image',
    position: { x, y },
    size: { w: 400, h: 250 },
    data: {
      imageUrl: coverDataUrl(kind),
      imageName: '案例预览.svg',
      imageWidth: 320,
      imageHeight: 200,
    },
  }
}

/** 案例画布：提示词 → 示例图，一条线连起来 */
export function buildCaseGraph(item: HomeCase): SeedGraph {
  const textId = 'case-prompt'
  const imageId = 'case-preview'
  return {
    nodes: [textNode(textId, item.prompt, 100, 120), imageNode(imageId, item.kind, 520, 90)],
    edges: [{ id: 'case-link', source: textId, target: imageId }],
  }
}

/** 用户直接输入一句话：先只放一个文本节点，留白让他继续加内容 */
export function buildPromptGraph(prompt: string): SeedGraph {
  return { nodes: [textNode('idea-prompt', prompt, 160, 140)], edges: [] }
}
