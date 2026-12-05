/**
 * skillsRefs —— 从 Provider 声明里聚合「这个模型要用哪些技能」。
 *
 * 优先级（与计划一致）：
 *   action.skillRefs → action.description 的 [skill:key] 标记 → fields[].description 的标记
 *   → provider.skillRefs → provider.description 的标记
 *
 * 只认 [skill:key] 这一种轻量写法；GitHub / npx 必须用结构化字段。
 * 返回的 description 已把标记去掉（界面不显示 `[skill:...]`）。
 */
import { extractSkillMarks, stripSkillMarks } from './registry.js'
import type { SkillRef } from './installer.js'

/**
 * Agent 只需要 Provider 的技能相关字段。
 *
 * 这里不 import cloud-server 的 Provider 类型：技能规则属于 Agent 插件，
 * 宿主把自己的平台清单按这个最小形状传进来即可。
 */
export interface SkillActionView {
  id: string
  title: string
  description?: string
  skillRefs?: SkillRef[]
  fields?: Array<{ description?: string }>
}

export interface SkillProviderView {
  id: string
  title?: string
  description?: string
  skillRefs?: SkillRef[]
  actions: SkillActionView[]
}

export interface ResolvedSkillRefs {
  refs: SkillRef[]
  /** 给 Agent 看的一句提示（没有引用时为空串） */
  hint: string
}

/** 一条动作最终生效的技能引用（去重） */
export function skillRefsOfAction(action: SkillActionView, provider?: SkillProviderView): SkillRef[] {
  const out: SkillRef[] = []
  const push = (ref: SkillRef) => {
    const sig = JSON.stringify(ref)
    if (out.some((r) => JSON.stringify(r) === sig)) return
    out.push(ref)
  }
  for (const ref of action.skillRefs ?? []) push(ref)
  if (out.length) return out
  for (const key of extractSkillMarks(action.description)) push({ key })
  if (out.length) return out
  for (const field of action.fields ?? []) {
    for (const key of extractSkillMarks(field.description)) push({ key })
  }
  if (out.length) return out
  for (const ref of provider?.skillRefs ?? []) push(ref)
  if (out.length) return out
  for (const key of extractSkillMarks(provider?.description)) push({ key })
  return out
}

/** 给 generation_actions / generation_providers 用：动作 + 技能提示 */
export function skillHintOf(refs: SkillRef[]): string {
  if (!refs.length) return ''
  const keys = refs.map((r) => ('key' in r && r.key ? r.key : 'github' in r && r.github ? r.github.repo : 'npx' in r ? r.npx : '')).filter(Boolean)
  if (!keys.length) return ''
  return '该模型建议先安装并阅读技能：' + keys.join('、') + '（用 skill_ensure 安装，再读根 SKILL.md）'
}

/** 界面显示用的描述（去掉标记） */
export function displayDescription(text: string | undefined): string | undefined {
  return stripSkillMarks(text)
}

/** 聚合全部 Provider 的技能引用（设置页「Provider 引用」区块） */
export function collectProviderSkillRefs(providers: SkillProviderView[]): Array<{
  providerId: string
  providerTitle: string
  actionId: string
  actionTitle: string
  refs: SkillRef[]
}> {
  const out: Array<{ providerId: string; providerTitle: string; actionId: string; actionTitle: string; refs: SkillRef[] }> = []
  for (const p of providers) {
    for (const a of p.actions) {
      const refs = skillRefsOfAction(a, p)
      if (!refs.length) continue
      out.push({ providerId: p.id, providerTitle: p.title ?? p.id, actionId: a.id, actionTitle: a.title, refs })
    }
  }
  return out
}

