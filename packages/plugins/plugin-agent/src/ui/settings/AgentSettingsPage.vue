<script setup lang="ts">
/**
 * AgentSettingsPage —— 设置面板里 Agent 这一页的整页。
 *
 * 结构（用户口径 2026-12-05 重构：先分「全局 / 当前配置」，再谈页签）：
 *   ① 顶部：当前画布用哪套 Agent（聊天实际生效的那套）+ 管理入口；
 *   ② 中间：两排页签 ——
 *      · 「全局（项目共享）」：模型接入 / 标题模型，不随配置切换；
 *      · 「当前配置」：技能 / MCP / 审批规则 / 三种提示词，跟着选中配置走；
 *   ③ 下面只渲染当前选中的那一块。
 *
 * 配置选择不用下拉：chips 一排平铺，点谁就是谁 —— 切换是**明确动作**，
 * 下拉容易在浏览时误触发（用户实测：下拉无法切换、且全局/私有混在一排分不清）。
 *
 * 页签与页面壳子按名从 UI 目录取（useUiComponent，由主题插件登记）——
 * 不直接 import 组件库，换主题时这里零改动。
 */
import { computed, onMounted, ref } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import { FolderPlus, Layers2, Sparkles } from 'lucide-vue-next'
import { useAgent } from '../../plugin/useAgent.js'
import './settings.css'
import ModelsPage from './ModelsPage.vue'
import SkillsPage from './SkillsPage.vue'
import McpPage from './McpPage.vue'
import RulesPage from './RulesPage.vue'
import PromptPage from './PromptPage.vue'
import TitleModelPage from './TitleModelPage.vue'
import AgentPromptPage from './AgentPromptPage.vue'
import TemplatePage from './TemplatePage.vue'
import A2UIToolsPage from './A2UIToolsPage.vue'
import GenerationDefaultsPage from './GenerationDefaultsPage.vue'

const Button = useUiComponent('Button')
const Input = useUiComponent('Input')
const Badge = useUiComponent('Badge')
const Tabs = useUiComponent('Tabs')
const TabsList = useUiComponent('TabsList')
const TabsTrigger = useUiComponent('TabsTrigger')
const Select = useUiComponent('Select')
const SelectContent = useUiComponent('SelectContent')
const SelectItem = useUiComponent('SelectItem')
const SelectTrigger = useUiComponent('SelectTrigger')
const SelectValue = useUiComponent('SelectValue')

const agent = useAgent()
const s = agent.state

/** 「全局（项目共享）」组：不随配置切换 */
type GlobalTabKey = 'models' | 'title'
/** 「当前配置」组：跟着配置切换 */
type ScopedTabKey = 'skills' | 'mcp' | 'rules' | 'a2ui' | 'defaults' | 'agentPrompt' | 'prompt' | 'template'

const GLOBAL_TABS: Array<{ key: GlobalTabKey; label: string; desc: string }> = [
  { key: 'models', label: '模型接入', desc: '所有 Agent 共用一份模型表' },
  { key: 'title', label: '标题模型', desc: '所有 Agent 共用（起名用）' },
]
// 三层的名字必须分清楚（用户口径 2026-10-14：从前只有「系统提示词」一个名字，
// 而它改的其实是模式清单 —— 名字指错了地方，比没有界面更坏）。
const SCOPED_TABS: Array<{ key: ScopedTabKey; label: string }> = [
  { key: 'skills', label: '技能' },
  { key: 'mcp', label: 'MCP 服务' },
  { key: 'rules', label: '审批规则' },
  { key: 'a2ui', label: 'A2UI 工具' },
  { key: 'defaults', label: '生成默认' },
  { key: 'agentPrompt', label: 'Agent 提示词' },
  { key: 'prompt', label: '模式提示词' },
  { key: 'template', label: '系统提示词' },
]

/** 当前在哪个组：'global' 或 'scoped'（scoped 页签只对选中配置生效） */
const group = ref<'global' | 'scoped'>('global')
const globalTab = ref<GlobalTabKey>('models')
const scopedTab = ref<ScopedTabKey>('skills')

/** 管理抽屉：新建 / 绑定画布这类「低频管理动作」收起来，不占日常浏览面积 */
const managing = ref(false)
const creating = ref(false)
const newProfileId = ref('')
/** 画布绑定：空串 = 跟随全局默认（Select 不接受空字符串 value，用哨兵） */
const FOLLOW_DEFAULT = '__follow__'

const activeProfile = computed(() =>
  s.profiles.find((p) => p.id === s.activeProfileId) ?? null,
)
const activeLabel = computed(() => activeProfile.value?.id ?? '（默认）')
const canvasChoices = computed(() => [
  { label: '（跟随全局默认）', value: FOLLOW_DEFAULT },
  ...s.profiles.map((p) => ({ label: p.id, value: p.id })),
])
const canvasBindingLabel = computed(() => s.canvasProfileId || '跟随全局默认')

function pickGlobal(key: string): void {
  group.value = 'global'
  globalTab.value = key as GlobalTabKey
}

function pickScoped(key: string): void {
  group.value = 'scoped'
  scopedTab.value = key as ScopedTabKey
}

/** 两排分类页签共用一个 Tabs 根；前缀区分「全局 / 当前配置」，同屏只会有一个激活项。 */
const activeTabValue = computed(() =>
  group.value === 'global' ? 'global:' + globalTab.value : 'scoped:' + scopedTab.value,
)

function pickTab(value: string): void {
  const [nextGroup, key] = value.split(':')
  if (nextGroup === 'global') pickGlobal(key)
  else pickScoped(key)
}

/** 切「看哪一套配置」：chips 点谁是谁；切完把页签留在当前配置组 */
async function pickProfile(id: string): Promise<void> {
  if (!id || id === s.activeProfileId) return
  try {
    await agent.openProfile(id)
    group.value = 'scoped'
  } catch (err) {
    s.error = err instanceof Error ? err.message : String(err)
  }
}

async function createProfile(): Promise<void> {
  const id = newProfileId.value.trim()
  if (!id) return
  try {
    await agent.createProfile(id)
    newProfileId.value = ''
    creating.value = false
    group.value = 'scoped'
  } catch (err) {
    s.error = err instanceof Error ? err.message : String(err)
  }
}

async function pickCanvasProfile(value: string): Promise<void> {
  try {
    await agent.bindCanvasProfile(value === FOLLOW_DEFAULT ? '' : value)
  } catch (err) {
    s.error = err instanceof Error ? err.message : String(err)
  }
}

onMounted(async () => {
  await agent.refresh()
  await agent.loadProfiles()
})
</script>

<template>
  <div class="asp">
    <!-- ==================== 顶部：当前画布用什么 + 配置切换 ==================== -->
    <div class="asp-top">
      <div class="asp-canvas-row">
        <span class="asp-canvas-label">当前画布使用</span>
        <span class="asp-canvas-value">
          <Layers2 :size="13" aria-hidden="true" />
          <strong>{{ canvasBindingLabel }}</strong>
        </span>
        <Button variant="ghost" type="button" @click="managing = !managing">
          {{ managing ? '收起管理' : '管理配置' }}
        </Button>
      </div>

      <div class="asp-profiles">
        <span class="asp-profiles-label">
          <Sparkles :size="12" aria-hidden="true" />
          正在查看
        </span>
        <div class="asp-profile-switch">
          <Tabs
            :model-value="s.activeProfileId"
            class="asp-profile-tabs"
            @update:model-value="pickProfile(String($event))"
          >
            <TabsList class="asp-profile-list" aria-label="Agent 配置">
              <TabsTrigger
                v-for="p in s.profiles"
                :key="p.id"
                :value="p.id"
                class="asp-profile-tab"
              >
                {{ p.id }}
                <Badge v-if="p.builtin" variant="secondary" class="asp-profile-badge">默认</Badge>
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <Button variant="outline" type="button" @click="managing = true; creating = true">
            <FolderPlus aria-hidden="true" /> 新建
          </Button>
        </div>
      </div>

      <!-- 管理抽屉：低频动作收进来 -->
      <div v-if="managing" class="asp-manage">
        <div v-if="creating" class="asp-manage-row">
          <Input v-model="newProfileId" class="asp-manage-input" aria-label="新配置名" placeholder="配置名：字母 / 数字 / 下划线" />
          <Button type="button" :disabled="!newProfileId.trim()" @click="createProfile">创建</Button>
          <Button variant="outline" type="button" @click="creating = false">取消</Button>
        </div>
        <div v-else class="asp-manage-row">
          <span class="asp-hint">为当前画布指定默认配置；不指定 = 跟随全局默认。</span>
        </div>
        <div class="asp-manage-row">
          <span class="asp-manage-label">画布绑定</span>
          <Select
            :model-value="s.canvasProfileId || FOLLOW_DEFAULT"
            @update:model-value="pickCanvasProfile(String($event))"
          >
            <SelectTrigger class="asp-manage-select" aria-label="选择当前画布使用的配置">
              <SelectValue />
            </SelectTrigger>
            <SelectContent class="settings-floating-layer" position="popper" side="bottom">
              <SelectItem v-for="c in canvasChoices" :key="c.value" :value="c.value">{{ c.label }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>

    <Tabs :model-value="activeTabValue" class="asp-groups" @update:model-value="pickTab(String($event))">
      <!-- ==================== 页签：全局组 ==================== -->
      <div class="asp-group">
        <div class="asp-group-head">
          <Badge variant="secondary" class="asp-group-badge">全局 · 项目共享</Badge>
          <span class="asp-group-desc">所有 Agent 共用，不随上面选的配置变</span>
        </div>
        <TabsList variant="line" class="asp-tab-list" aria-label="全局设置分类">
          <TabsTrigger
            v-for="t in GLOBAL_TABS"
            :key="t.key"
            :value="'global:' + t.key"
            class="asp-tab"
            :title="t.desc"
          >{{ t.label }}</TabsTrigger>
        </TabsList>
      </div>

      <!-- ==================== 页签：当前配置组 ==================== -->
      <div class="asp-group">
        <div class="asp-group-head">
          <Badge variant="secondary" class="asp-group-badge asp-group-badge--scoped">当前配置 · {{ activeLabel }}</Badge>
          <span class="asp-group-desc">只对选中配置生效；切配置后从这里看</span>
        </div>
        <TabsList variant="line" class="asp-tab-list" aria-label="当前配置设置分类">
          <TabsTrigger
            v-for="t in SCOPED_TABS"
            :key="t.key"
            :value="'scoped:' + t.key"
            class="asp-tab"
          >{{ t.label }}</TabsTrigger>
        </TabsList>
      </div>
    </Tabs>

    <p v-if="s.error" class="asp-err" :title="s.error">{{ s.error }}</p>

    <!-- ==================== 内容区 ==================== -->
    <div class="asp-body">
      <ModelsPage v-if="group === 'global' && globalTab === 'models'" />
      <TitleModelPage v-else-if="group === 'global' && globalTab === 'title'" />
      <SkillsPage v-else-if="group === 'scoped' && scopedTab === 'skills'" />
      <McpPage v-else-if="group === 'scoped' && scopedTab === 'mcp'" />
      <RulesPage v-else-if="group === 'scoped' && scopedTab === 'rules'" />
      <A2UIToolsPage v-else-if="group === 'scoped' && scopedTab === 'a2ui'" />
      <GenerationDefaultsPage v-else-if="group === 'scoped' && scopedTab === 'defaults'" />
      <AgentPromptPage v-else-if="group === 'scoped' && scopedTab === 'agentPrompt'" />
      <PromptPage v-else-if="group === 'scoped' && scopedTab === 'prompt'" />
      <TemplatePage v-else-if="group === 'scoped' && scopedTab === 'template'" />
    </div>
  </div>
</template>

<style scoped>
/* ===== 顶部：画布绑定 + 配置页签 ===== */
.asp-top {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--ui-line-soft, #eef0f4);
  border-radius: var(--plume-control-radius, var(--radius-control, 8px));
  background: var(--ui-panel-soft, #f8fafc);
}
 .asp-canvas-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.asp-canvas-label { flex: none; font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px); color: var(--ui-ink-dim, #6b7280); }
.asp-canvas-value { display: inline-flex; align-items: center; gap: 5px; min-width: 0; font-size: var(--plume-size-control-font, 0.875rem); color: var(--ui-ink, #18202b); }
.asp-canvas-value strong { font-weight: 600; }
.asp-profiles { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.asp-profiles-label { display: inline-flex; align-items: center; gap: 4px; flex: none; font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px); color: var(--ui-ink-dim, #6b7280); }
.asp-profile-switch { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.asp-profile-tabs { min-width: 0; }
/*
 * 配置页签里带「默认」小徽章，按钮本身 22px 高；如果列表再留上下内边距，
 * 整排会被撑到 26px（极小档实测），和同一行的 24px 按钮对不齐。
 * 这里只去掉纵向内边距，让 min-height 精确落在 24 / 28 / 32 / 36 / 40 五档。
 */
.asp-profile-list { flex-wrap: wrap; justify-content: flex-start; height: auto; min-height: var(--plume-size-control-h, 2.25rem); padding-block: 0; row-gap: 4px; }
.asp-profile-tab { flex: 0 0 auto; }
.asp-profile-badge { flex: none; }

/* 管理抽屉 */
.asp-manage { display: flex; flex-direction: column; gap: 8px; padding: 8px 10px; border: 1px dashed var(--ui-line, #e2e5ea); border-radius: var(--plume-control-radius, var(--radius-control, 8px)); }
 .asp-manage-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.asp-manage-label { flex: none; font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px); color: var(--ui-ink-dim, #6b7280); }
 .asp-manage-input { flex: 1 1 12rem; width: auto; min-width: 0; }
 .asp-manage-select { width: max-content; min-width: 10rem; max-width: 100%; }

/* ===== 分组页签 ===== */
.asp-groups { gap: 8px; }
.asp-group { display: flex; flex-direction: column; gap: 6px; }
.asp-group-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.asp-group-badge { flex: none; }
.asp-group-badge--scoped { border-color: var(--ui-accent, #0891b2); color: var(--ui-accent-hover, #0e7490); }
.asp-group-desc { font-size: calc(var(--plume-size-control-font, 0.875rem) - 2px); color: var(--ui-ink-mute, #8c95a3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.asp-tab-list {
  flex-wrap: wrap;
  justify-content: flex-start;
  height: auto;
  min-height: var(--plume-size-control-h, 2.25rem);
  padding: 0;
  border-bottom: 1px solid var(--ui-line-soft, #eef0f4);
}
.asp-tab { flex: 0 0 auto; }

.asp { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.asp-err { margin: 0; padding: 8px 10px; border: 1px solid var(--ui-danger, #ef4444); border-radius: var(--plume-control-radius, var(--radius-control, 8px)); font-size: var(--plume-size-control-font, 0.875rem); color: var(--ui-danger, #ef4444); }
.asp-body { display: flex; flex-direction: column; min-width: 0; }
</style>
