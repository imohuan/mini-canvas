<script setup lang="ts">
/**
 * 生成默认模型的选择：图片 / 视频 / 音频各记一个默认模型。
 * 完全自动授权时，用它补齐 AI 没给的模型与参数。
 *
 * 形态（用户口径 2026-12-10）：**不自己造面板**。
 * - 整个面板就是模型选择组件（ChoicePicker），默认分栏；
 * - 选中模型后由调用方弹出参数对话框（`pick` 带出类型与动作 id）；
 * - 只管图片 / 视频 / 音频 —— 文本用的就是当前会话模型，没有可预设的东西。
 *
 * 外观一律交给组件库与主题变量，不再自绘颜色。
 *
 * 为什么只 emit、不自己保存：参数对话框必须渲染在下拉菜单**外面**
 * （菜单一关整棵子树就被卸载），所以「改参数 + 保存」属于对话框那一层。
 */
import { computed, onMounted, ref } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import {
  actionsForKind,
  choiceItemsFromActions,
  loadGenerationActions,
  type GenerationActionView,
} from '../../model/generationActions.js'
import ChoicePicker from './ChoicePicker.vue'
import type { GenerationKind } from '../../model/generationDefaults.js'

const Tabs = useUiComponent('Tabs')
const TabsList = useUiComponent('TabsList')
const TabsTrigger = useUiComponent('TabsTrigger')

const props = defineProps<{
  /** 各类型当前默认模型 id（来自已保存的默认参数；保存后由调用方回传） */
  currentByKind: Partial<Record<GenerationKind, string>>
}>()
const emit = defineEmits<{ pick: [kind: GenerationKind, actionId: string] }>()

const actions = ref<GenerationActionView[]>([])
const activeKind = ref<GenerationKind>('image')
/** 模型下拉的视图：默认分栏（用户口径） */
const pickerView = ref<'card' | 'split'>('split')

/**
 * 只留三类（用户口径 2026-12-10）：文本用的就是当前会话模型，
 * 给它设「默认生成模型」是多此一举。
 */
const KINDS: Array<{ key: GenerationKind; label: string }> = [
  { key: 'image', label: '图片' },
  { key: 'video', label: '视频' },
  { key: 'audio', label: '音频' },
]

/** 当前类型能选的模型：类型切换决定这份列表，列表不再重复列全部类型 */
const choices = computed(() => actionsForKind(actions.value, activeKind.value))
const choiceItems = computed(() => choiceItemsFromActions(choices.value))
const currentId = computed(() => props.currentByKind[activeKind.value] ?? '')
const activeKindLabel = computed(() => KINDS.find((kind) => kind.key === activeKind.value)?.label ?? '')

function pickKind(kind: GenerationKind): void {
  activeKind.value = kind
}

onMounted(async () => {
  actions.value = await loadGenerationActions()
})
</script>

<template>
  <!--
    整个面板就是模型选择器本身（用户口径 2026-12-10）。

    类型页签放在**面板头部右上角**（原来「卡片 / 分栏」那一格）：
    给了 head 插槽后 ChoicePicker 就不画视图切换，视图固定分栏。
  -->
  <div class="ac-defaults">
    <ChoicePicker
      :items="choiceItems"
      :current-id="currentId"
      :view="pickerView"
      :title="'选择' + activeKindLabel + '默认模型'"
      placeholder="搜索模型…"
      rail-label="平台"
      group-by="platform"
      :empty-text="'还没有可用的' + activeKindLabel + '模型'"
      @pick="(item) => emit('pick', activeKind, item.id)"
    >
      <template #head>
        <Tabs :model-value="activeKind" @update:model-value="(v: unknown) => pickKind(v as GenerationKind)">
          <TabsList class="ac-defaults-kinds" aria-label="生成类型">
            <TabsTrigger v-for="kind in KINDS" :key="kind.key" :value="kind.key">
              {{ kind.label }}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </template>
    </ChoicePicker>
  </div>
</template>

<style scoped>
/*
 * 只留布局：外观（颜色 / 圆角 / 字号 / 描边）一律交给组件库与主题变量。
 * 用户口径 2026-12-10：以前这里自绘了一整套颜色，和主题完全不匹配。
 */
.ac-defaults { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
/* 类型页签：占头部右上角那一格，不要撑满（撑满会把标题挤掉） */
.ac-defaults-kinds { width: auto; }
</style>
