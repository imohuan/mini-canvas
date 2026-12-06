<script setup lang="ts">
/**
 * SettingsShortcutPanel —— 设置页里的快捷键配置面板。
 *
 * 复用帮助浮层同一套数据与管理器：分组列表、当前键位、行内 RemapPanel、
 * 冲突预检、重置、导入导出都在这里；不另写一套重映射引擎。
 * 容器由设置正文负责滚动（两套设置皮共用），本组件只画内容。
 */
import { computed, onMounted, ref } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import { AlertTriangle, Download, RotateCcw, Search, Upload } from 'lucide-vue-next'
import RemapPanel from './RemapPanel.vue'
import ShortcutKeys from './ShortcutKeys.vue'
import { getShortcutManager } from './shortcutState'
import { buildSettingsShortcutGroups, filterSettingsShortcutGroups, SETTINGS_SHORTCUT_GROUP_LABELS } from './settingsPanelData'
import { useShortcutHelpPanel } from './shortcut-help-panel/useShortcutHelpPanel'

const Button = useUiComponent('Button')
const Input = useUiComponent('Input')
const Badge = useUiComponent('Badge')
const ShadcnSettingsRow = useUiComponent('settingsRow')
const ShadcnSettingsSection = useUiComponent('settingsSection')

const manager = getShortcutManager()
const tick = ref(0)
const searchQuery = ref('')
const remappingId = ref<string | null>(null)
const { exportKeymap, importKeymap, resetDefaults } = useShortcutHelpPanel()

const groups = computed(() => {
  void tick.value
  return buildSettingsShortcutGroups(manager)
})
const filtered = computed(() => filterSettingsShortcutGroups(groups.value, searchQuery.value))
const total = computed(() => groups.value.reduce((n, g) => n + g.items.length, 0))
const conflicts = computed(() => {
  void tick.value
  // 只报真正未决的冲突：同键位但优先级不同 = 设计好的分层（如 3D 预览的 f/r 只在
  // 选中 3D 节点时接管，否则让位给聚焦 / 适应视图），分发器按 order 先到先得。
  return (manager?.getConflicts() ?? []).filter((c) => !c.resolved)
})

function refresh(): void {
  tick.value += 1
}

function openRemap(id: string): void {
  remappingId.value = remappingId.value === id ? null : id
}

function closeRemap(): void {
  remappingId.value = null
  refresh()
}

function doExport(): void {
  exportKeymap()
  refresh()
}

function doImport(): void {
  // 文件选择与 FileReader 都是异步的：等 hook 真正导入完成再刷新列表
  importKeymap(refresh)
}

function doReset(): void {
  resetDefaults()
  refresh()
}

onMounted(refresh)
</script>

<template>
  <div class="settings-shortcuts">
    <div class="settings-shortcuts__toolbar">
      <div class="settings-shortcuts__search">
        <Search aria-hidden="true" />
        <Input
          v-model="searchQuery"
          type="search"
          class="settings-shortcuts__search-input"
          placeholder="搜索命令、键位或 ID…"
          aria-label="搜索快捷键"
        />
      </div>
      <Badge v-if="conflicts.length" variant="destructive" class="settings-shortcuts__conflict">
        <AlertTriangle aria-hidden="true" />
        {{ conflicts.length }} 个冲突
      </Badge>
      <div class="settings-shortcuts__actions">
        <Button variant="outline" type="button" @click="doExport">
          <Download aria-hidden="true" /> 导出
        </Button>
        <Button variant="outline" type="button" @click="doImport">
          <Upload aria-hidden="true" /> 导入
        </Button>
        <Button variant="outline" type="button" @click="doReset">
          <RotateCcw aria-hidden="true" /> 恢复默认
        </Button>
      </div>
    </div>

    <ShadcnSettingsSection v-if="!total" title="快捷键">
      <p class="settings-shortcuts__empty">还没有可配置的快捷键。</p>
    </ShadcnSettingsSection>
    <ShadcnSettingsSection v-else-if="!filtered.length" title="搜索结果">
      <p class="settings-shortcuts__empty">没有匹配的快捷键。</p>
    </ShadcnSettingsSection>

    <ShadcnSettingsSection
      v-for="group in filtered"
      :key="group.group"
      :title="SETTINGS_SHORTCUT_GROUP_LABELS[group.group] || group.group"
      :description="group.items.length + ' 个快捷键'"
    >
      <div
        v-for="item in group.items"
        :key="item.id"
        class="settings-shortcuts__item"
        :class="{ 'is-open': remappingId === item.id }"
      >
        <ShadcnSettingsRow :label="item.command" :description="item.description || undefined">
          <div class="settings-shortcuts__controls">
            <Badge
              v-if="item.systemReserved"
              variant="outline"
              title="系统/浏览器可能优先响应这个键"
            >系统冲突</Badge>
            <ShortcutKeys :keys="item.keys" :id-prefix="'settings-' + item.id" />
            <Button variant="outline" type="button" @click="openRemap(item.id)">
              {{ remappingId === item.id ? '收起' : '重映射' }}
            </Button>
          </div>
        </ShadcnSettingsRow>
        <div v-if="remappingId === item.id" class="settings-shortcuts__remap">
          <RemapPanel
            :item="item"
            @close="closeRemap"
          />
        </div>
      </div>
    </ShadcnSettingsSection>
  </div>
</template>

<style scoped>
.settings-shortcuts {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 4px 0 8px;
}

.settings-shortcuts__toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.settings-shortcuts__search {
  position: relative;
  display: flex;
  flex: 1 1 220px;
  align-items: center;
  min-width: 0;
}

.settings-shortcuts__search svg {
  position: absolute;
  left: calc(var(--plume-size-control-h, 2.25rem) * 0.34);
  z-index: 1;
  width: calc(var(--plume-size-control-font, 0.875rem) * 1.15);
  height: calc(var(--plume-size-control-font, 0.875rem) * 1.15);
  color: var(--ui-ink-mute, #8c95a3);
  pointer-events: none;
}

.settings-shortcuts__search-input {
  width: 100%;
  padding-left: calc(
    var(--plume-size-control-h, 2.25rem) * 0.34 +
    var(--plume-size-control-font, 0.875rem) * 1.15 +
    0.5rem
  );
}

.settings-shortcuts__conflict {
  flex: none;
}

.settings-shortcuts__actions {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 8px;
}

.settings-shortcuts__item {
  min-width: 0;
}

.settings-shortcuts__item + .settings-shortcuts__item {
  border-top: 1px solid var(--ui-line-faint, var(--ui-line-soft, #eef0f4));
}

.settings-shortcuts__item.is-open {
  background: color-mix(in srgb, var(--ui-accent, #0891b2) 5%, transparent);
}

.settings-shortcuts__controls {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}

.settings-shortcuts__remap {
  margin: 0 0 10px;
}

.settings-shortcuts__empty {
  margin: 0;
  padding: 18px 0;
  text-align: center;
  color: var(--ui-ink-mute, #8c95a3);
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 1px);
}

@media (max-width: 560px) {
  .settings-shortcuts__controls {
    justify-content: flex-start;
  }
}
</style>
