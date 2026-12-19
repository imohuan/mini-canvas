<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ToolParamDef } from '@plume-canvas/kernel'
import { useUiComponent } from '@plume-canvas/canvas-render'
import type { AiActionConfig } from '../aiActions'
import type { ModelIcon } from './modelIcons'
import { ICON_AI_MORE, ICON_AT } from './icons'
import HtmlPanelFrame from './HtmlPanelFrame.vue'
import { paramSummary as summaryOf } from './paramSummary'
import { approxCostText, isSendBlocked } from './sendButtonState'

const props = defineProps<{
  id: string
  currentId: string
  currentActionLabel: string
  /** 当前动作的 provider 来源（如「火山引擎 · 音频生成 · 随包自带」） */
  currentActionSource?: string
  running: boolean
  paramDefs: ToolParamDef[]
  values: Record<string, unknown>
  aiButtons: Array<AiActionConfig & { icon: string }>
  aiRunningId: string | null
  /**
   * 这次点的是哪颗按钮（**只用于转圈**；「有没有在跑」读 aiRunningId —— 后台在跑时
   * 底栏可能已经被卸载又重挂，本地记不住是谁点下的，所以分开放）。
   */
  aiActiveId: string | null
  /** 仅用于无障碍播报（失败原因的可见提示走全局 notify，用户 2026-11-20） */
  aiError: string
  showEditor: boolean
  charCount: number
  charLimit: number
  invalidHint: string
  /** 当前模型不收已连素材时的说明（用户 2026-12-03）；空串 = 没问题 */
  unsupportedHint?: string
  /**
   * 真正会挡住发送的那句话（只有 error 级：引用失效 / 模型不收）。
   *
   * 和上面的 unsupportedHint 分开：后者是「全部提醒」，也包含数量超了这种只提示的
   * warn。按钮变红必须只看这一条，否则超一张图就整颗按钮发不出去（2026-12-03 审查）。
   */
  blockingHint?: string
  canRun: boolean
  submitted: boolean
  currentActionTitle: string
  iconWarn: string
  iconSend: string
  actionOptions: Array<{ value: string; label: string; model: ModelIcon; source?: string }>
  /** 参数区交给 provider 的 HTML 面板时，不再画默认的参数摘要按钮 */
  hideParams?: boolean
  /** provider 自带的 HTML 参数面板（有输入框时放进「参数」下拉里） */
  panelHtml?: string
  /** 传给 HTML 面板的主题色 */
  panelTheme?: Record<string, string>
  /** 当前动作的模型图标（触发器左侧），没有动作时为 null */
  currentModelIcon: ModelIcon | null
  /** 是否用 Agent 的模型选择器代替动作下拉（文本节点） */
  hasModelPicker?: boolean
  /**
   * provider 算出来的参数标题（用户 2026-11-17）。
   *
   * 给了就用它，没给就用现有摘要 —— 这样老 provider 的表现一点不变，
   * 新 provider 可以把「当前这一档花多少积分」写进下拉标题。
   */
  paramLabel?: string
  /**
   * 发送按钮上的文字（用户 2026-11-17）。
   *
   * 典型值是「0.65积分」。空串 = 只画图标（与从前一致）。
   */
  sendLabel?: string
  /**
   * 最多直接显示几个 AI 按钮，其余收进「更多」下拉（用户 2026-11-18）。
   *
   * 来自配置「布局/控制栏 · 底栏 AI 按钮显示个数」，默认 2。
   */
  aiVisibleCount?: number
}>()

const emit = defineEmits<{
  actionPicked: [value: string | number]
  fieldChange: [key: string, value: string | number | boolean]
  aiClick: [action: AiActionConfig]
  /** 最左侧「@」按钮：在光标处插入一个 @（会直接打开编辑器的 @ 下拉） */
  insertAt: []
  run: []
  /** HTML 参数面板里改了参数（可能一次多个） */
  panelValues: [values: Record<string, unknown>]
  /** HTML 参数面板要提示一句 */
  panelNotify: [payload: { level: 'info' | 'success' | 'error'; message: string }]
}>()

/**
 * 参数摘要：只显示**改过默认值**的那些（用户 2026-11-16：没必要显示每一个选项的值）。
 *
 * 全部用默认值时显示「参数 5」而不是「MP3 · 24 kHz · 0 · 0 · 0」——
 * 后者会把左边的模型名挤成省略号，也读不出哪个是重点。
 */
const paramSummary = computed(() =>
  summaryOf({ fields: props.paramDefs, values: props.values ?? {}, placeholder: '参数' }),
)
/**
 * 参数下拉上真正显示的标题。
 *
 * provider 用 selectLabel 算出了文案（例如带花费）就优先用它；
 * 否则仍然是现有摘要 —— 默认表现不变（用户 2026-11-17）。
 */
const paramTitle = computed(() => {
  const custom = (props.paramLabel ?? '').trim()
  return custom !== '' ? custom : paramSummary.value
})
/** 参数触发器上显示的文字（宽度预算与 paramTitle 用同一份，避免两处不一致） */
const paramTriggerText = paramTitle

/**
 * 发送按钮里的文字（用户 2026-11-17）。
 *
 * 去掉首尾空白；全空的就是「只画图标」，按钮尺寸与从前一致。
 */
const sendText = computed(() => (props.sendLabel ?? '').trim())

/**
 * 按钮上显示的花费。
 *
 * 一律加「约」（用户 2026-12-03）：这是按定价表估出来的，实际由平台结算。
 * 不写成确定金额，避免用户以为我们承诺了准确的价钱。
 */
const sendCostText = computed(() => {
  const raw = sendText.value
  if (!raw) return ''
  return approxCostText(raw)
})

/**
 * 这条动作现在能不能发（用户 2026-12-03）。
 *
 * 不能发的原因有两类：引用失效（invalidHint），或模型不吃已连的素材（blockingHint）。
 * 注意这里只认 error 级的 blockingHint；unsupportedHint 里还有「数量超了」这种只提醒的情况。
 * 两种都要让按钮本身变成警告态，而不只是禁用一个灰按钮 —— 灰色只说「不行」，
 * 说不出「为什么不行」，用户会以为是自己没填提示词。
 */
const blocked = computed(() => isSendBlocked({ invalidHint: props.invalidHint, blockingHint: props.blockingHint }))

/**
 * 发送按钮的悬停提示（用户 2026-11-18）：说明这次点下去会做什么。
 *
 * 说明放气泡里、花费留在按钮文字上 —— 按钮宽度只跟钱数有关，不会再被一句话撑长。
 */
const sendTip = computed(() => {
  const title = (props.currentActionTitle ?? '').trim()
  if (props.submitted) return '已提交，等结果'
  /* 先把「为什么不能发」说清楚，再谈价格（用户 2026-12-03） */
  if (props.invalidHint) return props.invalidHint
  if (props.blockingHint) return props.blockingHint
  if (props.unsupportedHint) return props.unsupportedHint
  if (!props.canRun) return title || '当前还不能发送'
  /*
   * 价格一律写成「约」，不报精确数（用户 2026-12-03）。
   * 预估价是按定价表算的，实际扣费由平台结算，可能有一点出入；
   * 写成确定金额会让人以为承诺了这个价。
   */
  const cost = sendCostText.value
  if (title && cost) return title + ' · ' + cost
  return title || (cost ? '生成 · ' + cost : '生成')
})

/**
 * AI 按钮的「直接显示 / 折叠」切分（用户 2026-11-18）。
 *
 * 用户口径：「如果超过 2 个 ai 底栏按钮你就直接折叠，固定显示多少个可以在配置里调」。
 * 所以这里不按剩余空间算，只按配置个数切 —— 布局因此稳定，不会随窗口宽度抖动。
 */
const aiSplit = computed(() => {
  const all = props.aiButtons ?? []
  const limit = Math.max(0, Math.floor(props.aiVisibleCount ?? 2))
  return { visible: all.slice(0, limit), overflow: all.slice(limit) }
})
/**
 * 面板内容的自然高度（由 iframe 报上来）。
 * 用来给外层 ScrollArea 一个确定高度：短内容刚好贴住，长内容封顶后滚动。
 */
const panelHeight = ref(240)
/** 参数下拉的开关状态：受控之后箭头能跟着转，点空白 / Esc 由组件库关掉 */
const paramOpen = ref(false)

/**
 * 参数面板里的「二次点击」不该关面板（用户 2026-11-18 报的 BUG）。
 *
 * 场景：面板里再开一个下拉（分辨率 / 质量…），点它的触发器想收起那一项时，
 * 外层 Popover 把这次点击判成「点了面板外面」，于是整个参数面板一起消失 ——
 * 表现就是「同一个下拉的 trigger 点第二次，整个菜单没了」。
 *
 * 判据：点击目标还在面板里（或它弹出的浮层里）就放行，不关外层。
 * 浮层是 portal 出去的，不在面板 DOM 树内，所以同时检查 data-slot 里带 popover /
 * dropdown / select 内容的节点 —— 它们都带 [data-dismissable-layer] 或 role=listbox。
 */
function isInsideParamPanel(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.closest('.nb-param-pop')) return true
  // portal 出来的二级浮层：只要这次点击落在任何浮层内容里，就不算"点了外面"
  return Boolean(
    target.closest(
      '[data-slot="popover-content"], [data-slot="dropdown-menu-content"], [data-slot="select-content"], [role="listbox"], [role="menu"]',
    ),
  )
}

function onParamInteractOutside(e: Event): void {
  if (isInsideParamPanel(e.target)) e.preventDefault()
}

function onParamPointerDownOutside(e: Event): void {
  if (isInsideParamPanel(e.target)) e.preventDefault()
}

/**
 * 焦点跑到面板里（用户 2026-11-18「点第二个下拉就整个面板消失」）。
 *
 * 面板正文在 iframe 里，点里面的二级下拉时焦点会落到 iframe 上。
 * Reka 把「点外面」「焦点跑到外面」分成两个事件，只拦指针那一支挡不住这个。
 */
function onParamFocusOutside(e: Event): void {
  if (isInsideParamPanel(e.target)) e.preventDefault()
}

const ToolParamGroup = useUiComponent('toolParamGroup')
const Button = useUiComponent('Button')
const Popover = useUiComponent('Popover')
const PopoverTrigger = useUiComponent('PopoverTrigger')
const PopoverContent = useUiComponent('PopoverContent')
const ScrollArea = useUiComponent('ScrollArea')
/**
 * 模型下拉改用 DropdownMenu（用户 2026-11-06 指定）。
 *
 * 为什么不再用 Select：底栏浮在画布上，为了「点画布不被遮住」关掉了 body-lock 与
 * outside-pointer-events；而 reka 的 Select 在触发器上再点一下不会切回关闭，
 * 点空白也不走它自己的 outside 关闭链 —— 用户实测「展开后点 trigger 收不回去、
 * 点空白也不消失」。DropdownMenu 的触发器点击本身就是「开/关切换」，点外关闭也是
 * 菜单自己的标准行为，正是这里需要的交互。
 */
const DropdownMenu = useUiComponent('DropdownMenu')
const DropdownMenuTrigger = useUiComponent('DropdownMenuTrigger')
const DropdownMenuContent = useUiComponent('DropdownMenuContent')
const DropdownMenuItem = useUiComponent('DropdownMenuItem')
const Tooltip = useUiComponent('Tooltip')
const TooltipContent = useUiComponent('TooltipContent')
const TooltipProvider = useUiComponent('TooltipProvider')
const TooltipTrigger = useUiComponent('TooltipTrigger')
const DropdownMenuLabel = useUiComponent('DropdownMenuLabel')

/** 当前模型名（触发器文字；没选到动作时给一句提示） */
const triggerLabel = computed(() => props.currentActionLabel || '选择模型')

function pickAction(value: string): void {
  if (value === props.currentId) return
  emit('actionPicked', value)
}
</script>

<template>
  <div class="nb-bottom">
    <!--
      最左侧的 @ 按钮（用户 2026-11-06 图 2）。
      只做一件事：往输入框光标处塞一个 @ 字符，@ 菜单由编辑器自己弹出。
    -->
    <TooltipProvider :delay-duration="220">
      <Tooltip>
        <TooltipTrigger as-child>
          <Button variant="ghost" size="icon-xs"
            class="nb-icon-btn nb-at-btn"
            type="button"
            data-testid="bar-insert-at"
            aria-label="插入 @ 引用素材"
            :disabled="!showEditor"
            @click.stop="emit('insertAt')"
          >
            <span aria-hidden="true" v-html="ICON_AT" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" :arrow="true">插入 @ 引用素材</TooltipContent>
      </Tooltip>
    </TooltipProvider>
      <div class="nb-selects">
      <div class="nb-field nb-field--action">
        <!-- 文本节点：模型来自 Agent 配置（用户 2026-11-07）；面板主体复用 Agent 的 ModelPicker -->
        <slot name="model-picker" />
        <!--
          模型下拉 = DropdownMenu（用户 2026-11-06 指定）：
          触发器点击即开/关切换，点画布空白由菜单自己的 outside 关闭处理。
        -->
        <DropdownMenu v-if="!hasModelPicker">
                <DropdownMenuTrigger as-child>
            <Button variant="ghost" size="sm"
              :id="'nb-action-' + id"
              class="nb-action-select nb-model-trigger"
              type="button"
              :disabled="running"
              aria-label="选择动作 / 模型"
              :title="currentActionSource ? triggerLabel + ' · ' + currentActionSource : triggerLabel"
            >
              <span v-if="currentModelIcon" class="nb-model-badge" :data-tone="currentModelIcon.tone"
                aria-hidden="true" v-html="currentModelIcon.svg" />
              <span class="nb-model-trigger-label">{{ triggerLabel }}</span>
              <svg class="nb-model-trigger-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </Button>
                </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="bottom" class="nb-action-menu nb-model-menu">
            <DropdownMenuItem
              v-for="o in actionOptions"
              :key="o.value"
              class="nb-model-item"
              :data-state="o.value === currentId ? 'checked' : undefined"
              @select="pickAction(String(o.value))"
            >
              <span class="nb-model-badge" :data-tone="o.model.tone" aria-hidden="true" v-html="o.model.svg" />
              <span class="nb-model-item-text">
                <span class="nb-model-item-label">{{ o.label }}</span>
                <span v-if="o.source" class="nb-model-item-source">{{ o.source }}</span>
              </span>
              <svg v-if="o.value === currentId" class="nb-model-item-check" viewBox="0 0 24 24" fill="none"
                stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m5 12 4 4L19 6" />
              </svg>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <span class="nb-divider" aria-hidden="true" />
      <!-- provider 自带 HTML 面板：作为「参数」下拉的内容（用户口径：面板属于下拉菜单，不该压在输入框上方） -->
      <div v-if="panelHtml" class="nb-field nb-field--params">
        <Popover v-model:open="paramOpen">
                <PopoverTrigger as-child>
            <button
              type="button"
              class="nb-param-trigger"
              :aria-expanded="paramOpen"
              :disabled="running"
              :aria-label="paramTitle || '参数'"
              aria-haspopup="dialog">
              <span class="nb-param-glyph" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
                  stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="12" rx="2" /></svg>
              </span>
              <span class="nb-param-text">{{ paramTitle || '参数' }}</span>
              <svg class="nb-param-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
                </PopoverTrigger>
          <PopoverContent
            align="end"
            :side-offset="4"
            :collision-padding="12"
            class="nb-param-pop"
            :style="{ '--nb-panel-h': panelHeight + 'px' }"
            @pointer-down-outside="onParamPointerDownOutside"
            @interact-outside="onParamInteractOutside"
            @focus-outside="onParamFocusOutside"
          >
            <!--
              滚动交给 shadcn 的 ScrollArea（用户口径 2026-11-07）：
              iframe 本身不限高，把内容的真实高度报上来；超过 popover 高度时由这里滚。
              不这样做的后果：iframe 里长出一个原生滚动条，和外层两套滚动打架，
              观感就是截图里那条灰长条 + 面板被截断。
              另外：
              type="always"：滚动条常驻。
              面板内容是 iframe，高度是量完之后才写进去的；Reka 默认 `auto` 在挂载那一刻
              量不到溢出，就永远不渲染 ScrollBar（用户 2026-11-07：只剩一条原生滚动条）。
              常驻之后滚动条由组件库画，原生那条已经由组件库的样式藏掉。
            -->
            <ScrollArea type="always" class="nb-param-scroll">
              <HtmlPanelFrame
                :html="panelHtml"
                :values="values"
                :params="paramDefs"
                :action-id="currentId"
                :model="currentActionLabel"
                :disabled="running"
                :theme="panelTheme"
                @height="(h: number) => (panelHeight = h)"
                @set-values="(v: Record<string, unknown>) => emit('panelValues', v)"
                @run="emit('run')"
                @notify="(p: { level: 'info' | 'success' | 'error'; message: string }) => emit('panelNotify', p)"
              />
            </ScrollArea>
          </PopoverContent>
        </Popover>
      </div>
      <div v-else-if="paramDefs.length > 0 && !hideParams" class="nb-field nb-field--params">
        <ToolParamGroup
          :params="paramDefs"
          :values="values"
          :disabled="running"
          :id-prefix="'nb-group-' + id"
          :title="props.paramLabel ?? ''"
          @change="(key: string, v: string | number | boolean) => emit('fieldChange', key, v)"
        />
      </div>
      <!-- 参数区之后的扩展位（预设提示词等按钮挂这里，见 BottomBarPresets） -->
      <slot name="presets" />
    </div>
    <div class="nb-actions">
      <!--
        AI 按钮的说明走 shadcn Tooltip（用户 2026-11-18）。

        以前挂的是浏览器原生 title：延迟半秒、样式跟系统走，和界面不搭。
        这里每个按钮包一层 TooltipProvider，气泡在上方（底栏贴屏幕下缘）。
        触发器仍是按钮本身（TooltipTrigger as-child），不额外套包裹层 ——
        这样它和这些按钮上的点击 / 焦点行为都不会打架。
      -->
      <TooltipProvider
        v-for="ai in aiSplit.visible"
        :key="ai.id"
        :delay-duration="220"
      >
        <Tooltip>
          <TooltipTrigger as-child>
            <Button variant="ghost" size="icon-sm"
              class="nb-icon-btn"
              :class="{ 'is-running': aiActiveId === ai.id }"
              type="button"
              :disabled="!showEditor || aiRunningId !== null"
              :aria-label="ai.name"
              @click.stop="emit('aiClick', ai)"
            >
              <span v-if="aiActiveId === ai.id" class="nb-ai-spinner" aria-hidden="true" />
              <span v-else aria-hidden="true" v-html="ai.icon" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" :arrow="true" class="nb-tip">
            <span class="nb-tip-title">{{ ai.name }}</span>
            <span v-if="ai.description" class="nb-tip-desc">{{ ai.description }}</span>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <!--
        AI 按钮超过配置个数时收进「更多」（用户 2026-11-18）。
        按钮本身仍是同一个 .nb-icon-btn，视觉与其它 AI 按钮一致。
      -->
      <DropdownMenu v-if="aiSplit.overflow.length > 0">
              <DropdownMenuTrigger as-child>
                <Button variant="ghost" size="icon-sm"
                  class="nb-icon-btn nb-ai-more"
                  type="button"
                  data-testid="bar-ai-more"
                  :disabled="aiRunningId !== null"
                  :aria-label="'更多 AI 功能（' + aiSplit.overflow.length + '）'"
                  aria-haspopup="menu"
                >
                  <span aria-hidden="true" v-html="ICON_AI_MORE" />
                </Button>
              </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" class="nb-action-menu nb-ai-more-menu">
          <!--
            菜单标题（用户 2026-11-18）：以前展开是一列光秃秃的图标，看不出这组是干什么的。
          -->
          <DropdownMenuLabel class="nb-ai-more-title">AI 工具</DropdownMenuLabel>
          <!--
            菜单项的说明改走 Tooltip（用户 2026-11-18）。

            以前把描述直接排进菜单行：名字被挤成「阿…」、描述也被截成「sda fsad fasd阿…」，
            两样都读不全。现在行里只留图标 + 名字，描述在悬停时出气泡。

            disable-hoverable-content：鼠标移到气泡上时不再把它当成"离开了菜单项"，
            菜单不会因此闪一下；Tooltip 的触发器是行内的名字块，不是菜单项本身，
            所以点选行为完全不受影响。
          -->
          <TooltipProvider :delay-duration="260" disable-hoverable-content>
            <DropdownMenuItem
              v-for="ai in aiSplit.overflow"
              :key="ai.id"
              class="nb-model-item"
              :disabled="!showEditor || aiRunningId !== null"
              @select="emit('aiClick', ai)"
            >
              <Tooltip>
                <TooltipTrigger as-child>
                  <span class="nb-ai-more-item">
                    <span class="nb-model-badge" aria-hidden="true" v-html="ai.icon" />
                    <span class="nb-model-item-label">{{ ai.name }}</span>
                  </span>
                </TooltipTrigger>
                <TooltipContent v-if="ai.description" side="right" :arrow="true" class="nb-tip">
                  <span class="nb-tip-desc">{{ ai.description }}</span>
                </TooltipContent>
              </Tooltip>
            </DropdownMenuItem>
          </TooltipProvider>
        </DropdownMenuContent>
      </DropdownMenu>
      <!-- 失败原因只给读屏播报（视觉提示走全局 notify，用户 2026-11-20）；不占行内宽度 -->
      <span v-if="aiError" class="sr-only" role="alert">{{ aiError }}</span>
      <!-- 字数统计也不再挂原生 title（用户 2026-11-18） -->
      <TooltipProvider :delay-duration="220">
        <Tooltip>
          <TooltipTrigger as-child>
            <span class="nb-count" tabindex="0">{{ charCount }}/{{ charLimit }}</span>
          </TooltipTrigger>
          <TooltipContent side="top" :arrow="true">最多 {{ charLimit }} 字</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <TooltipProvider :delay-duration="220">
        <Tooltip>
          <TooltipTrigger as-child>
            <!--
              不能发送时**不真禁用**（用户 2026-12-03）：
              禁用按钮不触发 hover，用户就看不到「为什么不能发」，
              恰恰在最需要解释的时候把解释藏起来了。所以只标 aria-disabled。
            -->
            <Button variant="ghost" size="icon-sm"
              class="nb-run"
              :class="{
                'is-running': running,
                'has-text': sendCostText !== '',
                /* 不能发送时整颗按钮变警告态：与连线、卡片同一个红色（用户 2026-12-03） */
                'is-blocked': blocked,
              }"
              type="button"
              :disabled="running || submitted"
              :aria-disabled="!canRun || submitted"
              :aria-label="sendCostText ? (currentActionTitle || '执行') + ' · ' + sendCostText : (currentActionTitle || '执行')"
              @click.stop="emit('run')"
            >
              <span v-if="running" class="nb-spinner" aria-hidden="true" />
              <span
                v-else
                class="nb-send-icon"
                aria-hidden="true"
                v-html="blocked ? iconWarn : iconSend"
              />
              <!--
                发送按钮里的文字（用户 2026-11-17）：provider 算出的花费，例如「0.65积分」。
                没有就不画，保持原按钮宽度 —— 老 provider 完全不受影响。
              -->
              <span v-if="!running && sendCostText" class="nb-send-text">{{ sendCostText }}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" :arrow="true">{{ sendTip }}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  </div>
</template>
