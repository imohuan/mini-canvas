<script setup lang="ts">
/**
 * ToolParamGroup 的参数面板本体。
 *
 * 单独拆出来是为了同一份 UI 能出现在两个位置：
 * - 底栏：ToolParamGroup 自带的 Popover 里；
 * - A2UI iframe：宿主在主页面按 iframe 按钮位置弹出。
 */
import type { ToolParamDef } from '@plume-canvas/kernel'
import { ScrollArea, usePopupGroup } from '@plume-canvas/ui-kit'
import ToolParamField from './ToolParamField.vue'
import ToolParamHint from './ToolParamHint.vue'
import { drawsOwnTitle } from './paramKind'

usePopupGroup()

const props = withDefaults(
  defineProps<{
    params?: ToolParamDef[]
    values?: Record<string, unknown>
    disabled?: boolean
    idPrefix?: string
  }>(),
  { params: () => [], values: () => ({}), disabled: false, idPrefix: 'tpg' },
)

const emit = defineEmits<{
  change: [key: string, value: string | number | boolean | string[]]
}>()

const isPreset = (p: ToolParamDef): boolean => drawsOwnTitle(p)
</script>

<template>
  <div class="tpg-panel tpg-menu-body">
    <ScrollArea type="always" class="tpg-scroll">
      <div class="tpg-menu tpg-menu--blocks">
        <div v-for="p in props.params" :key="p.key" class="tpg-block">
          <div v-if="!isPreset(p)" class="tpg-head">
            <h4 class="tpg-title">{{ p.label || p.key }}</h4>
            <ToolParamHint :text="p.description" />
          </div>
          <ToolParamField
            :param="p"
            :model-value="(props.values?.[p.key] as string | number | boolean | string[]) ?? ''"
            :disabled="props.disabled"
            :id-prefix="props.idPrefix + '-b'"
            hide-hint
            @update:model-value="(v: string | number | boolean | string[]) => emit('change', p.key, v)"
          />
        </div>
        <div v-if="props.params.length === 0" class="tpg-empty">该动作没有额外参数</div>
      </div>
    </ScrollArea>
  </div>
</template>

<style>
.tpg-panel {
  --tpg-max-height: min(420px, 60vh);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.tpg-scroll {
  flex: 1 1 auto;
  min-height: 0;
}
.tpg-scroll [data-slot='scroll-area-viewport'] {
  max-height: calc(var(--tpg-max-height) - 32px);
}
.tpg-scroll .tpg-menu {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  padding-left: 4px;
  padding-right: 12px;
  padding-bottom: 4px;
}
.tpg-menu-body {
  --ps-accent: var(--ui-primary-bg, #1f2937);
  --ps-accent-hover: var(--ui-primary-bg-hover, #111827);
}
.tpg-menu {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 260px;
  min-height: 0;
}
.tpg-menu--blocks {
  gap: 12px;
  min-width: 0;
}
.tpg-menu--blocks .tpg-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.tpg-menu--blocks .tpg-block + .tpg-block {
  padding-top: 12px;
  border-top: 1px solid var(--ui-line, #e2e5ea);
}
.tpg-menu--blocks .tpg-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tpg-menu--blocks .tpg-title {
  margin: 0;
  height: 20px;
  display: flex;
  align-items: center;
  color: var(--ui-ink, #18202b);
  font-size: 12px;
  font-weight: 700;
  line-height: 20px;
}
.tpg-menu .tpg-empty {
  padding: 6px 4px;
  color: var(--ui-ink-mute, #8c95a3);
  font-size: 12px;
}
</style>
