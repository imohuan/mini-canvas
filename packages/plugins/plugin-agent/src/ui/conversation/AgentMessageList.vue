<script setup lang="ts">
/**
 * AgentMessageList —— 对话消息流（含空态、工具块、审批、分页器、常驻提示）。
 *
 * 纯拆分：模板与 class / 文案 / 事件原样保留；状态来自同一个
 * useAgentConversation 控制器（入口 provide）。
 */
import { computed, inject, nextTick, onMounted, ref, watch, type ComputedRef } from 'vue'
import { useUiComponent } from '@plume-canvas/canvas-render'
import AgentMarkdown from '../render/AgentMarkdown.vue'
import ToolViewBody from '../render/ToolViewBody.vue'
import AgentScrollArea from './AgentScrollArea.vue'
import type { PagerGroup } from '../../model/branchNav.js'
import type { ToolCard } from '../../model/sessionModel.js'
// AI Elements 本地件（vendored shadcn-vue）：只取消息轮次容器与内容格。
// 为什么走相对路径：这是插件专属组件，不进全局注册表（见 ui/ai-elements/README）。
import { Message as AiMessage, MessageContent, MessageFooter } from '../ai-elements/message'
// AI Elements Trace：思考行 / 工具行 / 工具分组的可折叠结构（文档 Task / Tool Demo 同款）
import {
  Trace, TraceCollapsible, TraceCollapsibleTrigger, TraceCollapsibleContent,
  TraceLine, TraceTitle, TraceDescription,
} from '../ai-elements/trace'
// TraceIcon 在 TraceCollapsibleTrigger 里已内置折叠箭头；行内状态图标用 TraceIcon + lucide
import { TraceIcon } from '../ai-elements/trace'
import { X, Loader2, LoaderCircle, Sparkles, Box, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CircleCheck, Copy, Pencil, CircleSlash, AlertCircle } from 'lucide-vue-next'
import { ArrowUpRight, Globe } from 'lucide-vue-next'
import { sourceLabel } from '../../model/webSources.js'
import AgentConfirmation from './AgentConfirmation.vue'
import A2UIConfirmation from './A2UIConfirmation.vue'
import RenderUiCard from './RenderUiCard.vue'
import AgentTerminal from './AgentTerminal.vue'
import AgentStackTrace from './AgentStackTrace.vue'
import { parseToolFailure } from '../../model/toolFailure.js'
import type { AgentConversationController } from './useAgentConversation'

const c = inject('agentConversation') as unknown as Record<string, any>
const {
  agent, s, showScrollToBottom, smoothScrollToBottom, scroller, earlierSentinel,
  hintDismissed, dismissHint, SUGGESTIONS, useSuggestion,
  segmentByAnchor, segmentModelLabel, assistantRows, openThinking,
  hasCardView, viewOf, previewToolMedia,
  toolGroupTitle, toolRowSummary, toolTitle, toolLineTitle, anyToolRunning, thinkingLive, liveThinkingRow, userSegments, displayUserText, onSegClick, segClickable,
  sourcesOf, failureOf, isTerminal,
  openUserBubbles, overflowingUser, toggleUserBubble, setUserBubbleBody, msgTimeText, msgTimeTitle,
  copied, copyMessage, beginEditMessage, hasInlineError, pagerByAnchor, pagerTarget,
  SHOW_PROCESS_NOTICE, openPreview, showPendingOn,
} = c

const Button = useUiComponent('Button')
// 加载指示用组件库的 Spinner（shadcn 原生，转圈动画在组件里）
const Spinner = useUiComponent('Spinner')
// 工具卡片外壳用 shadcn Card（用户口径 2026-11-05：卡片要有轮廓）
const Card = useUiComponent('Card')
const CardContent = useUiComponent('CardContent')
// 全局 shadcn 原语（Bubble）：用户气泡的视觉壳，与文档 Demo 的 Message align="end" + Bubble 同款
const Bubble = useUiComponent('Bubble')
const BubbleContent = useUiComponent('BubbleContent')
const Badge = useUiComponent('Badge')
/**
 * 挂起中的审批，按**它对应的那条工具调用**索引（toolCallId）。
 * 用户口径 2026-11-07：确认条要跟着那条工具调用，而不是排在整段回答之后。
 */
const pendingApprovals = computed(() => {
  const map = new Map<string, NonNullable<typeof s.turns[number]['approval']>>()
  for (const t of s.turns) {
    if (t.kind !== 'approval' || !t.approval || t.approval.decision) continue
    const key = t.approval.toolCallId
    if (key) map.set(key, t.approval)
  }
  return map
})

/** 这条工具调用有没有在等授权 */
function approvalFor(toolId: string) {
  return pendingApprovals.value.get(toolId)
}

/**
 * 一组工具里**所有**还在等授权的确认条。
 *
 * 用户口径（2026-11-17，方案 B）：确认条要排在折叠容器**外面** —— 分组一收起，
 * 等待确认的调用就完全看不见了，而这一轮其实卡在那里等人点。
 */
function approvalsOf(tools: Array<{ id: string }>): any[] {
  return tools.map((x) => approvalFor(x.id)).filter(Boolean)
}

/**
 * 对不上任何工具的老审批（没有 toolCallId / 工具已被清理）：
 * 仍然按原来的位置画一条，别让用户看不见、点不了。
 */
function orphanApproval(t: { kind: string; approval?: { toolCallId?: string } }): boolean {
  return t.kind === 'approval' && !t.approval?.toolCallId
}

/**
 * A2UI 卡覆盖 ask / 生成 / 普通工具。
 * 命令类仍然保留原来的终端确认卡（告诉用户具体要跑什么、改什么文件）。
 */
function isA2UI(approval: { kind?: string; toolName?: string }): boolean {
  if (approval.kind === 'ask' || approval.kind === 'generation') return true
  if (approval.kind !== 'generic') return false
  const name = bareToolName(approval.toolName ?? '')
  return !/^(exec_command|input_command|write_file|edit_file)$/.test(name)
}

function bareToolName(name: string): string {
  return name.replace(/^mcp__[A-Za-z0-9_-]+__/, '')
}

function isRenderUi(tool: { name: string }): boolean {
  return bareToolName(tool.name) === 'render_ui'
}

/** 折叠行只收普通工具：render_ui 的观察卡要直接摆在折叠块外面。 */
function foldableTools(tools: ToolCard[]): ToolCard[] {
  return tools.filter((tool) => !isRenderUi(tool))
}

/** 这一组里所有需要直接展示的 HTML 观察卡。 */
function uiCardTools(tools: ToolCard[]): ToolCard[] {
  return tools.filter(isRenderUi)
}

function parseToolJson(text?: string): Record<string, unknown> | null {
  if (!text) return null
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function renderUiHtml(tool: { arguments: string; output?: string }): string {
  const args = parseToolJson(tool.arguments)
  if (typeof args?.html === 'string') return args.html
  const out = parseToolJson(tool.output)
  return typeof out?.html === 'string' ? out.html : ''
}

function renderUiTitle(tool: { arguments: string; output?: string }): string {
  const args = parseToolJson(tool.arguments)
  if (typeof args?.title === 'string' && args.title.trim()) return args.title
  const out = parseToolJson(tool.output)
  return typeof out?.title === 'string' && out.title.trim() ? out.title : 'UI 观察卡'
}

/** 回合级错误文本 → Stack Trace 数据（与工具失败同一套解析） */
function parseError(text: string) {
  return parseToolFailure(text)
}

/**
 * 消息流滚动层：换成组件库的 ScrollArea（用户口径 2026-11-04）。
 * 吸底、触底加载、位置恢复都直接读 ref="scroller" 的那个真实滚动元素，
 * 所以这里把它接到 AgentScrollArea 暴露的 scrollElement() 上。
 */
const scrollRef = ref<InstanceType<typeof AgentScrollArea> | null>(null)

function syncScroller(): void {
  const el = scrollRef.value?.scrollElement() ?? null
  if (el !== scroller.value) scroller.value = el
}

onMounted(() => {
  syncScroller()
  void nextTick(syncScroller)
})
watch(scrollRef, () => void nextTick(syncScroller), { flush: 'post' })

/**
 * 分页器锚点表的**带类型**绑定。
 *
 * 控制器是从 inject 拿的 `Record<string, any>`，直接用它会让 v-for 的 `pg` / `pi`
 * 退化成 any（vue-tsc 报隐式 any 与 "string | number + number"）。
 * 这里只换类型、不换取值方式：模板读 setup 顶层 ref 会自动 unwrap 成 Map。
 */
const pagerMap = pagerByAnchor as unknown as ComputedRef<Map<string, PagerGroup[]>>
</script>

<template>
  <div class="ac-scroll-wrap">
      <!-- 「回到底部」（用户口径 2026-10-09）：放在**消息区内部、底部居中**。
         有滚动条且未滚到底时才出现（原语义不变）。 -->
      <Button v-if="showScrollToBottom" variant="ghost" size="icon-sm" class="ac-to-bottom" aria-label="回到底部" title="回到底部"
        @click="smoothScrollToBottom()">
        <ChevronDown :size="16" />
      </Button>
      <AgentScrollArea ref="scrollRef" class="ac-scroll" body-class="ac-scroll-body">
        <!-- 稳定的**内容容器**：空态与消息流都在它里面。
           为什么必须有一层稳定的壳：ResizeObserver 只能盯住一个具体的 DOM 节点，
           而空态与消息流是 v-if/v-else 互换的（挂载时看到的那个节点随后会被换掉），
           盯它就会盯到已被丢弃的节点上 —— 内容再长也不触发。 -->
        <div class="ac-inner">
          <!-- 更早历史的加载哨兵（用户口径 2026-10-15）：对话只先装最后三四轮，
               滚到顶、这个元素进入可视区域才拉更早的（每次之间有最小间隔）。
               可视化元素：加载中显示转圈文案，还有更早但没加载时给一条淡提示。 -->
          <div v-if="s.turns.length && (s.turnsHaveBefore || s.turnsLoadingEarlier)" ref="earlierSentinel"
            class="ac-earlier" role="status">
            <span v-if="s.turnsLoadingEarlier" class="ac-earlier-loading">
              <Loader2 :size="13" class="ac-spin" />
              <span>正在加载更早的对话…</span>
            </span>
            <span v-else class="ac-earlier-hint">向上滚动查看更早的对话</span>
          </div>
          <!-- 空态：中心欢迎 + 三行建议（照参考图） -->
          <div v-if="!s.turns.length" class="ac-welcome">
            <div v-if="!hintDismissed" class="ac-hint-card">
              <p class="ac-hint-text"><strong>我能帮你做很多事</strong>，比如回答问题、写文章、编剧本、生成图片/视频/音频…</p>
              <Button variant="ghost" size="icon-sm" class="ac-hint-close" aria-label="我知道了" @click="dismissHint">
                <X :size="13" />
              </Button>
            </div>
            <div class="ac-welcome-orb"></div>
            <p class="ac-welcome-title">让 Agent 辅助你的无限创意</p>
            <div class="ac-suggestions">
              <Button v-for="g in SUGGESTIONS" :key="g.text" variant="ghost" size="sm" class="ac-suggestion" @click="useSuggestion(g.text)">
                <component :is="g.icon" :size="15" />
                <span>{{ g.text }}</span>
                <ChevronRight :size="14" class="ac-suggestion-arrow" />
              </Button>
            </div>
          </div>

          <template v-for="t in s.turns" :key="t.id">
            <!-- 模型分割线（用户口径 2026-10-11）：切换模型 = 换一条会话（SDK 的模型钉在会话上），
             所以在"这边的第一句话"之前横一条线，标明这一段用的是哪个模型。
             div 不能省：用 template 包两层兄弟节点时 v-for 的 key 会落到顶层节点上，
             而分割线要先于消息渲染。 -->
            <div v-if="segmentByAnchor.get(t.id)" class="ac-model-split" role="separator"
              :aria-label="'从这里开始使用模型 ' + segmentModelLabel(segmentByAnchor.get(t.id)!)">
              <span class="ac-model-split-line"></span>
              <Badge variant="outline" class="ac-model-split-badge">
                <Box />
                <span class="ac-model-split-name">{{ segmentModelLabel(segmentByAnchor.get(t.id)!) }}</span>
              </Badge>
              <span class="ac-model-split-line"></span>
            </div>
            <!-- 审批：AI Elements Confirmation —— 一张 Item（variant=outline）确认条。
             有 toolCallId 的确认条挂在**它那条工具调用下面**（见下面的工具行）；
             这里只兜底「对不上工具」的老数据，免得审批看不见、点不了。
             点过允许/拒绝就整条消失（「都授权了 就不显示」）。 -->
            <A2UIConfirmation v-if="orphanApproval(t) && !t.approval!.decision && isA2UI(t.approval!)"
              :approval="t.approval!"
              @decide="(d, args) => agent.decide(t.approval!.id, d, args)" />
            <AgentConfirmation v-else-if="orphanApproval(t) && !t.approval!.decision" :approval="t.approval!"
              @decide="(d) => agent.decide(t.approval!.id, d)" />

            <!-- 用户靠右 / 助手靠左（照参考图，都没有头像）。
             外壳换成本地 AI Elements 的 Message（对话轮次容器，align 端对齐），
             class 与编辑态挂法不变（合同测试照旧钉住）。 -->
            <!-- 已挂在工具下面的审批回合（有 toolCallId）不再单独占一条消息位 -->
            <AiMessage v-else-if="t.kind !== 'approval'" :align="t.kind === 'user' ? 'end' : 'start'" :class="['ac-msg', t.kind, { 'is-editing': t.editing }]">
              <MessageContent :class="t.kind === 'user' ? 'ac-bubble' : 'ac-bubble ac-bubble--full'">
                <!-- 助手内容**按到达顺序**逐块渲染（用户口径 2026-10-05）：
                 文字一段、中间没有文字隔开的多个工具合并成一组、再一段文字。
                 以前这里是「先把所有工具画完、再画正文」，所以工具永远堆在最上面、看不出时序。
                 注意：思考现在也是分界线（用户口径 2026-10-16）：每段思考按发生位置
                 原位渲染成折叠行（thinking 行），不再统一堆到顶部。 -->
                <template v-for="row in assistantRows(t)" :key="row.key">
                  <AgentMarkdown v-if="row.type === 'text' && row.text" :text="row.text" />

                  <!-- 原位思考行：照 ai-elements/reasoning 官方 Demo 的结构，
                       一行 TraceCollapsibleTrigger + TraceLine + TraceTitle，
                       展开区是 TraceCollapsibleContent（whitespace-pre-wrap）。
                       强调：不加图标、不自己算耗时、不做自动收起定时器 ——
                       开合只由「是否还在跑」和用户点击决定（与 Demo 的
                       open="person 的选择 ?? running" 同一语义）。 -->
                  <Trace v-else-if="row.type === 'thinking' && row.text">
                    <TraceCollapsible
                      :open="openThinking[t.id + ':' + row.key] ?? thinkingLive(t)"
                      @update:open="(v) => { openThinking[t.id + ':' + row.key] = v }">
                      <TraceCollapsibleTrigger>
                        <TraceLine :status="thinkingLive(t) ? 'running' : undefined">
                          <TraceTitle>{{ thinkingLive(t) ? '正在思考' : '思考完成' }}</TraceTitle>
                        </TraceLine>
                      </TraceCollapsibleTrigger>
                      <TraceCollapsibleContent class="whitespace-pre-wrap">
                        {{ row.text }}
                      </TraceCollapsibleContent>
                    </TraceCollapsible>
                  </Trace>

                  <!-- 普通单工具：折叠行（用户口径 2026-12-01 纠正：左侧折叠箭头、右侧名字，
                       展开区里才显示卡片）。卡片只在展开后出现，不再把整块卡片常驻平铺。
                       命令类仍然用 Terminal 外壳（它本身就是一条折叠行，失败时标红）。 -->
                  <!-- render_ui 是观察卡，不是可折叠的工具详情：卡片直接显示，
                       不再套 TraceCollapsible（用户口径 2026-12-09）。 -->
                  <template v-else-if="row.type === 'tools' && row.tools.length === 1 && isRenderUi(row.tools[0])">
                    <RenderUiCard :title="renderUiTitle(row.tools[0])" :html="renderUiHtml(row.tools[0])" />
                    <A2UIConfirmation v-if="approvalFor(row.tools[0].id) && isA2UI(approvalFor(row.tools[0].id)!)"
                      :approval="approvalFor(row.tools[0].id)!"
                      @decide="(d, args) => agent.decide(approvalFor(row.tools[0].id)!.id, d, args)" />
                    <AgentConfirmation v-else-if="approvalFor(row.tools[0].id)" :approval="approvalFor(row.tools[0].id)!"
                      @decide="(d) => agent.decide(approvalFor(row.tools[0].id)!.id, d)" />
                  </template>
                  <Trace v-else-if="row.type === 'tools' && row.tools.length === 1">
                    <TraceCollapsible>
                      <TraceCollapsibleTrigger>
                        <TraceLine>
                        <TraceIcon>
                          <LoaderCircle v-if="!row.tools[0].settled" :size="14" class="animate-spin" />
                          <CircleCheck v-else :size="14" />
                        </TraceIcon>
                        <!-- 动作 + 内容合成一句，交给 TraceTitle 的 truncate 管长度
                             （不再用 Description 装长文本：它 shrink-0，会把标题挤没） -->
                        <TraceTitle :title="toolLineTitle(row.tools[0])">{{ toolLineTitle(row.tools[0]) }}</TraceTitle>
                        </TraceLine>
                      </TraceCollapsibleTrigger>
                      <TraceCollapsibleContent>
                        <!-- 展开区：做了卡片的工具 → 卡片（卡片头只留徽章与「查看完整输入输出」）；
                             没做卡片的工具 → 原来的输入 / 输出原文。 -->
                        <Card v-if="hasCardView(row.tools[0])" size="sm" class="ac-tool-card">
                          <CardContent>
                            <ToolViewBody :view="viewOf(row.tools[0])" :args="row.tools[0].arguments"
                              :output="row.tools[0].output" :name="row.tools[0].name" compact-head
                              @preview="previewToolMedia" />
                          </CardContent>
                        </Card>
                        <ToolViewBody v-else :view="viewOf(row.tools[0])" :args="row.tools[0].arguments"
                          :output="row.tools[0].output" :name="row.tools[0].name" @preview="previewToolMedia" />
                        <!-- 工具失败：AI Elements Stack Trace（「Failed: <错误>」+ 帧） -->
                        <AgentStackTrace v-if="failureOf(row.tools[0]).failed" :failure="failureOf(row.tools[0])"
                          :detail="row.tools[0].output" class="mt-2" />
                        <!-- 搜索 / 抓取类工具：输出里的链接折成 AI Elements Sources 一行
                             （「使用了 N 个来源」→ 展开逐条链接），不再把整段 JSON 摊开。 -->
                        <Trace v-if="sourcesOf(row.tools[0]).length" class="mt-2">
                          <TraceCollapsible>
                            <TraceCollapsibleTrigger>
                              <TraceLine>
                                <TraceIcon><Globe /></TraceIcon>
                                <TraceTitle>使用了 {{ sourcesOf(row.tools[0]).length }} 个来源</TraceTitle>
                              </TraceLine>
                            </TraceCollapsibleTrigger>
                            <TraceCollapsibleContent>
                              <Trace>
                                <a v-for="src in sourcesOf(row.tools[0])" :key="src.url" :href="src.url"
                                  target="_blank" rel="noreferrer noopener">
                                  <TraceLine>
                                    <TraceIcon><Globe /></TraceIcon>
                                    <TraceTitle>{{ sourceLabel(src) }}<span class="sr-only">（在新标签页打开）</span></TraceTitle>
                                    <TraceIcon><ArrowUpRight /></TraceIcon>
                                  </TraceLine>
                                </a>
                              </Trace>
                            </TraceCollapsibleContent>
                          </TraceCollapsible>
                        </Trace>
                      </TraceCollapsibleContent>
                    </TraceCollapsible>
                    <!-- 这条工具在等授权：确认条就贴在它下面（用户口径 2026-11-07） -->
                    <A2UIConfirmation v-if="approvalFor(row.tools[0].id) && isA2UI(approvalFor(row.tools[0].id)!)"
                      :approval="approvalFor(row.tools[0].id)!"
                      @decide="(d, args) => agent.decide(approvalFor(row.tools[0].id)!.id, d, args)" />
                    <AgentConfirmation v-else-if="approvalFor(row.tools[0].id)" :approval="approvalFor(row.tools[0].id)!"
                      @decide="(d) => agent.decide(approvalFor(row.tools[0].id)!.id, d)" />
                  </Trace>

                  <!-- 多个工具：AI Elements Trace 折叠组（文档 Task Demo 的嵌套 TraceCollapsible）——
                       收起 = 组标题一行；展开 = 逐个普通工具。render_ui 观察卡单独平铺在外面。 -->
                  <template v-else-if="row.type === 'tools'">
                  <Trace v-if="foldableTools(row.tools).length">
                    <TraceCollapsible>
                      <TraceCollapsibleTrigger>
                        <TraceLine>
                        <TraceIcon>
                          <LoaderCircle v-if="anyToolRunning(row.tools)" :size="14" class="animate-spin" />
                          <CircleCheck v-else :size="14" />
                        </TraceIcon>
                        <TraceTitle>{{ toolGroupTitle(foldableTools(row.tools)) }}</TraceTitle>
                        </TraceLine>
                      </TraceCollapsibleTrigger>
                      <TraceCollapsibleContent>
                        <!-- 子工具列表：纵向排列 + 统一行间距（用户口径 2026-12-01：展开后工具列表之间
                             的间隔太小，要参考左侧 UI 的行间距）。间距统一放在容器上，
                             避免有的项自带 margin、有的没有而对不齐。 -->
                        <div class="ac-tool-group-list">
                        <template v-for="tool in foldableTools(row.tools)" :key="tool.id">
                          <!-- 组内每个工具同样是**折叠行**（用户口径 2026-12-01：左侧折叠箭头、右侧名字），
                               展开区里才显示卡片 / 输入输出。外包 ac-tool-group-item 做一级缩进。 -->
                          <div class="ac-tool-group-item">
                          <TraceCollapsible>
                            <TraceCollapsibleTrigger>
                              <TraceLine>
                          <TraceIcon>
                            <LoaderCircle v-if="!tool.settled" :size="14" class="animate-spin" />
                            <CircleCheck v-else :size="14" />
                          </TraceIcon>
                          <TraceTitle :title="toolLineTitle(tool)">{{ toolLineTitle(tool) }}</TraceTitle>
                              </TraceLine>
                            </TraceCollapsibleTrigger>
                            <TraceCollapsibleContent>
                              <!-- 展开区：卡片 / 终端 / 输入输出原文 -->
                              <Card v-if="hasCardView(tool)" size="sm" class="ac-tool-card">
                                <CardContent>
                                  <ToolViewBody :view="viewOf(tool)" :args="tool.arguments" :output="tool.output"
                                    :name="tool.name" compact-head @preview="previewToolMedia" />
                                </CardContent>
                              </Card>
                              <AgentTerminal v-else-if="isTerminal(tool)" :name="tool.name" :args="tool.arguments"
                                :output="tool.output" :settled="tool.settled">
                                <ToolViewBody :view="viewOf(tool)" :args="tool.arguments" :output="tool.output"
                                  :name="tool.name" @preview="previewToolMedia" />
                              </AgentTerminal>
                              <ToolViewBody v-else :view="viewOf(tool)" :args="tool.arguments" :output="tool.output"
                                :name="tool.name" @preview="previewToolMedia" />
                              <AgentStackTrace v-if="failureOf(tool).failed" :failure="failureOf(tool)"
                                :detail="tool.output" class="mt-2" />
                            </TraceCollapsibleContent>
                          </TraceCollapsible>
                          </div>
                        </template>
                        </div>
                      </TraceCollapsibleContent>
                    </TraceCollapsible>
                  </Trace>
                  <!-- 观察卡不参与工具组折叠，直接平铺在折叠块外面。 -->
                  <RenderUiCard v-for="tool in uiCardTools(row.tools)" :key="'ui-' + tool.id"
                    :title="renderUiTitle(tool)" :html="renderUiHtml(tool)" />
                  <!-- 等授权的确认条：**排在折叠容器外面**（用户口径 2026-11-17 方案 B）。
                       以前挂在每个工具下面，而那一整段在折叠内容里 —— 分组收起时
                       这一轮已经卡住等人确认，界面上却什么也没有。 -->
                  <template v-for="ap in approvalsOf(row.tools)" :key="ap.id">
                    <A2UIConfirmation v-if="isA2UI(ap)" :approval="ap"
                      @decide="(d, args) => agent.decide(ap.id, d, args)" />
                    <AgentConfirmation v-else :approval="ap"
                      @decide="(d) => agent.decide(ap.id, d)" />
                  </template>
                  </template>
                </template>

                <!-- 用户消息：把正文里出现的 @技能 / @MCP 还原成**标签**（与输入框里那颗 chip 同款），
                 其余文字照常显示。为什么不直接存结构化引用：会话历史里只有纯文本（后端只存
                 getPlainText 的结果），靠"@名字 + 已装清单"回推，刷新/切会话也得到同一份渲染。 -->
                <!-- 默认只显示前 8 行（用户口径 2026-10-15）：长消息夹在 max-height 里，
                 超出的内容点左下角「展开」再看；收起按钮原地换「收起」。 -->
                <template v-if="t.kind === 'user'">
                  <!-- 文档 Demo 结构：Bubble variant="muted" align="end" 包 BubbleContent -->
                  <Bubble align="end" variant="muted" :class="['ac-user-bubble', { 'ac-user-bubble--editing': t.editing }]">
                    <BubbleContent class="ac-user-bubble-content">
                      <p v-if="t.text" class="ac-user-line" :ref="setUserBubbleBody(t.id)"
                        :class="{ 'is-open': openUserBubbles[t.id] }">
                        <!-- user_steering 块（后台队列自动发的）剥掉标记只显示内文（用户口径 2026-10-15） -->
                        <template v-for="(seg, si) in userSegments(displayUserText(t.text))" :key="si">
                          <!-- 节点标签**可点击聚焦**（节点存在且没被删时）：与输入框里的标签同一交互。
                           用户口径 2026-10-06：对话里出现的节点标签也要能点。 -->
                          <span v-if="seg.type === 'tag'" class="ac-sent-tag"
                            :class="{ 'is-clickable': segClickable(seg) }"
                            :role="segClickable(seg) ? 'button' : undefined"
                            :tabindex="segClickable(seg) ? 0 : undefined" @click="onSegClick(seg)"
                            @keydown.enter.prevent="onSegClick(seg)">
                            <span class="ac-sent-tag-icon" v-html="seg.icon" aria-hidden="true"></span>
                            <span class="ac-sent-tag-label">{{ seg.name }}</span>
                          </span>
                          <span v-else class="ac-user-text">{{ seg.value }}</span>
                        </template>
                      </p>
                      <Button v-if="overflowingUser[t.id]" variant="ghost" size="xs" class="ac-user-toggle"
                        :aria-expanded="!!openUserBubbles[t.id]" aria-label="展开完整消息"
                        :title="openUserBubbles[t.id] ? '收起' : '展开'" @click="toggleUserBubble(t.id)">
                        {{ openUserBubbles[t.id] ? '收起' : '展开' }}
                        <ChevronDown v-if="!openUserBubbles[t.id]" :size="13" />
                        <ChevronUp v-else :size="13" />
                      </Button>
                      <!-- 「正在编辑」徽标（用户口径 2026-10-06）：在气泡内部显示 -->
                      <span v-if="t.editing" class="ac-editing-badge" role="status">
                        <Pencil :size="12" />正在编辑
                        <Button variant="ghost" size="icon-xs" class="ac-editing-x" aria-label="取消编辑" @click="agent.cancelEdit()">
                          <X :size="11" />
                        </Button>
                      </span>
                    </BubbleContent>
                  </Bubble>
                </template>
                <!-- 用户消息带的图：按原比例排一行缩略图，点开看大图 -->
                <div v-if="t.kind === 'user' && t.images?.length" class="ac-user-images">
                  <Button v-for="(src, ii) in t.images" :key="ii" variant="ghost" size="icon-sm" class="ac-user-image" :aria-label="'查看图片 ' + (Number(ii) + 1)"
                    @click="openPreview(src, t.images)">
                    <img :src="src" alt="" />
                  </Button>
                </div>
                <!-- 助手消息才走 Markdown。
                 这里**必须**是独立的 v-if，不能接在用户那条的 v-else-if 链上：
                 中间隔着「用户图片」那个 div 时，链会被打断，导致用户消息既渲染标签行、
                 又再渲染一遍原始 Markdown 文本（实测文本重复出现两次，还带出字面 @名字）。 -->
                <!-- 「正在思考」就是个**加载指示**：显示依据 = 输入框按钮的「停止」状态
                 （s.running，用户口径 2026-10-16 二次澄清：按钮状态就是加载状态）。
                 与 t.streaming 解耦：streaming 标记会被 hub 重放/收尾逻辑翻转，
                 而 s.running 由后端 run_state 驱动、刷新后由 openSession 恢复，是唯一真相。 -->
                <!-- 加载行（用户口径 2026-11-05）：用 AI Elements 的 Trace 行，
                     与官方 "Researching" 同款 —— 图标转圈 + 文字用 shimmer 动效。
                     只有这一轮还没出正文时才显示（思考块已经在上面时不再叠一行）。 -->
                <!-- 去重条件只看「是否已有一条在跑的思考行」，与有没有正文无关：
                     以前用 !thinkingLive 会让加载行在某些阶段整行消失（用户 2026-11-17 报时灵时不灵）。 -->
                <Trace v-if="showPendingOn(t) && !liveThinkingRow(t)" role="status" aria-live="polite">
                  <TraceLine status="running">
                    <TraceIcon><Spinner class="size-4" /></TraceIcon>
                    <TraceTitle>正在思考</TraceTitle>
                  </TraceLine>
                </Trace>
                <!-- 用户按了终止（用户口径 2026-10-16：对话里要有表示，不能静默收场） -->
                <p v-if="t.aborted" class="ac-stopped" role="status">
                  <CircleSlash :size="13" aria-hidden="true" />
                  <span>已停止</span>
                </p>
                <!-- 过程提示（主要是「已连接 MCP：smart(3 个工具)」这类）**暂时隐藏**。
                 用户口径：不要删除，只是先不显示 —— 每次对话都冒一条、又说不清什么时候会出现，
                 反而干扰阅读；MCP 的真实状态改在下拉里实时看（见 MCP 下拉里的「检测」）。
                 数据仍在 turn.notice 上，想放回来把 SHOW_PROCESS_NOTICE 改 true 即可。 -->
                <p v-if="SHOW_PROCESS_NOTICE && t.notice" class="ac-notice">{{ t.notice }}</p>
                <!-- 回合错误：与工具失败共用 AI Elements Stack Trace（「Failed: <错误>」+ 帧），
                     不再用一行红字（用户口径 2026-11-07）。 -->
                <AgentStackTrace v-if="t.error" :failure="parseError(t.error)" :detail="t.error" class="mt-2" />
              <!-- hover 操作条（文档 Demo 的 MessageFooter 语义：时间/复制/编辑贴着消息下方，
               右对齐跟气泡同侧）。编辑 = 把这条消息回填到底部输入框。 -->
              <MessageFooter v-if="t.kind === 'user'" class="ac-msg-actions">
                <span class="ac-msg-time" :title="msgTimeTitle(t.ts)">{{ msgTimeText(t.ts) }}</span>
                <Button variant="ghost" size="icon-xs" class="ac-msg-btn" :aria-label="copied[t.id] ? '已复制' : '复制消息'" title="复制"
                  @click="copyMessage(t.text, t.id)">
                  <CircleCheck v-if="copied[t.id]" :size="13" class="is-ok" />
                  <Copy v-else :size="11" />
                </Button>
                <Button variant="ghost" size="icon-xs" class="ac-msg-btn" aria-label="编辑消息（回填到输入框）" title="编辑" @click="beginEditMessage(t)">
                  <Pencil :size="11" />
                </Button>
              </MessageFooter>
              </MessageContent>
            </AiMessage>
            <!-- 内联分支分页器（用户口径 2026-10-07）：跟随消息 —— 渲染在这条消息的
             回复块结束处（下一条用户消息之前）。左右箭头切的是**这个位置**的其它版本，
             切过去后不含当前版本后来的消息。 -->
            <!-- 同一位置理论上可以有多组（链式分叉），逐行渲染、不互相覆盖；
              正常情况下每组落在各自那一轮之后，不会两行叠在一处。 -->
            <div v-for="(pg, pi) in pagerMap.get(t.id) ?? []" :key="'pager-' + t.id + '-' + pi"
              class="ac-branch-nav" role="navigation"
              :aria-label="(pagerMap.get(t.id) ?? []).length > 1 ? '切换分支版本 ' + (pi + 1) + '（第 ' + pg.userOrdinal + ' 轮之后）' : '切换分支版本'">
              <Button variant="ghost" size="icon-sm" class="ac-branch-arrow" :disabled="pg.index <= 0" aria-label="上一个版本"
                :title="'上一个版本 · ' + pg.items.map((i) => i.label).join(' / ')"
                @click="pagerTarget(pg, -1) !== null && agent.openSession(pagerTarget(pg, -1)!)">
                <ChevronLeft :size="14" />
              </Button>
              <Badge variant="secondary" class="ac-branch-pos"
                :title="pg.items[pg.index]?.label ?? ''">
                {{ pg.position }} / {{ pg.total }}
              </Badge>
              <Button variant="ghost" size="icon-sm" class="ac-branch-arrow"
                :disabled="pg.index >= pg.total - 1" aria-label="下一个版本"
                :title="'下一个版本 · ' + pg.items.map((i) => i.label).join(' / ')"
                @click="pagerTarget(pg, 1) !== null && agent.openSession(pagerTarget(pg, 1)!)">
                <ChevronRight :size="14" />
              </Button>
            </div>
          </template>
          <!-- 常驻错误条（用户口径 2026-10-11 的问题 2）：这一轮失败时**必须**看得见。
           为什么要一条独立的条：错误以前只挂在"最后一条助手消息"上 —— 出错时若那条
           还没建出来（请求在 bootstrap 阶段就失败），错误就落在空气里，用户什么也看不到。
           若这条错误已经挂在某条消息上（不重复显示），这条就不画。 -->
          <!-- 常驻错误条：用 AI Elements 的 Stack Trace 结构（「Failed: <错误>」+ 堆栈），
               与工具失败共用同一套视觉；关闭按钮放在触发行旁边（按钮不能塞进 trigger）。 -->
          <div v-if="s.lastError && !hasInlineError" class="ac-error-bar" role="alert">
            <AgentStackTrace :failure="parseError(s.lastError)" :detail="s.lastError" />
            <Button variant="ghost" size="icon-xs" class="ac-note-x" aria-label="关闭错误提示" @click="s.lastError = ''">
              <X :size="12" />
            </Button>
          </div>
        </div>
      </AgentScrollArea>
    </div>
</template>

<style  src="./AgentMessageList.css"></style>
