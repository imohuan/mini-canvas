<script setup lang="ts">
/**
 * 插件页顶部：左 = 搜索框 + 搜索按钮；右 = 设置（插件源配置）+ 刷新（用户口径 2026-11-24）。
 * 设置展开后是插件源列表：一行一个源（名称 + 地址 + 删除）+ 添加行。
 * 全部安装按钮已删（用户口径：没有意义）。登录不在这里（归 cloud-client）。
 */
import { onMounted, ref, watch } from 'vue'
import { Loader2, RefreshCw, Search, Settings2 } from 'lucide-vue-next'
import { useUiComponent } from '@plume-canvas/canvas-render'
import type { NpmMirrorConfig, PluginManagerService } from '../../../pluginManagerService'

const props = defineProps<{
  s: PluginManagerService['state']
  service: PluginManagerService
  installedCount: number
  npmQuery: string
  npmSearching: boolean
  showLogView: boolean
}>()

const emit = defineEmits<{
  'update:npmQuery': [value: string]
  npmSearch: []
  refresh: []
  'update:showLogView': [value: boolean]
  'mirror-changed': []
}>()

const Button = useUiComponent('Button')
const Input = useUiComponent('Input')

const showSources = ref(false)
// 日志视图打开时收起插件源配置面板（用户口径 2026-11-24：日志页不要混着配置列表）
watch(() => props.showLogView, (v) => {
  if (v) showSources.value = false
})
const newName = ref('')
const newUrl = ref('')

/** 原生 change 事件的 target.value（Input 组件把 @change 透传到原生 input，$event 是 Event 不是字符串） */
function inputEventValue(e: unknown): string {
  const target = (e as { target?: { value?: unknown } } | null)?.target
  if (target && typeof target.value === 'string') return target.value
  return typeof e === 'string' || typeof e === 'number' ? String(e) : ''
}

function addSource(): void {
  if (!newUrl.value.trim()) return
  props.service.addSource(newName.value, newUrl.value)
  newName.value = ''
  newUrl.value = ''
  emit('refresh')
}
function removeSource(id: string): void {
  props.service.removeSource(id)
  emit('refresh')
}
function updateSource(id: string, patch: { name?: string; url?: string }): void {
  props.service.updateSource(id, patch)
  emit('refresh')
}

// ---- NPM 下载镜像：服务端落盘，与插件源列表同款增删改查 + 设为当前 ----
const mirrors = ref<NpmMirrorConfig['mirrors']>([])
const activeMirrorId = ref('')
const envMirrorOverride = ref(false)
const mirrorLoading = ref(false)
const mirrorBusy = ref(false)
const mirrorError = ref('')
/** 失败后拉回服务端值时递增，强制重建输入框（原生 input 的 DOM 值不会因同值 prop 被 Vue 覆盖） */
const mirrorRevision = ref(0)
const newMirrorName = ref('')
const newMirrorUrl = ref('')

function applyMirrors(cfg: NpmMirrorConfig): void {
  mirrors.value = cfg.mirrors
  activeMirrorId.value = cfg.activeId
  envMirrorOverride.value = cfg.envOverride === true
  mirrorError.value = ''
}

async function loadMirrors(): Promise<void> {
  mirrorLoading.value = true
  mirrorError.value = ''
  try {
    applyMirrors(await props.service.listNpmMirrors())
  } catch (err) {
    mirrorError.value = err instanceof Error ? err.message : String(err)
  } finally {
    mirrorLoading.value = false
  }
}

async function runMirrorAction(action: () => Promise<NpmMirrorConfig>, changed = false): Promise<void> {
  if (mirrorBusy.value) return
  mirrorBusy.value = true
  mirrorError.value = ''
  try {
    applyMirrors(await action())
    if (changed) emit('mirror-changed')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // 失败时把输入框拉回服务端当前配置（避免界面留着没保存成功的值）
    try {
      applyMirrors(await props.service.listNpmMirrors())
      mirrorRevision.value++
    } catch { /* 列表都拉不到就只显示错误 */ }
    mirrorError.value = message
  } finally {
    mirrorBusy.value = false
  }
}

function addMirror(): void {
  if (!newMirrorUrl.value.trim()) {
    mirrorError.value = '请填写镜像地址'
    return
  }
  void runMirrorAction(async () => {
    const cfg = await props.service.addNpmMirror(newMirrorName.value, newMirrorUrl.value)
    newMirrorName.value = ''
    newMirrorUrl.value = ''
    return cfg
  })
}
function updateMirror(id: string, patch: { name?: string; url?: string }): void {
  const current = mirrors.value.find((m) => m.id === id)
  if (!current) return
  // 输入框 @change 在失焦时才触发；内容没变就不请求，免得每次点别处都打一次接口
  if (patch.name !== undefined && patch.name.trim() === current.name) return
  if (patch.url !== undefined && patch.url.trim() === current.url) return
  const touchesActive = id === activeMirrorId.value && patch.url !== undefined
  void runMirrorAction(() => props.service.updateNpmMirror(id, patch), touchesActive)
}
function removeMirror(id: string): void {
  const wasActive = id === activeMirrorId.value
  void runMirrorAction(() => props.service.removeNpmMirror(id), wasActive)
}
function selectMirror(id: string): void {
  if (id === activeMirrorId.value) return
  void runMirrorAction(() => props.service.selectNpmMirror(id), true)
}
function resetMirrors(): void {
  void runMirrorAction(() => props.service.resetNpmMirrors(), true)
}

onMounted(() => { void loadMirrors() })
watch(showSources, (v) => {
  if (v) void loadMirrors()
})
</script>

<template>
  <div class="pmp-toolbar">
    <div class="pmp-search">
      <Search :size="14" class="pmp-filter-icon" aria-hidden="true" />
      <Input
        :model-value="npmQuery"
        class="pmp-input pmp-search-input"
        type="text"
        spellcheck="false"
        aria-label="搜索插件：名字、说明或包名"
        placeholder="搜索插件：名字、说明或包名"
        @update:model-value="emit('update:npmQuery', String($event))"
        @keydown.enter.prevent="emit('npmSearch')"
      />
      <Button variant="outline" type="button" :disabled="npmSearching" @click="emit('npmSearch')">
        <Loader2 v-if="npmSearching" class="spin" :size="14" aria-hidden="true" />
        <Search v-else :size="14" aria-hidden="true" />
        搜索
      </Button>
    </div>
    <div class="pmp-toolbar-actions">
      <Button variant="outline" type="button" :aria-pressed="showSources" @click="showSources = !showSources">
        <Settings2 :size="14" aria-hidden="true" />
        设置
      </Button>
      <Button
        variant="outline"
        type="button"
        :aria-pressed="showLogView"
        @click="emit('update:showLogView', !showLogView)"
      >
        日志
      </Button>
      <Button variant="outline" type="button" :disabled="s.loading" @click="emit('refresh')">
        <RefreshCw :size="14" :class="{ spin: s.loading }" aria-hidden="true" />
        刷新
      </Button>
    </div>
  </div>
  <div v-if="showSources && !showLogView" class="pmp-sources">
    <p class="pmp-label">插件源（每个源 = 一个插件清单体系；一级页签对应各源，安装/更新走对应源）</p>
    <div v-for="src in s.sources" :key="src.id" class="pmp-source-row">
      <Input
        :model-value="src.name"
        class="pmp-input pmp-source-name"
        type="text"
        aria-label="插件源名称"
        @change="updateSource(src.id, { name: inputEventValue($event) })"
      />
      <Input
        :model-value="src.url"
        class="pmp-input pmp-source-url"
        type="text"
        spellcheck="false"
        aria-label="插件源地址"
        @change="updateSource(src.id, { url: inputEventValue($event) })"
      />
      <Button variant="outline" type="button" @click="removeSource(src.id)">
        删除
      </Button>
    </div>
    <div class="pmp-source-row">
      <Input v-model="newName" class="pmp-input pmp-source-name" type="text" aria-label="新插件源名称" placeholder="源名称" />
      <Input v-model="newUrl" class="pmp-input pmp-source-url" type="text" spellcheck="false" aria-label="新插件源地址" placeholder="插件清单地址，如 /plugin-catalog.json" />
      <Button variant="outline" type="button" @click="addSource">
        添加源
      </Button>
    </div>

    <div class="pmp-mirrors" data-npm-mirrors>
      <div class="pmp-section-head">
        <p class="pmp-label">NPM 下载镜像（插件搜索、安装、更新都走当前选中的镜像）</p>
        <Button variant="outline" type="button" :disabled="mirrorBusy" @click="resetMirrors">
          恢复默认
        </Button>
      </div>
      <p v-if="envMirrorOverride" class="pmp-mirror-hint">
        服务端已通过环境变量 PLUME_REGISTRY 指定镜像，这里的切换不生效。
      </p>
      <p v-if="mirrorError" class="pmp-mirror-error" role="alert">{{ mirrorError }}</p>
      <div v-if="mirrorLoading && !mirrors.length" class="pmp-mirror-hint">正在加载镜像…</div>
      <div v-for="m in mirrors" :key="m.id + ':' + mirrorRevision" class="pmp-source-row" :data-mirror-id="m.id">
        <Input
          :model-value="m.name"
          class="pmp-input pmp-source-name"
          type="text"
          aria-label="镜像名称"
          :disabled="mirrorBusy"
          @change="updateMirror(m.id, { name: inputEventValue($event) })"
        />
        <Input
          :model-value="m.url"
          class="pmp-input pmp-source-url"
          type="text"
          spellcheck="false"
          aria-label="镜像地址"
          :disabled="mirrorBusy"
          @change="updateMirror(m.id, { url: inputEventValue($event) })"
        />
        <Button
          variant="outline"
          type="button"
          class="pmp-mirror-use"
          :disabled="mirrorBusy || envMirrorOverride || activeMirrorId === m.id"
          :aria-pressed="activeMirrorId === m.id"
          @click="selectMirror(m.id)"
        >
          {{ activeMirrorId === m.id ? '使用中' : '设为当前' }}
        </Button>
        <Button
          variant="outline"
          type="button"
          :disabled="mirrorBusy || mirrors.length <= 1"
          @click="removeMirror(m.id)"
        >
          删除
        </Button>
      </div>
      <div class="pmp-source-row">
        <Input v-model="newMirrorName" class="pmp-input pmp-source-name" type="text" aria-label="新镜像名称" placeholder="镜像名称" />
        <Input v-model="newMirrorUrl" class="pmp-input pmp-source-url" type="text" spellcheck="false" aria-label="新镜像地址" placeholder="镜像地址，如 https://registry.npmmirror.com" />
        <Button variant="outline" type="button" :disabled="mirrorBusy" @click="addMirror">
          添加镜像
        </Button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pmp-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  /* 上/左留出聚焦环绘制空间；下边距收紧（用户口径 2026-11-24） */
  padding: 6px 8px 8px;
  border-bottom: 1px solid var(--ui-line-soft, #eef0f4);
}

.pmp-search {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  max-width: 420px;
  min-width: 260px;
}

.pmp-search-input {
  padding-left: calc(var(--plume-size-control-h, 2.25rem) * 0.95);
}

.pmp-filter-icon {
  position: absolute;
  left: calc(var(--plume-size-control-h, 2.25rem) * 0.34);
  z-index: 1;
  width: calc(var(--plume-size-control-h, 2.25rem) * 0.45);
  height: calc(var(--plume-size-control-h, 2.25rem) * 0.45);
  color: var(--ui-ink-mute, #9ca3af);
  pointer-events: none;
}

.pmp-sources {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pmp-label {
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 2px);
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--ui-ink-mute, #9ca3af);
}

.pmp-input {
  width: 100%;
  font-size: var(--plume-size-control-font, 0.875rem);
}

.pmp-toolbar-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.pmp-count {
  padding-bottom: 7px;
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 2px);
  color: var(--ui-ink-dim, #6b7280);
  white-space: nowrap;
}

.pmp-source-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}

.pmp-source-name { width: 140px; flex: none; }
.pmp-source-url { flex: 1; }

.pmp-mirrors {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--ui-line-soft, #eef0f4);
}

.pmp-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.pmp-mirror-hint {
  margin: 0;
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 2px);
  color: var(--ui-ink-dim, #6b7280);
}

.pmp-mirror-error {
  margin: 0;
  font-size: calc(var(--plume-size-control-font, 0.875rem) - 2px);
  color: var(--ui-danger, #dc2626);
}

.pmp-mirror-use[aria-pressed="true"] {
  border-color: var(--ui-accent, #2563eb);
  color: var(--ui-accent, #2563eb);
}

/* 加载转圈动画（搜索按钮 / 刷新按钮共用；用户实测 2026-11-24：缺 keyframes 转圈不动） */
.spin {
  animation: pmp-spin 0.9s linear infinite;
}

@keyframes pmp-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .spin { animation: none; }
}

@media (max-width: 640px) {
  .pmp-toolbar-actions { width: 100%; }
  .pmp-count { padding-bottom: 0; }
}
</style>
