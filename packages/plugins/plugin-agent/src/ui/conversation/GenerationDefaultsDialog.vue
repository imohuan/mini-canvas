<script setup lang="ts">
/**
 * 生成默认参数的对话框：选完模型后弹出，在里面改这个模型的默认参数并保存。
 *
 * 为什么单独一件、且必须放在下拉菜单外面（用户口径 2026-12-10）：
 * - 模型下拉关掉时，菜单里的整棵子树会被卸载 —— 对话框放在里面会跟着一起消失；
 * - 参数可视化是「选中之后」的事，单独一个对话框才看得清，也不挤占下拉本身。
 *
 * 外观一律交给组件库（Dialog / Button）与主题变量，不自绘颜色。
 */
import { computed, ref, watch } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import { Save } from 'lucide-vue-next'
import { useAgent } from '../../plugin/useAgent.js'
import {
  defaultValuesOfAction,
  type GenerationActionView,
} from '../../model/generationActions.js'
import { actionToFields } from '../../model/approvalUi.js'
import type { GenerationDefaults, GenerationKind } from '../../model/generationDefaults.js'

const props = defineProps<{
  open: boolean
  kind: GenerationKind
  /** 选中的动作（null = 没有选中任何模型） */
  action: GenerationActionView | undefined
  /** 已保存的默认参数（保存成功后由调用方更新） */
  defaults: GenerationDefaults
}>()
const emit = defineEmits<{
  'update:open': [value: boolean]
  /** 保存成功：把新默认参数交回调用方（选中态跟着落库结果走） */
  saved: [defaults: GenerationDefaults]
}>()

const Button = useUiComponent('Button')
const Dialog = useUiComponent('Dialog')
const DialogContent = useUiComponent('DialogContent')
const DialogHeader = useUiComponent('DialogHeader')
const DialogTitle = useUiComponent('DialogTitle')
const DialogDescription = useUiComponent('DialogDescription')
const DialogFooter = useUiComponent('DialogFooter')
/*
 * 参数区用**面板本体**而不是 `toolParamGroup`：
 * 后者在「只有一个普通下拉参数」时会走 resolveInlineSoleSelect 直接铺一个裸下拉，
 * 标题和说明都被吞掉 —— 用户看到的就是「标题、描述什么都没有，就一个下拉框」。
 */
const ToolParamPanel = useUiComponent('toolParamGroupPanel')

const agent = useAgent()
const values = ref<Record<string, unknown>>({})
const busy = ref(false)
const saved = ref(false)

const KIND_LABELS: Record<GenerationKind, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  text: '文本',
}
const kindLabel = computed(() => KIND_LABELS[props.kind] ?? '')
const fields = computed(() => (props.action ? actionToFields(props.action) : []))

/** 打开 / 换模型时重置：模型自带默认铺底，已保存的值覆盖在上面 */
function resetValues(): void {
  const action = props.action
  values.value = {
    ...(action ? defaultValuesOfAction(action) : {}),
    ...(props.defaults.byType[props.kind]?.values ?? {}),
  }
  saved.value = false
}

watch(
  () => [props.open, props.action?.id, props.kind] as const,
  ([open]) => {
    if (open) resetValues()
  },
  { immediate: true },
)

function onFieldChange(key: string, value: string | number | boolean): void {
  values.value = { ...values.value, [key]: value }
  saved.value = false
}

async function save(): Promise<void> {
  const action = props.action
  if (!action) return
  busy.value = true
  try {
    const next: GenerationDefaults = {
      ...props.defaults,
      byType: {
        ...props.defaults.byType,
        [props.kind]: { actionId: action.id, values: { ...values.value } },
      },
    }
    await agent.saveGenerationDefaults(next)
    saved.value = true
    emit('saved', next)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="(v: boolean) => emit('update:open', v)">
    <!--
      关掉组件库自带的右上角 X（show-close-button）：
      它是绝对定位在右上角的，会压住标题和描述文字（实测截图）。
      底栏已有「关闭」按钮，退出入口够了。
    -->
    <DialogContent class="ac-defaults-dialog" :show-close-button="false">
      <!--
        内边距自己给：ui-kit 统一把 dialog-content 的外层 padding / gap 清成 0
        （host.css 里的 !important），约定由内容层留白。直接写在 DialogContent 上没用。
      -->
      <div class="ac-defaults-body">
        <DialogHeader>
          <DialogTitle>{{ action?.title || kindLabel + '默认模型' }}</DialogTitle>
          <DialogDescription v-if="action?.description" class="ac-defaults-desc">
            {{ action.description }}
          </DialogDescription>
        </DialogHeader>

        <ToolParamPanel
          v-if="fields.length"
          :params="fields as never"
          :values="values"
          :id-prefix="'generation-default-' + kind"
          @change="onFieldChange"
        />
        <p v-else class="ac-defaults-empty">这个模型没有额外参数。</p>

        <DialogFooter class="ac-defaults-foot">
          <span v-if="saved" class="ac-defaults-saved" role="status">已保存</span>
          <Button variant="outline" type="button" size="sm" @click="emit('update:open', false)">关闭</Button>
          <Button type="button" size="sm" :disabled="busy || !action" @click="save">
            <Save aria-hidden="true" /> 保存默认参数
          </Button>
        </DialogFooter>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
/*
 * 只留布局：外观（颜色 / 圆角 / 字号 / 描边）一律交给组件库与主题变量。
 * 用户口径 2026-12-10：以前这套颜色是我自绘的，和主题不匹配。
 */
.ac-defaults-dialog {
  width: min(560px, calc(100vw - 32px));
  max-height: min(640px, calc(100dvh - 64px));
  overflow: auto;
}
/* 内容层自己留白（ui-kit 把 dialog-content 的 padding / gap 清成 0） */
.ac-defaults-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
}
.ac-defaults-desc {
  /* 描述可以折行；不设 nowrap，长句才不会被裁掉 */
  white-space: normal;
  word-break: break-word;
  min-width: 0;
}
.ac-defaults-empty { margin: 0; font-size: 12px; color: var(--ui-ink-dim, #919191); }
.ac-defaults-saved { margin-right: auto; font-size: 12px; color: var(--ui-accent, #8ab4f8); }
.ac-defaults-foot { align-items: center; }
</style>
