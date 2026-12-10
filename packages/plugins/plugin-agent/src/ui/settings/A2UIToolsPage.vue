<script setup lang="ts">
/**
 * A2UI 工具设置页。
 *
 * 流程固定为：选工具 → 生成 component / HTML → 预览 → 验证通过 → 保存。
 * 运行时只读保存结果，不再临时调用模型生成界面。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import { Eye, Plus, RefreshCw, Save, Trash2, WandSparkles } from 'lucide-vue-next'
import { useAgent } from '../../plugin/useAgent.js'
import type { McpProbeResult } from '../../service/types.js'
import { BUILTIN_GENERATION_TOOL, schemaHash, specMatchesSchema, type A2UIToolSpec } from '../../model/a2ui.js'
import { loadGenerationActions } from '../../model/generationActions.js'
import { actionToFields } from '../../model/approvalUi.js'
import HtmlCardFrame from '../render/HtmlCardFrame.vue'
import './settings.css'

const Button = useUiComponent('Button')
const Badge = useUiComponent('Badge')
const Input = useUiComponent('Input')
const Switch = useUiComponent('Switch')
const Select = useUiComponent('Select')
const SelectContent = useUiComponent('SelectContent')
const SelectItem = useUiComponent('SelectItem')
const SelectTrigger = useUiComponent('SelectTrigger')
const SelectValue = useUiComponent('SelectValue')
const ToolParamGroup = useUiComponent('toolParamGroup')
const ShadcnSettingsSection = useUiComponent('settingsSection')
const ShadcnSettingsRow = useUiComponent('settingsRow')

const agent = useAgent()
const s = agent.state
const tools = ref<McpProbeResult['tools']>([])
const probing = ref(false)
const editing = ref(false)
const selectedTool = ref('')
const mode = ref<'component' | 'html'>('component')
const title = ref('')
const description = ref('')
const instruction = ref('')
const modelRef = ref('')
const generating = ref(false)
const previewReady = ref(false)
const previewSpec = ref<A2UIToolSpec | null>(null)
const previewError = ref('')
const saving = ref(false)

const toolMap = computed(() => new Map(tools.value.map((t) => [t.fullName, t])))
const selected = computed(() => toolMap.value.get(selectedTool.value))
const modelChoices = computed(() =>
  s.models.filter((m) => m.hasKey).map((m) => ({
    value: m.provider + '::' + m.modelId,
    label: (m.displayName || m.modelId) + ' · ' + m.provider,
  })),
)
const previewValues = computed(() => {
  const out: Record<string, unknown> = {}
  const source = selectedPreviewSpec.value?.fields ?? previewSpec.value?.fields ?? []
  for (const field of source) {
    if (field.default !== undefined) out[field.key] = field.default
  }
  return out
})
const selectedPreviewSpec = ref<A2UIToolSpec | null>(null)
const builtinPreviewLoading = ref(false)
const canSave = computed(() =>
  Boolean(previewSpec.value) && previewReady.value && !previewError.value && !generating.value,
)

function modelValueOf(spec?: A2UIToolSpec): string {
  const generator = spec?.generator
  if (!generator) return ''
  const value = generator.provider + '::' + generator.modelId
  return modelChoices.value.some((item) => item.value === value) ? value : ''
}

function rememberedModel(): string {
  const saved = s.a2uiTools.map(modelValueOf).find(Boolean)
  return saved || modelChoices.value[0]?.value || ''
}

function baseName(name: string): string {
  return name.replace(/^mcp__[A-Za-z0-9_-]+__/, '')
}

function schemaOf(toolName: string): Record<string, unknown> {
  return toolMap.value.get(toolName)?.parameters ?? {}
}

function needsRegenerate(spec: A2UIToolSpec): boolean {
  const tool = toolMap.value.get(spec.toolName)
  return Boolean(tool && !specMatchesSchema(spec, tool.parameters ?? {}))
}

function startAdd(): void {
  editing.value = true
  selectedTool.value = tools.value[0]?.fullName ?? ''
  mode.value = 'component'
  title.value = ''
  description.value = ''
  instruction.value = ''
  modelRef.value = rememberedModel()
  previewSpec.value = null
  previewReady.value = false
  previewError.value = ''
  s.error = ''
}

function startEdit(spec: A2UIToolSpec): void {
  editing.value = true
  selectedTool.value = spec.toolName
  mode.value = spec.kind
  title.value = spec.title ?? ''
  description.value = spec.description ?? ''
  instruction.value = ''
  previewSpec.value = spec
  previewReady.value = spec.kind === 'component'
  modelRef.value = modelValueOf(spec) || modelRef.value
  previewError.value = ''
  s.error = ''
}

function closeEditor(): void {
  editing.value = false
  previewError.value = ''
}

function viewSpec(spec: A2UIToolSpec): void {
  selectedPreviewSpec.value = spec
}

async function viewBuiltinGeneration(): Promise<void> {
  builtinPreviewLoading.value = true
  try {
    const actions = await loadGenerationActions()
    const action = actions[0]
    selectedPreviewSpec.value = {
      version: 1,
      kind: 'component',
      toolName: BUILTIN_GENERATION_TOOL,
      title: '生成模型（内置）',
      description: '字段来自当前生成动作清单。',
      fields: action ? actionToFields(action) : [],
      fallbackJson: !action,
      schemaHash: 'builtin-generation',
    }
  } finally {
    builtinPreviewLoading.value = false
  }
}

function closePreview(): void {
  selectedPreviewSpec.value = null
}

function modelParts(): { provider?: string; modelId?: string } {
  const [provider, modelId] = modelRef.value.split('::')
  return {
    ...(provider ? { provider } : {}),
    ...(modelId ? { modelId } : {}),
  }
}

async function generate(): Promise<void> {
  if (!selected.value) {
    s.error = '先选一个 MCP 工具'
    return
  }
  generating.value = true
  previewError.value = ''
  previewReady.value = false
  try {
    const spec = await agent.generateA2UI({
      toolName: selected.value.fullName,
      schema: selected.value.parameters ?? {},
      mode: mode.value,
      title: title.value.trim() || baseName(selected.value.fullName),
      ...(mode.value === 'html' ? modelParts() : {}),
      ...(mode.value === 'html' && instruction.value.trim() ? { instruction: instruction.value.trim() } : {}),
    })
    const parts = modelParts()
    previewSpec.value =
      mode.value === 'html' && parts.provider && parts.modelId
        ? { ...spec, generator: { provider: parts.provider, modelId: parts.modelId } }
        : spec
    previewReady.value = mode.value === 'component'
  } catch (err) {
    previewError.value = err instanceof Error ? err.message : String(err)
  } finally {
    generating.value = false
  }
}

async function save(): Promise<void> {
  if (!previewSpec.value || !canSave.value) return
  saving.value = true
  try {
    await agent.saveA2UI({
      ...previewSpec.value,
      ...(title.value.trim() ? { title: title.value.trim() } : {}),
      ...(description.value.trim() ? { description: description.value.trim() } : {}),
    })
    editing.value = false
  } finally {
    saving.value = false
  }
}

async function remove(spec: A2UIToolSpec): Promise<void> {
  await agent.removeA2UI(spec.toolName)
}

async function probe(): Promise<void> {
  probing.value = true
  try {
    const r = await agent.probeMcp()
    tools.value = r.tools
  } finally {
    probing.value = false
  }
}

watch(selectedTool, (name) => {
  const tool = toolMap.value.get(name)
  if (!tool) return
  if (!title.value.trim() || title.value === baseName(name)) title.value = baseName(name)
  description.value = tool.description || ''
  previewSpec.value = null
  previewReady.value = false
})

watch(mode, () => {
  previewSpec.value = null
  previewReady.value = false
})

onMounted(async () => {
  await Promise.all([agent.loadA2UI(), probe()])
})
</script>

<template>
  <div class="ap ap-a2ui">
    <p v-if="s.error" class="ap-error">{{ s.error }}</p>

    <template v-if="editing">
      <div class="ap-rule-toolbar">
        <Button variant="ghost" type="button" @click="closeEditor">← 返回 A2UI 工具</Button>
        <Button variant="outline" type="button" :disabled="probing" @click="probe">
          <RefreshCw aria-hidden="true" /> 重新读取工具
        </Button>
      </div>

      <ShadcnSettingsSection title="选择工具">
        <ShadcnSettingsRow label="MCP 工具" description="只从这里列出的工具生成界面">
          <Select v-model="selectedTool">
            <SelectTrigger class="ap-a2ui-select" aria-label="选择 MCP 工具">
              <SelectValue placeholder="选择工具" />
            </SelectTrigger>
            <SelectContent class="settings-floating-layer">
              <SelectItem v-for="tool in tools" :key="tool.fullName" :value="tool.fullName">
                {{ tool.fullName }}
              </SelectItem>
            </SelectContent>
          </Select>
        </ShadcnSettingsRow>
        <ShadcnSettingsRow label="标题">
          <Input v-model="title" class="ap-input" aria-label="A2UI 标题" placeholder="卡片标题" />
        </ShadcnSettingsRow>
        <ShadcnSettingsRow label="说明">
          <Input v-model="description" class="ap-input" aria-label="A2UI 说明" placeholder="可选" />
        </ShadcnSettingsRow>
      </ShadcnSettingsSection>

      <ShadcnSettingsSection title="生成方式">
        <ShadcnSettingsRow label="HTML 整页" description="关 = 从 inputSchema 自动生成参数组件">
          <Switch :model-value="mode === 'html'" aria-label="使用 HTML 界面"
            @update:model-value="(v: boolean) => (mode = v ? 'html' : 'component')" />
        </ShadcnSettingsRow>
        <ShadcnSettingsRow v-if="mode === 'html'" label="生成模型" description="只在设置页生成，运行时不再调用模型">
          <Select v-model="modelRef">
            <SelectTrigger class="ap-a2ui-select" aria-label="选择 UI 生成模型">
              <SelectValue placeholder="选择模型" />
            </SelectTrigger>
            <SelectContent class="settings-floating-layer">
              <SelectItem v-for="m in modelChoices" :key="m.value" :value="m.value">{{ m.label }}</SelectItem>
            </SelectContent>
          </Select>
        </ShadcnSettingsRow>
        <ShadcnSettingsRow v-if="mode === 'html'" label="额外要求">
          <Input v-model="instruction" class="ap-input" aria-label="HTML 生成要求"
            placeholder="例如：做成颜色画廊，支持点选色卡" />
        </ShadcnSettingsRow>
      </ShadcnSettingsSection>

      <div class="ap-a2ui-actions">
        <Button type="button" :disabled="generating || !selectedTool" @click="generate">
          <WandSparkles aria-hidden="true" /> {{ generating ? '生成中…' : '生成并预览' }}
        </Button>
      </div>

      <ShadcnSettingsSection title="预览" :description="previewReady ? '验证通过，可以保存' : '先生成并确认预览'">
        <p v-if="previewError" class="ap-error">{{ previewError }}</p>
        <p v-if="!previewSpec" class="ap-empty">还没有生成界面。</p>
        <template v-else>
          <div class="ap-a2ui-preview-head">
            <Badge variant="secondary">{{ previewSpec.kind === 'html' ? 'HTML' : '组件' }}</Badge>
            <span>{{ previewSpec.toolName }}</span>
          </div>
          <ToolParamGroup v-if="previewSpec.kind === 'component' && previewSpec.fields?.length"
            :params="previewSpec.fields" :values="previewValues" id-prefix="a2ui-preview" />
          <p v-else-if="previewSpec.kind === 'component'" class="ap-empty">schema 太复杂，运行时会显示 JSON 编辑器。</p>
          <HtmlCardFrame v-else-if="previewSpec.html" :key="previewSpec.schemaHash + previewSpec.html.length"
            :html="previewSpec.html" :title="previewSpec.title || 'A2UI 预览'"
            @ready="previewReady = true" />
        </template>
      </ShadcnSettingsSection>

      <div class="ap-a2ui-actions">
        <Button variant="outline" type="button" @click="closeEditor">取消</Button>
        <Button type="button" :disabled="saving || !canSave" @click="save">
          <Save aria-hidden="true" /> 保存 A2UI
        </Button>
      </div>
    </template>

    <template v-else>
      <div class="ap-rule-toolbar">
        <span class="ap-hint">{{ s.a2uiTools.length }} 个工具已配置</span>
        <span class="ap-a2ui-toolbar-actions">
          <Button variant="outline" type="button" :disabled="probing" @click="probe">
            <RefreshCw aria-hidden="true" /> 读取工具
          </Button>
          <Button type="button" @click="startAdd">
            <Plus aria-hidden="true" /> 添加工具
          </Button>
        </span>
      </div>

      <ShadcnSettingsSection title="A2UI 工具" :description="s.a2uiTools.length + 1 + ' 个工具使用界面'">
        <div class="ap-a2ui-row">
          <div class="ap-a2ui-main">
            <div class="ap-a2ui-title">
              <span class="ap-a2ui-name">生成模型（内置）</span>
              <Badge variant="secondary">内置动态 A2UI</Badge>
            </div>
            <div class="ap-a2ui-meta">{{ BUILTIN_GENERATION_TOOL }}</div>
          </div>
          <div class="ap-a2ui-row-actions">
            <Button variant="ghost" type="button" :disabled="builtinPreviewLoading" @click="viewBuiltinGeneration">
              <Eye aria-hidden="true" /> {{ builtinPreviewLoading ? '加载中…' : '预览' }}
            </Button>
          </div>
        </div>
        <div class="ap-a2ui-preview" v-if="selectedPreviewSpec">
          <div class="ap-a2ui-preview-head">
            <Badge variant="secondary">{{ selectedPreviewSpec.kind === 'html' ? 'HTML' : '组件' }}</Badge>
            <span>{{ selectedPreviewSpec.toolName }}</span>
            <span class="ac-tb-spacer"></span>
            <Button variant="ghost" type="button" @click="closePreview">关闭</Button>
          </div>
          <ToolParamGroup v-if="selectedPreviewSpec.kind === 'component' && selectedPreviewSpec.fields?.length"
            :params="selectedPreviewSpec.fields" :values="previewValues" id-prefix="a2ui-view" />
          <p v-else-if="selectedPreviewSpec.kind === 'component'" class="ap-empty">schema 太复杂，运行时会显示 JSON 编辑器。</p>
          <HtmlCardFrame v-else-if="selectedPreviewSpec.html" :key="selectedPreviewSpec.schemaHash + selectedPreviewSpec.html.length"
            :html="selectedPreviewSpec.html" :title="selectedPreviewSpec.title || 'A2UI 预览'" />
        </div>
        <div v-for="spec in s.a2uiTools" :key="spec.toolName" class="ap-a2ui-row">
          <div class="ap-a2ui-main">
            <div class="ap-a2ui-title">
              <span class="ap-a2ui-name">{{ spec.title || baseName(spec.toolName) }}</span>
              <Badge variant="secondary">{{ spec.kind === 'html' ? 'HTML' : '组件' }}</Badge>
              <Badge v-if="needsRegenerate(spec)" variant="destructive">schema 已变化</Badge>
            </div>
            <div class="ap-a2ui-meta">{{ spec.toolName }}</div>
          </div>
          <div class="ap-a2ui-row-actions">
            <Button variant="ghost" type="button" @click="viewSpec(spec)">
              <Eye aria-hidden="true" /> 预览
            </Button>
            <Button variant="outline" type="button" @click="startEdit(spec)">
              <Eye aria-hidden="true" /> 编辑
            </Button>
            <Button variant="destructive" type="button" @click="remove(spec)">
              <Trash2 aria-hidden="true" /> 删除
            </Button>
          </div>
        </div>
        <p v-if="!s.a2uiTools.length" class="ap-empty">除了内置生成模型，还没有其它 A2UI 工具。</p>
      </ShadcnSettingsSection>
    </template>
  </div>
</template>

<style scoped>
.ap-a2ui { display: flex; flex-direction: column; gap: 12px; }
.ap-a2ui-toolbar-actions { display: inline-flex; align-items: center; gap: 8px; }
.ap-a2ui-select { width: min(420px, 100%); }
.ap-a2ui-actions { display: flex; justify-content: flex-end; gap: 8px; }
.ap-a2ui-row { display: flex; align-items: center; gap: 12px; padding: 10px 0; }
.ap-a2ui-row + .ap-a2ui-row { border-top: 1px solid var(--ui-line-faint, #eef0f4); }
.ap-a2ui-main { flex: 1; min-width: 0; }
.ap-a2ui-title { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.ap-a2ui-name { font-weight: 600; color: var(--ui-ink, #18202b); }
.ap-a2ui-meta { margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--font-mono, ui-monospace, monospace); font-size: calc(var(--plume-size-control-font, 0.875rem) - 2px); color: var(--ui-ink-dim, #6b7280); }
.ap-a2ui-row-actions { display: flex; align-items: center; gap: 6px; flex: none; }
.ap-a2ui-builtin-note { font-size: 12px; color: var(--ui-ink-dim, #6b7280); }
.ap-a2ui-preview-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-size: 12px; color: var(--ui-ink-dim, #6b7280); }
.ap-a2ui-preview { padding: 10px; border: 1px solid var(--ui-line-faint, #eef0f4); border-radius: 8px; background: var(--ui-panel-soft, #f8fafc); }
</style>
