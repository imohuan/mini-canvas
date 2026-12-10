<script setup lang="ts">
/**
 * RulesPage —— 审批规则：一条一行，可开关、可编辑、可删除，也能一键恢复出厂。
 *
 * 用户口径（2026-11-11）：
 *   1. 规则要有**编辑**功能（原来只能开关 / 删）；
 *   2. 改坏了要能**恢复默认**（列表整体恢复；内置那几条也能单独恢复）。
 *
 * 交互与其它二级页一致：列表 → 点「编辑」进详情，左上返回。
 * 业务规则仍由 agent 服务负责，这里只改展示与提交入口。
 */
import { computed, onMounted, ref } from 'vue'
import { useCanvasContextOrRender, useUiComponent } from '@plume-canvas/canvas-render'
import type { FeedbackService } from '@plume-canvas/canvas-render'
import { ArrowLeft, Plus, RotateCcw, Save, Trash2 } from 'lucide-vue-next'
import { useAgent } from '../../plugin/useAgent.js'
import type { ApprovalRuleRow } from '../../service/agentService.js'
import './settings.css'

const Button = useUiComponent('Button')
const Input = useUiComponent('Input')
const Badge = useUiComponent('Badge')
const Switch = useUiComponent('Switch')
const ShadcnSettingsRow = useUiComponent('settingsRow')
const ShadcnSettingsSection = useUiComponent('settingsSection')

const agent = useAgent()
const s = agent.state
const feedback = useCanvasContextOrRender().ctx.tryGet<FeedbackService>('feedback')
const draft = ref('')
const busy = ref(false)

/** 出厂规则（与后端 DEFAULT_POLICY 同一份口径） */
const DEFAULT_RULES: ApprovalRuleRow[] = [
  { id: 'ask', pattern: 'ask', ask: true, alwaysAsk: true, builtin: true, label: '通用询问' },
  { id: 'generation', pattern: 'generation_create', ask: true, builtin: true, label: '执行生成模型' },
  { id: 'exec', pattern: 'exec_command', ask: false, label: '执行命令' },
  { id: 'input', pattern: 'input_command', ask: false, label: '向命令写入' },
  { id: 'write', pattern: 'write_file', ask: false, label: '写文件' },
  { id: 'edit', pattern: 'edit_file', ask: false, label: '改文件' },
]

onMounted(() => void agent.refresh())

/** 空串 = 列表；有值 = 正在编辑这条规则 */
const editingId = ref('')
const editForm = ref({ pattern: '', label: '' })
const editing = computed(() => s.policy.rules.find((r) => r.id === editingId.value))
/** 编辑中改成了和原来不一样的值（决定保存是否可点） */
const editDirty = computed(() => {
  const r = editing.value
  if (!r) return false
  return editForm.value.pattern.trim() !== r.pattern || editForm.value.label.trim() !== (r.label ?? '')
})
const defaultOf = (rule: ApprovalRuleRow): ApprovalRuleRow | undefined =>
  DEFAULT_RULES.find((d) => d.id === rule.id || d.pattern === rule.pattern)

type PolicyMode = 'rules' | 'a2ui' | 'off'
/** 当前生效的审核模式（老数据没有 mode 时按 enabled 推，与后端 policyMode 同一口径） */
const mode = computed<PolicyMode>(() => s.policy.mode ?? (s.policy.enabled ? 'rules' : 'off'))
/** 审核模式三档（与输入框左下角那个下拉是同一个策略，两处一改都变） */
const MODES: Array<{ value: PolicyMode; label: string; desc: string }> = [
  { value: 'rules', label: '拦截审核规则', desc: '按下面这份规则清单拦；A2UI 工具同样需要确认。' },
  { value: 'a2ui', label: '只拦 A2UI', desc: '只拦 A2UI 工具和 ask；规则清单不生效，直接放行。' },
  { value: 'off', label: '完全不拦截', desc: '全部放行；ask 会被直接打回并说明原因，不会弹卡。' },
]

async function persist(rules: ApprovalRuleRow[], nextMode = mode.value): Promise<void> {
  busy.value = true
  try {
    await agent.savePolicy({ enabled: nextMode === 'rules', mode: nextMode, rules })
  } finally {
    busy.value = false
  }
}
function pickMode(next: PolicyMode): void {
  if (next === mode.value) return
  void persist(s.policy.rules, next)
}
function toggleRule(rule: ApprovalRuleRow): void {
  if (rule.alwaysAsk) return
  void persist(s.policy.rules.map((r) => (r.id === rule.id ? { ...r, ask: !r.ask } : r)))
}
function removeRule(rule: ApprovalRuleRow): void {
  if (rule.builtin) return
  void persist(s.policy.rules.filter((r) => r.id !== rule.id))
}
function addRule(): void {
  const pattern = draft.value.trim()
  if (!pattern) return
  draft.value = ''
  void persist([...s.policy.rules, { id: pattern, pattern, ask: true, source: 'manual' }])
}
function quickAdd(pattern: string, label?: string): void {
  void persist([...s.policy.rules, { id: pattern, pattern, ask: true, source: 'manual', ...(label ? { label } : {}) }])
}

function openEdit(rule: ApprovalRuleRow): void {
  editingId.value = rule.id
  editForm.value = { pattern: rule.pattern, label: rule.label ?? '' }
  s.error = ''
}

function backToList(): void {
  editingId.value = ''
  s.error = ''
}

async function saveEdit(): Promise<void> {
  const rule = editing.value
  const pattern = editForm.value.pattern.trim()
  if (!rule) return
  if (!pattern) {
    s.error = '匹配模式不能为空'
    return
  }
  await persist(
    s.policy.rules.map((r) =>
      r.id === rule.id
        ? { id: r.id, pattern, ask: r.ask, ...(editForm.value.label.trim() ? { label: editForm.value.label.trim() } : {}) }
        : r,
    ),
  )
  if (!s.error) backToList()
}

/** 单条恢复：内置的换回出厂名字与模式；自建规则没有出厂版，按钮禁用 */
async function restoreOne(rule: ApprovalRuleRow): Promise<void> {
  const d = defaultOf(rule)
  if (!d) return
  const ok = await feedback?.confirm({
    title: '恢复这条规则的默认值？',
    description: '会把匹配模式改成「' + d.pattern + '」，说明改成「' + (d.label ?? '') + '」。',
    confirmText: '恢复默认',
    cancelText: '取消',
  })
  if (!ok) return
  await persist(s.policy.rules.map((r) => (r.id === rule.id ? { ...r, pattern: d.pattern, label: d.label } : r)))
}

/** 整份规则恢复出厂（用户口径：改坏了能直接退回） */
async function restoreAll(): Promise<void> {
  const ok = await feedback?.confirm({
    title: '恢复全部审批规则？',
    description: '会丢掉你自建的规则，并把这 ' + DEFAULT_RULES.length + ' 条出厂规则放回来；总开关也会重新打开。',
    confirmText: '恢复默认',
    cancelText: '取消',
    tone: 'destructive',
  })
  if (!ok) return
  busy.value = true
  try {
    await agent.restorePolicy()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="ap ap-rules">
    <p v-if="s.error" class="ap-error">{{ s.error }}</p>

    <!-- ==================== 编辑一条规则（二级页） ==================== -->
    <template v-if="editing">
      <div class="ap-rule-detail-head">
        <Button variant="ghost" type="button" class="ap-rule-back" @click="backToList">
          <ArrowLeft aria-hidden="true" /> 返回规则列表
        </Button>
        <span class="ap-rule-detail-actions">
          <Button
            v-if="defaultOf(editing)"
            variant="outline"
            type="button"
            :disabled="busy"
            aria-label="恢复这条规则的默认值"
            @click="restoreOne(editing)"
          >
            <RotateCcw aria-hidden="true" /> 恢复默认
          </Button>
          <Button type="button" :disabled="busy || !editDirty" @click="saveEdit">
            <Save aria-hidden="true" /> 保存
          </Button>
        </span>
      </div>
      <h3 class="ap-rule-detail-title">编辑规则 · {{ editing.pattern }}</h3>
      <p class="ap-hint">匹配模式支持 * 通配，例如 mcp__smart__* 或 exec_command。</p>

      <ShadcnSettingsSection title="规则" class="ap-flush-card">
        <ShadcnSettingsRow label="匹配模式" description="工具名，或带 * 的通配；例如 mcp__{服务名}__*">
          <Input v-model="editForm.pattern" class="ap-input" aria-label="匹配模式" placeholder="例如：exec_command" />
        </ShadcnSettingsRow>
        <ShadcnSettingsRow label="说明" description="只是给人看的标签，可以留空">
          <Input v-model="editForm.label" class="ap-input" aria-label="规则说明" placeholder="例如：执行命令" />
        </ShadcnSettingsRow>
        <ShadcnSettingsRow label="命中时询问" description="关掉 = 命中这条时直接放行">
          <Switch
            :model-value="editing.ask"
            aria-label="命中时询问"
            @update:model-value="toggleRule(editing)"
          />
        </ShadcnSettingsRow>
      </ShadcnSettingsSection>
    </template>

    <!-- ==================== 列表态 ==================== -->
    <template v-else>
      <div class="ap-rule-toolbar">
        <span class="ap-hint">{{ s.policy.rules.length }} 条规则 · 点「编辑」改模式与说明</span>
        <Button variant="outline" type="button" :disabled="busy" @click="restoreAll">
          <RotateCcw aria-hidden="true" /> 恢复默认
        </Button>
      </div>

      <ShadcnSettingsSection title="审核模式" description="决定工具调用要不要先停下来问你；与输入框左下角的审核模式是同一个开关">
        <div class="ap-mode-list" role="radiogroup" aria-label="审核模式">
          <button
            v-for="m in MODES"
            :key="m.value"
            type="button"
            role="radio"
            class="ap-mode-item"
            :class="{ 'is-active': mode === m.value }"
            :aria-checked="mode === m.value"
            :disabled="busy"
            @click="pickMode(m.value)"
          >
            <span class="ap-mode-title">
              <span class="ap-mode-radio" aria-hidden="true" />
              <span class="ap-mode-label">{{ m.label }}</span>
            </span>
            <span class="ap-mode-desc">{{ m.desc }}</span>
          </button>
        </div>
      </ShadcnSettingsSection>

      <ShadcnSettingsSection title="需要审批的工具" :description="s.policy.rules.length + ' 条规则'" class="ap-flush-card">
        <div v-for="r in s.policy.rules" :key="r.id" class="ap-rule-row">
          <div class="ap-rule-main">
            <div class="ap-rule-title">
              <span class="ap-rule-pattern">{{ r.pattern }}</span>
              <Badge v-if="r.alwaysAsk" variant="secondary">永远询问</Badge>
              <Badge v-else-if="defaultOf(r)" variant="secondary">出厂</Badge>
            </div>
            <div class="ap-rule-desc">{{ r.label || (r.ask ? '命中即询问' : '直接放行') }}</div>
          </div>
          <div class="ap-rule-actions">
            <Switch
              :model-value="r.ask"
              :aria-label="'切换 ' + r.pattern + ' 是否需要审批'"
              :disabled="busy || r.alwaysAsk"
              @update:model-value="toggleRule(r)"
            />
            <Button variant="outline" type="button" :aria-label="'编辑规则 ' + r.pattern" @click="openEdit(r)">编辑</Button>
            <Button
              variant="destructive"
              type="button"
              :aria-label="'删除规则 ' + r.pattern"
              :disabled="busy || r.builtin"
              @click="removeRule(r)"
            >
              <Trash2 aria-hidden="true" /> 删除
            </Button>
          </div>
        </div>
        <p v-if="!s.policy.rules.length" class="ap-empty">没有任何规则 —— 一切都会被放行</p>
      </ShadcnSettingsSection>

      <ShadcnSettingsSection title="添加规则" description="匹配模式支持 * 通配，例如 mcp__smart__* 或 exec_command">
        <form class="ap-form-stack ap-rule-form" @submit.prevent="addRule">
          <div class="ap-form-actions">
            <Input v-model="draft" aria-label="匹配模式" placeholder="例如：mcp__{服务名}__*" />
            <Button type="submit" :disabled="busy || !draft.trim()">
              <Plus aria-hidden="true" /> 添加
            </Button>
          </div>
          <div class="ap-quick">
            <span class="ap-tag">快加：</span>
            <Button variant="outline" type="button" @click="quickAdd('mcp__smart__*', 'smart MCP 全部工具')">smart MCP</Button>
            <Button variant="outline" type="button" @click="quickAdd('exec_command', '执行命令')">执行命令</Button>
            <Button variant="outline" type="button" @click="quickAdd('write_file', '写文件')">写文件</Button>
          </div>
        </form>
      </ShadcnSettingsSection>
    </template>
  </div>
</template>

<style scoped>
.ap-rule-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.ap-rule-form { padding: 10px 0; }
.ap-form-actions { display: flex; align-items: center; gap: 8px; }
.ap-form-actions :deep(input) { flex: 1; }
.ap-rule-actions { display: flex; align-items: center; gap: 6px; flex: none; }
.ap-rule-row { display: flex; align-items: center; gap: 12px; padding: 9px 0; }
.ap-rule-row + .ap-rule-row { border-top: 1px solid var(--ui-line-faint, #eef0f4); }
.ap-rule-main { flex: 1; min-width: 0; }
.ap-rule-title { display: flex; align-items: center; gap: 6px; }
.ap-rule-pattern { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--plume-size-control-font, 0.875rem); font-family: var(--font-mono, ui-monospace, monospace); color: var(--ui-ink, #18202b); }
.ap-rule-desc { font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px); color: var(--ui-ink-dim, #6b7280); }
.ap-rule-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ap-rule-back { margin-left: -8px; padding-inline: 8px; color: var(--ui-ink-dim, #6b7280); }
.ap-rule-detail-actions { display: flex; align-items: center; gap: 8px; }
.ap-rule-detail-title { margin: 6px 0 0; font-size: calc(var(--plume-size-control-font, 0.875rem) + 2px); font-weight: 700; color: var(--ui-ink, #18202b); }
.ap-input { width: 100%; }
.ap-flush-card :deep(.shadcn-settings-section__body) { border: 0; background: transparent; padding: 0; overflow: visible; }

/* —— 审核模式三档 —— 单选列表：点整行切换，选中行描边 + 实心圆点 */
.ap-mode-list { display: flex; flex-direction: column; gap: 8px; }
.ap-mode-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--ui-line, #e2e5ea);
  border-radius: var(--plume-control-radius, 8px);
  background: var(--ui-panel-soft, #fff);
  text-align: left;
  cursor: pointer;
}
.ap-mode-item:disabled { cursor: not-allowed; opacity: 0.6; }
.ap-mode-item.is-active { border-color: var(--ui-accent, #2f6fed); }
.ap-mode-title { display: flex; align-items: center; gap: 8px; }
.ap-mode-radio {
  flex: none;
  width: 14px;
  height: 14px;
  border: 1px solid var(--ui-line, #e2e5ea);
  border-radius: 999px;
}
.ap-mode-item.is-active .ap-mode-radio {
  border: 4px solid var(--ui-accent, #2f6fed);
}
.ap-mode-label { font-size: var(--plume-size-control-font, 0.875rem); font-weight: 600; color: var(--ui-ink, #18202b); }
.ap-mode-desc { padding-left: 22px; font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px); color: var(--ui-ink-dim, #6b7280); }
</style>
