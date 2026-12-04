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

const Button = useUiComponent('Button')
const Input = useUiComponent('Input')
const Badge = useUiComponent('Badge')
const ShadcnSettingsSection = useUiComponent('settingsSection')

const agent = useAgent()
const s = agent.state

/** 「全局（项目共享）」组：不随配置切换 */
type GlobalTabKey = 'models' | 'title'
/** 「当前配置」组：跟着配置切换 */
type ScopedTabKey = 'skills' | 'mcp' | 'rules' | 'agentPrompt' | 'prompt' | 'template'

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
const profileOptions = computed(() => s.profiles.map((p) => ({ label: p.id, value: p.id })))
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
        <Button variant="ghost" size="xs" type="button" @click="managing = !managing">
          {{ managing ? '收起管理' : '管理配置' }}
        </Button>
      </div>

      <div class="asp-profiles">
        <span class="asp-profiles-label">
          <Sparkles :size="12" aria-hidden="true" />
          正在查看
        </span>
        <div class="asp-chip-row" role="tablist" aria-label="Agent 配置">
          <button
            v-for="p in s.profiles"
            :key="p.id"
            type="button"
            role="tab"
            class="asp-chip"
            :class="{ 'is-on': p.id === s.activeProfileId }"
            :aria-selected="p.id === s.activeProfileId"
            @click="pickProfile(p.id)"
          >
            {{ p.id }}
            <span v-if="p.builtin" class="asp-chip-tag">默认</span>
          </button>
          <button type="button" class="asp-chip asp-chip-add" @click="managing = true; creating = true">
            <FolderPlus :size="12" aria-hidden="true" /> 新建
          </button>
        </div>
      </div>

      <!-- 管理抽屉：低频动作收进来 -->
      <div v-if="managing" class="asp-manage">
        <div v-if="creating" class="asp-manage-row">
          <Input v-model="newProfileId" class="asp-manage-input" aria-label="新配置名" placeholder="配置名：字母 / 数字 / 下划线" />
          <Button size="sm" type="button" :disabled="!newProfileId.trim()" @click="createProfile">创建</Button>
          <Button variant="outline" size="sm" type="button" @click="creating = false">取消</Button>
        </div>
        <div v-else class="asp-manage-row">
          <span class="asp-hint">为当前画布指定默认配置；不指定 = 跟随全局默认。</span>
        </div>
        <div class="asp-manage-row">
          <span class="asp-manage-label">画布绑定</span>
          <span class="asp-manage-value">{{ canvasBindingLabel }}</span>
          <select class="asp-manage-select" :value="s.canvasProfileId || FOLLOW_DEFAULT" aria-label="选择当前画布使用的配置" @change="pickCanvasProfile(String(($event.target as HTMLSelectElement).value))">
            <option v-for="c in canvasChoices" :key="c.value" :value="c.value">{{ c.label }}</option>
          </select>
        </div>
      </div>
    </div>

    <!-- ==================== 页签：全局组 ==================== -->
    <div class="asp-group">
      <div class="asp-group-head">
        <Badge variant="secondary" class="asp-group-badge">全局 · 项目共享</Badge>
        <span class="asp-group-desc">所有 Agent 共用，不随上面选的配置变</span>
      </div>
      <div class="asp-chip-row asp-tab-row" role="tablist" aria-label="全局设置分类">
        <button
          v-for="t in GLOBAL_TABS"
          :key="t.key"
          type="button"
          role="tab"
          class="asp-chip asp-chip-tab"
          :class="{ 'is-on': group === 'global' && globalTab === t.key }"
          :aria-selected="group === 'global' && globalTab === t.key"
          :title="t.desc"
          @click="pickGlobal(t.key)"
        >{{ t.label }}</button>
      </div>
    </div>

    <!-- ==================== 页签：当前配置组 ==================== -->
    <div class="asp-group">
      <div class="asp-group-head">
        <Badge variant="secondary" class="asp-group-badge asp-group-badge--scoped">当前配置 · {{ activeLabel }}</Badge>
        <span class="asp-group-desc">只对选中配置生效；切配置后从这里看</span>
      </div>
      <div class="asp-chip-row asp-tab-row" role="tablist" aria-label="当前配置设置分类">
        <button
          v-for="t in SCOPED_TABS"
          :key="t.key"
          type="button"
          role="tab"
          class="asp-chip asp-chip-tab"
          :class="{ 'is-on': group === 'scoped' && scopedTab === t.key }"
          :aria-selected="group === 'scoped' && scopedTab === t.key"
          @click="pickScoped(t.key)"
        >{{ t.label }}</button>
      </div>
    </div>

    <p v-if="s.error" class="asp-err" :title="s.error">{{ s.error }}</p>

    <!-- ==================== 内容区 ==================== -->
    <div class="asp-body">
      <ModelsPage v-if="group === 'global' && globalTab === 'models'" />
      <TitleModelPage v-else-if="group === 'global' && globalTab === 'title'" />
      <SkillsPage v-else-if="group === 'scoped' && scopedTab === 'skills'" />
      <McpPage v-else-if="group === 'scoped' && scopedTab === 'mcp'" />
      <RulesPage v-else-if="group === 'scoped' && scopedTab === 'rules'" />
      <AgentPromptPage v-else-if="group === 'scoped' && scopedTab === 'agentPrompt'" />
      <PromptPage v-else-if="group === 'scoped' && scopedTab === 'prompt'" />
      <TemplatePage v-else-if="group === 'scoped' && scopedTab === 'template'" />
    </div>
  </div>
</template>

<style scoped>
/* ===== 顶部：画布绑定 + 配置 chips ===== */
.asp-top { display: flex; flex-direction: column; gap: 10px; padding: 10px 12px; border: 1px solid var(--ui-line-soft, #eef0f4); border-radius: 10px; background: var(--ui-panel-soft, #f8fafc); }
.asp-canvas-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.asp-canvas-label { flex: none; font-size: 11px; color: var(--ui-ink-dim, #6b7280); }
.asp-canvas-value { display: inline-flex; align-items: center; gap: 5px; min-width: 0; font-size: 12px; color: var(--ui-ink, #18202b); }
.asp-canvas-value strong { font-weight: 600; }
.asp-profiles { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.asp-profiles-label { display: inline-flex; align-items: center; gap: 4px; flex: none; font-size: 11px; color: var(--ui-ink-dim, #6b7280); }
.asp-chip-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.asp-chip {
  display: inline-flex; align-items: center; gap: 5px;
  height: 26px; padding: 0 10px;
  border: 1px solid var(--ui-line, #e2e5ea); border-radius: 999px;
  background: transparent; color: var(--ui-ink-dim, #6b7280);
  font-size: 12px; line-height: 24px; white-space: nowrap;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.asp-chip:hover { border-color: var(--ui-ink-mute, #8c95a3); color: var(--ui-ink, #18202b); }
.asp-chip.is-on {
  border-color: var(--ui-accent, #0891b2);
  background: var(--ui-accent-soft, rgb(8 145 178 / 0.12));
  color: var(--ui-accent-hover, #0e7490);
  font-weight: 600;
}
.asp-chip-tag { font-size: 10px; opacity: 0.8; }
.asp-chip-add { border-style: dashed; }

/* 管理抽屉 */
.asp-manage { display: flex; flex-direction: column; gap: 8px; padding: 8px 10px; border: 1px dashed var(--ui-line, #e2e5ea); border-radius: 8px; }
.asp-manage-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.asp-manage-label { flex: none; font-size: 11px; color: var(--ui-ink-dim, #6b7280); }
.asp-manage-value { font-size: 12px; color: var(--ui-ink, #18202b); font-weight: 600; }
.asp-manage-input { width: 200px; }
.asp-manage-select {
  height: 28px; padding: 0 8px; max-width: 220px;
  border: 1px solid var(--ui-line, #e2e5ea); border-radius: 8px;
  background: var(--ui-panel, #fff); color: var(--ui-ink, #18202b); font-size: 12px;
}

/* ===== 分组页签 ===== */
.asp-group { display: flex; flex-direction: column; gap: 6px; }
.asp-group-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.asp-group-badge { flex: none; }
.asp-group-badge--scoped { border-color: var(--ui-accent, #0891b2); color: var(--ui-accent-hover, #0e7490); }
.asp-group-desc { font-size: 10px; color: var(--ui-ink-mute, #8c95a3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.asp-tab-row { padding-bottom: 2px; border-bottom: 1px solid var(--ui-line-soft, #eef0f4); }
.asp-chip-tab { height: 28px; }

.asp { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.asp-err { margin: 0; padding: 8px 10px; border: 1px solid var(--ui-danger, #ef4444); border-radius: 8px; font-size: 12px; color: var(--ui-danger, #ef4444); }
.asp-body { display: flex; flex-direction: column; min-width: 0; }
</style>
