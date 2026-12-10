<script setup lang="ts">
/**
 * A2UI 工具设置页。
 *
 * 流程固定为：选工具 → 生成 component / HTML → 预览 → 验证通过 → 保存。
 * 运行时只读保存结果，不再临时调用模型生成界面。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import { Eye, Plus, RefreshCw, Save, Trash2, WandSparkles, X } from 'lucide-vue-next'
import { useAgent } from '../../plugin/useAgent.js'
import type { McpProbeResult } from '../../service/types.js'
import { BUILTIN_GENERATION_TOOL, schemaHash, specMatchesSchema, type A2UIToolSpec } from '../../model/a2ui.js'
import {
  actionsForKind,
  builtinGenerationSpec,
  choiceItemsFromActions,
  loadGenerationActions,
  type GenerationActionView,
} from '../../model/generationActions.js'
import type { GenerationKind } from '../../model/generationDefaults.js'
import ChoicePicker from '../conversation/ChoicePicker.vue'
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
/*
 * 参数区用**面板本体**而不是 `toolParamGroup`：
 * 后者在「只有一个普通下拉参数」时会走 resolveInlineSoleSelect 直接铺一个裸下拉，
 * 标题和说明都被吞掉 —— 用户看到的就是「标题、描述什么都没有，就一个下拉框」。
 */
const ToolParamPanel = useUiComponent('toolParamGroupPanel')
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
/** 内置预览卡自己的默认值（每个参数铺它的 default，改模型就整张换掉） */
const builtinPreviewValues = computed(() => {
  const out: Record<string, unknown> = {}
  for (const field of builtinSpec.value?.fields ?? []) {
    if (field.default !== undefined) out[field.key] = field.default
  }
  return out
})
const selectedPreviewSpec = ref<A2UIToolSpec | null>(null)
const builtinPreviewLoading = ref(false)
/** 现在打开的是不是「内置生成模型」预览（否则是某个已保存工具的预览） */
const builtinPreviewOpen = ref(false)
/** 内置预览：选中的类型与动作 id（空 = 还没选） */
const builtinActions = ref<GenerationActionView[]>([])
const builtinKind = ref<GenerationKind>('image')
const builtinActionId = ref('')
/*
 * 默认卡片视图：预览区并排后模型列只有 ~310px 宽，分栏的左栏（平台列）会被压扁
 * （实测左栏吃满整列，右侧模型行只剩一条缝）。卡片视图单列，窄列里正好。
 * 用户仍可自己切到分栏。
 */
const builtinPickerView = ref<'card' | 'split'>('card')
const canSave = computed(() =>
  Boolean(previewSpec.value) && previewReady.value && !previewError.value && !generating.value,
)

/** 当前类型能选的模型（没声明 nodeTypes 的动作哪一类都能用） */
const builtinChoices = computed(() => actionsForKind(builtinActions.value, builtinKind.value))
const builtinChoiceItems = computed(() => choiceItemsFromActions(builtinChoices.value))
const builtinAction = computed(() =>
  builtinChoices.value.find((action) => action.id === builtinActionId.value),
)
/**
 * 预览卡的内容：**永远来自当前选中的那个动作**。
 * 当前类型一个模型都没有时就是 undefined —— 这时显示空态，
 * 不再偷偷退回「清单里的第一个」（那会预览出一个不属于当前类型的模型）。
 */
const builtinSpec = computed(() => (builtinAction.value ? builtinGenerationSpec(builtinAction.value) : undefined))

const BUILTIN_KINDS: Array<{ key: GenerationKind; label: string }> = [
  { key: 'image', label: '图片' },
  { key: 'video', label: '视频' },
  { key: 'audio', label: '音频' },
  { key: 'text', label: '文本' },
]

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
  builtinPreviewOpen.value = false
  selectedPreviewSpec.value = spec
}

/** 换类型：默认选中这个类型里的第一个模型，预览跟着换 */
function pickBuiltinKind(kind: GenerationKind): void {
  builtinKind.value = kind
  builtinActionId.value = actionsForKind(builtinActions.value, kind)[0]?.id ?? ''
}

function pickBuiltinAction(id: string): void {
  builtinActionId.value = id
}

async function viewBuiltinGeneration(): Promise<void> {
  builtinPreviewLoading.value = true
  try {
    const actions = await loadGenerationActions()
    builtinActions.value = actions
    builtinPreviewOpen.value = true
    // 第一次打开时按当前类型挑第一个；之后换类型 / 换模型由那两个函数负责
    builtinActionId.value = actionsForKind(actions, builtinKind.value)[0]?.id ?? ''
  } finally {
    builtinPreviewLoading.value = false
  }
}

function closePreview(): void {
  selectedPreviewSpec.value = null
  builtinPreviewOpen.value = false
  builtinActions.value = []
  builtinActionId.value = ''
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
          <div class="ap-a2ui-card-head">
            <div class="ap-a2ui-card-title">
              <Badge variant="secondary">{{ previewSpec.kind === 'html' ? 'HTML' : '组件' }}</Badge>
              <span class="ap-a2ui-name">{{ previewSpec.title || baseName(previewSpec.toolName) }}</span>
            </div>
            <p v-if="previewSpec.description" class="ap-a2ui-card-desc">{{ previewSpec.description }}</p>
            <p class="ap-a2ui-meta">{{ previewSpec.toolName }}</p>
          </div>
          <ToolParamPanel v-if="previewSpec.kind === 'component' && previewSpec.fields?.length"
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
        <div class="ap-a2ui-row" :class="{ 'is-open': builtinPreviewOpen }">
          <div class="ap-a2ui-main">
            <div class="ap-a2ui-title">
              <span class="ap-a2ui-name">生成模型（内置）</span>
              <Badge variant="secondary">内置动态 A2UI</Badge>
            </div>
            <div class="ap-a2ui-meta">{{ BUILTIN_GENERATION_TOOL }}</div>
            <p class="ap-a2ui-row-desc">
              每个生成模型有自己的参数界面。选一个模型，下面就是它真正会用到的参数卡片。
            </p>
          </div>
          <div class="ap-a2ui-row-actions">
            <Button variant="ghost" type="button" :disabled="builtinPreviewLoading" @click="viewBuiltinGeneration">
              <Eye aria-hidden="true" /> {{ builtinPreviewLoading ? '加载中…' : '预览' }}
            </Button>
          </div>
        </div>

        <!--
          内置生成模型预览：先选类型、再选模型；预览区显示的始终是**选中的那个模型**
          （用户口径 2026-12-10：以前固定取清单第一个，换个模型就对不上了）。
        -->
        <div class="ap-a2ui-preview" v-if="builtinPreviewOpen">
          <div class="ap-a2ui-preview-bar">
            <div class="ap-a2ui-kinds" role="tablist" aria-label="预览类型">
              <button v-for="kind in BUILTIN_KINDS" :key="kind.key" type="button" role="tab"
                class="ap-a2ui-kind" :class="{ 'is-active': builtinKind === kind.key }"
                :aria-selected="builtinKind === kind.key" @click="pickBuiltinKind(kind.key)">
                {{ kind.label }}
              </button>
            </div>
            <Button variant="ghost" size="icon-sm" type="button" aria-label="关闭预览" @click="closePreview">
              <X aria-hidden="true" />
            </Button>
          </div>

          <!--
            左选模型、右看预览：两块并排（用户口径 2026-12-10：以前上下排，
            选完模型要往下滚才看得到预览，等于「选中后不知道预览的是哪个模型」）。
          -->
          <div class="ap-a2ui-preview-body">
            <div class="ap-a2ui-picker">
              <ChoicePicker
                :items="builtinChoiceItems"
                :current-id="builtinActionId"
                :view="builtinPickerView"
                title="选择要预览的模型"
                placeholder="搜索模型…"
                rail-label="平台"
                group-by="platform"
                empty-text="这个类型还没有可用的生成模型"
                @update:view="builtinPickerView = $event"
                @pick="(item) => pickBuiltinAction(item.id)"
              />
            </div>

            <!-- 预览卡：标题 + 描述 + 工具名 + 真实参数（每个参数带自己的标题与说明） -->
            <div v-if="builtinSpec" class="ap-a2ui-card" aria-live="polite">
              <div class="ap-a2ui-card-head">
                <div class="ap-a2ui-card-title">
                  <Badge variant="secondary">{{ builtinSpec.kind === 'html' ? 'HTML' : '组件' }}</Badge>
                  <span class="ap-a2ui-name">{{ builtinSpec.title }}</span>
                </div>
                <p class="ap-a2ui-card-desc">{{ builtinSpec.description }}</p>
                <p class="ap-a2ui-meta">{{ builtinSpec.toolName }}</p>
              </div>
              <ToolParamPanel v-if="builtinSpec.fields?.length"
                :params="builtinSpec.fields" :values="builtinPreviewValues" id-prefix="a2ui-view" />
              <p v-else class="ap-empty">这个模型没有额外参数。</p>
            </div>
            <p v-else class="ap-empty">
              这个类型还没有可用的生成模型。换个类型，或到「平台」里给这个类型配置一个模型。
            </p>
          </div>
        </div>

        <!-- 已保存工具的预览：同样要有标题 / 说明 / 参数标题，不再只给一个裸控件 -->
        <div class="ap-a2ui-preview" v-if="selectedPreviewSpec && !builtinPreviewOpen">
          <div class="ap-a2ui-preview-bar">
            <span class="ap-a2ui-preview-hint">预览</span>
            <Button variant="ghost" size="icon-sm" type="button" aria-label="关闭预览" @click="closePreview">
              <X aria-hidden="true" />
            </Button>
          </div>
          <div class="ap-a2ui-card">
            <div class="ap-a2ui-card-head">
              <div class="ap-a2ui-card-title">
                <Badge variant="secondary">{{ selectedPreviewSpec.kind === 'html' ? 'HTML' : '组件' }}</Badge>
                <span class="ap-a2ui-name">
                  {{ selectedPreviewSpec.title || baseName(selectedPreviewSpec.toolName) }}
                </span>
              </div>
              <p v-if="selectedPreviewSpec.description" class="ap-a2ui-card-desc">
                {{ selectedPreviewSpec.description }}
              </p>
              <p class="ap-a2ui-meta">{{ selectedPreviewSpec.toolName }}</p>
            </div>
            <ToolParamPanel v-if="selectedPreviewSpec.kind === 'component' && selectedPreviewSpec.fields?.length"
              :params="selectedPreviewSpec.fields" :values="previewValues" id-prefix="a2ui-view" />
            <p v-else-if="selectedPreviewSpec.kind === 'component'" class="ap-empty">
              schema 太复杂，运行时会显示 JSON 编辑器。
            </p>
            <HtmlCardFrame v-else-if="selectedPreviewSpec.html"
              :key="selectedPreviewSpec.schemaHash + selectedPreviewSpec.html.length"
              :html="selectedPreviewSpec.html" :title="selectedPreviewSpec.title || 'A2UI 预览'" />
          </div>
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
.ap-a2ui-row-desc { margin: 4px 0 0; font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px); line-height: 1.55; color: var(--ui-ink-dim, #6b7280); }

/*
 * 预览区（用户口径 2026-12-10：以前这里只有一个裸下拉，看不懂在表达什么）。
 * 现在分成三段，层级一眼能分清：
 *   1. 顶条：类型切换 + 关闭；
 *   2. 模型选择器（卡片 / 分栏，和底栏同款）；
 *   3. 预览卡：标题 + 一句描述 + 工具名 + 该模型真实的参数（每个参数自带标题与说明）。
 */
.ap-a2ui-preview {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 4px 0 12px;
  padding: 12px;
  border: 1px solid var(--ui-line-faint, #eef0f4);
  border-radius: var(--plume-control-radius, 8px);
  background: var(--ui-panel-soft, #f8fafc);
  /* 下面并排两列按**这块的宽度**决定（容器查询），不是按窗口宽度 */
  container-type: inline-size;
}
.ap-a2ui-preview-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ap-a2ui-preview-hint { font-size: 12px; font-weight: 600; color: var(--ui-ink-dim, #6b7280); }

/* 类型切换：分段胶囊。选中态用强调色描边 + 浅底，与设置页其它选中态一致 */
.ap-a2ui-kinds { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 999px; background: var(--ui-veil, rgba(0, 0, 0, 0.04)); }
.ap-a2ui-kind {
  appearance: none;
  padding: 3px 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ui-ink-dim, #6b7280);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 20px;
  cursor: pointer;
}
.ap-a2ui-kind:hover { color: var(--ui-ink, #18202b); }
.ap-a2ui-kind.is-active {
  background: var(--ui-panel, #fff);
  color: var(--ui-ink, #18202b);
  box-shadow: 0 1px 3px rgb(15 23 42 / 0.12), 0 0 0 1px var(--ui-line, #e2e5ea);
}
.ap-a2ui-kind:focus-visible { outline: 2px solid color-mix(in srgb, var(--ui-accent, #0891b2) 60%, transparent); outline-offset: 1px; }

/*
 * 左选模型、右看预览，两块并排。
 *
 * 为什么并排：上下排时预览卡被挤到折叠线以下，用户选完模型要往下滚才看得到
 * 预览（实测预览卡 top=772、可视区到 742）—— 那就等于「选中后不知道预览的是哪个」。
 * 并排后两块同时在视野里；窄屏（设置面板放不下两列）自动回到上下排。
 */
.ap-a2ui-preview-body {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  align-items: start;
  gap: 12px;
}
/* 设置面板里的预览区实测约 620px 宽：再窄才退回上下排 */
@container (max-width: 560px) {
  .ap-a2ui-preview-body { grid-template-columns: minmax(0, 1fr); }
}
/* 模型选择器直接内嵌（不套下拉浮层）：设置页里它本来就该一直看得见。
   ChoicePicker 自带 460px 最小高度（为下拉浮层准备的），内嵌时收一收。 */
.ap-a2ui-picker {
  border: 1px solid var(--ui-line, #e2e5ea);
  border-radius: var(--plume-control-radius, 8px);
  background: var(--ui-panel, #fff);
  overflow: hidden;
  min-width: 0;
}
.ap-a2ui-picker :deep(.ac-panel) { min-height: 260px; }

/* 预览卡：选中哪个模型，下面这张卡就换成哪个模型的参数 */
.ap-a2ui-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--ui-line, #e2e5ea);
  border-radius: var(--plume-control-radius, 8px);
  background: var(--ui-panel, #fff);
  min-width: 0;
}
.ap-a2ui-card-head { display: flex; flex-direction: column; gap: 4px; }
.ap-a2ui-card-title { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.ap-a2ui-card-title .ap-a2ui-name { font-size: calc(var(--plume-size-control-font, 0.875rem) + 1px); }
.ap-a2ui-card-desc { margin: 0; font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px); line-height: 1.55; color: var(--ui-ink-dim, #6b7280); }
.ap-a2ui-card .ap-a2ui-meta { margin-top: 0; }
</style>
