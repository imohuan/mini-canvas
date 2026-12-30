<script setup lang="ts">
/**
 * SeedAudioToolsTopBar —— 音频 / 视频节点顶栏上的「更多音频工具」下拉。
 *
 * 为什么不接管默认顶栏：音频 / 视频节点原本的上传、裁剪、剪辑按钮都在
 * NodeModeTopBar 解析出来的默认面板里。这个插件只是「扩展」，所以用
 * ctx.nodes.attach(type, { region: 'out:top' }) 追加一格，与默认面板并排显示。
 *
 * 结构（用户 2026-12-03 要求）：点一下进入二级菜单。
 * - 音频节点：音频分轨 → 勾选人声 / 背景音乐 / 音效 → 开始分轨；
 * - 视频节点：视频翻译 → 目标语言 / 人声增强 / 输出视频 / 输出字幕 / 源字幕 → 开始翻译。
 *
 * 会话态（运行中）提到模块级 jobControl：菜单关掉后请求继续跑，组件卸载会取消在飞请求。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useCanvasRender, useSoleNodeSelected, useUiComponent, ToolbarIcon } from '@plume-canvas/canvas-render'
import type { NotifyContract } from '@plume-canvas/canvas-data'
import { ARK_DEFAULT_BASE, ARK_DEFAULT_MODEL, SEED_AUDIO_SETTING_KEYS as KEYS } from './config'
import { abortJob, endJob, isJobRunning, startJob } from './jobControl'
import {
  DUBBING_LANGUAGES,
  STEM_LABELS,
  dubVideo,
  notifyUser,
  separateAudio,
  type DialogueEnhancement,
  type OpsCtx,
  type Progress,
  type StemKind,
} from './jobs'

/**
 * 顶栏 SlotComposer 下发的 props：`nodeId` + `data`（见 ImageToolbarShell 的 sharedProps）。
 * `kind` 由注册方（音频 / 视频两个入口）显式给出，不靠猜字段。
 */
const props = defineProps<{
  nodeId?: string
  id?: string
  data?: Record<string, unknown>
  /** SlotComposer 下发的槽内条目 id（两种节点各注册了一条，用它区分） */
  slotItem?: string
}>()

const nodeId = computed(() => props.nodeId ?? props.id ?? '')

const { ctx } = useCanvasRender()
const Button = useUiComponent('Button')
const DropdownMenu = useUiComponent('DropdownMenu')
const DropdownMenuTrigger = useUiComponent('DropdownMenuTrigger')
const DropdownMenuContent = useUiComponent('DropdownMenuContent')
const DropdownMenuLabel = useUiComponent('DropdownMenuLabel')
const DropdownMenuSeparator = useUiComponent('DropdownMenuSeparator')
const DropdownMenuSub = useUiComponent('DropdownMenuSub')
const DropdownMenuSubTrigger = useUiComponent('DropdownMenuSubTrigger')
const DropdownMenuSubContent = useUiComponent('DropdownMenuSubContent')
const DropdownMenuCheckboxItem = useUiComponent('DropdownMenuCheckboxItem')
const DropdownMenuRadioGroup = useUiComponent('DropdownMenuRadioGroup')
const DropdownMenuRadioItem = useUiComponent('DropdownMenuRadioItem')
const DropdownMenuItem = useUiComponent('DropdownMenuItem')

const selected = useSoleNodeSelected(nodeId.value)

/** 节点现在有没有素材（有引用或者有地址就算有） */
/** 顶栏被别的功能模式接管（裁剪 / 剪辑）时先不显示，避免编辑时误点 */
const busyMode = computed(() => {
  const svc = ctx.tryGet<{ inMode?(id: string): boolean }>('nodeToolbar')
  return svc?.inMode?.(nodeId.value) === true
})

const visible = computed(() => selected.value && !busyMode.value)
/**
 * 同一个组件挂到两个顶栏：槽内条目 id 是注册时给的，最可靠（不看节点字段猜）。
 */
const isAudio = computed(() => (props.slotItem ?? '').includes('/audio-entry'))
const isVideo = computed(() => !isAudio.value)

/* —— 表单状态（只活在这个组件里；运行中禁用并保持菜单开着） —— */
const stems = ref<StemKind[]>(['speaker', 'bgm', 'sfx'])
const targetLanguage = ref('en')
const enhancement = ref<DialogueEnhancement>('off')
const includeVideo = ref(false)
const includeSubtitles = ref(true)
const includeSourceSubtitles = ref(false)
// 运行态放模块级（跨卸载存活）：组件重挂后仍能知道该节点正在跑，避免重复提交
const running = computed(() => isJobRunning(nodeId.value))

// 组件卸载或切到别的节点：取消在飞请求，不留下后台继续跑的孤儿任务
onBeforeUnmount(() => {
  if (nodeId.value) abortJob(nodeId.value)
})
watch(nodeId, (next, prev) => {
  if (prev && prev !== next) abortJob(prev)
})

function toggleStem(kind: StemKind, on: boolean): void {
  const next = new Set(stems.value)
  if (on) next.add(kind)
  else next.delete(kind)
  stems.value = (['speaker', 'bgm', 'sfx'] as StemKind[]).filter((k) => next.has(k))
}

/**
 * 语言 / 增强档位也是「点了要留在菜单里」的开关：
 * 用户常常要连着改语言、增强、输出项，再点开始。
 */
function keepOpen(event: Event): void {
  event.preventDefault()
}

/**
 * 勾选轨道时**不能关菜单**。
 *
 * reka 的菜单项在 click 后会自己 `onClose()`；它的约定是：`select` 事件里调了
 * `event.preventDefault()` 才保留菜单。所以这里接住事件再切换勾选，
 * 用户就能连续点几条轨道，全部选完再点「开始分轨」。
 */
function onStemSelect(kind: StemKind, event: Event): void {
  event.preventDefault()
  toggleStem(kind, !stems.value.includes(kind))
}

/** 从设置里读方舟配置；缺 Key 时给一句能照做的提示，并发通知 */
function readConfig(): { apiKey: string; baseUrl: string; model: string; uploadUrl: string; uploadToken: string } | null {
  const settings = ctx.tryGet<{ get(key: string): string | number | boolean }>('settings')
  const read = (key: string, fallback = ''): string => {
    const v = settings?.get(key)
    return typeof v === 'string' ? v : fallback
  }
  const apiKey = read(KEYS.apiKey).trim()
  if (!apiKey) {
    notifyUser(ctx as unknown as OpsCtx, 'error', '还没填方舟 API Key：设置 → 火山音频工具')
    return null
  }
  return {
    apiKey,
    baseUrl: read(KEYS.baseUrl, ARK_DEFAULT_BASE) || ARK_DEFAULT_BASE,
    model: read(KEYS.model, ARK_DEFAULT_MODEL) || ARK_DEFAULT_MODEL,
    uploadUrl: read(KEYS.tosUploadUrl),
    uploadToken: read(KEYS.tosUploadToken),
  }
}

/** 统一的运行外壳：loading 通知原地替换成成功 / 失败；进度同时写到节点状态层 */
async function runWithProgress(
  title: string,
  fn: (onProgress: (p: Progress) => void, signal: AbortSignal) => Promise<string>,
): Promise<void> {
  const controller = startJob(nodeId.value)
  if (!controller) return
  const ops = ctx as unknown as OpsCtx
  const notify = ctx.tryGet<Record<string, (msg: string, opts?: unknown) => void>>('notify')
  const id = notify?.loading?.(title, { duration: Infinity })
  const docs = ctx.tryGet<{
    getNode(id: string): { data: Record<string, unknown> } | undefined
    updateNodeRuntime?(id: string, patch: { data: Record<string, unknown> }): void
  }>('doc')
  const onProgress = (p: Progress): void => {
    if (controller.signal.aborted) return
    const node = docs?.getNode(nodeId.value)
    if (!node) return
    docs?.updateNodeRuntime?.(nodeId.value, {
      data: {
        runState: {
          status: 'running',
          label: p.label,
          message: p.message ?? '',
          startedAt: Date.now(),
        },
      },
    })
  }
  try {
    const summary = await fn(onProgress, controller.signal)
    notifyUser(ops, 'success', summary, id ? { id } : undefined)
    docs?.updateNodeRuntime?.(nodeId.value, { data: { runState: { status: 'done', progress: 100 } } })
  } catch (err) {
    if (controller.signal.aborted) {
      notifyUser(ops, 'warning', '已取消', id ? { id } : undefined)
      docs?.updateNodeRuntime?.(nodeId.value, { data: { runState: { status: 'done', progress: 0 } } })
    } else {
      const message = err instanceof Error ? err.message : String(err)
      notifyUser(ops, 'error', '处理失败：' + message, id ? { id } : undefined)
      docs?.updateNodeRuntime?.(nodeId.value, {
        data: { runState: { status: 'error', label: '处理失败', message, reason: message } },
      })
    }
  } finally {
    endJob(nodeId.value, controller)
  }
}

async function runSeparate(): Promise<void> {
  const cfg = readConfig()
  if (!cfg || running.value) return
  if (stems.value.length === 0) {
    notifyUser(ctx as unknown as OpsCtx, 'warning', '至少选一条轨道')
    return
  }
  const picked = [...stems.value]
  await runWithProgress('正在分轨…', async (onProgress, signal) => {
    const res = await separateAudio(ctx as unknown as OpsCtx, cfg, {
      nodeId: nodeId.value,
      stems: picked,
      onProgress,
      signal,
    })
    return res.nodeIds.length > 0 ? '分轨完成：' + res.nodeIds.length + ' 条音轨' : '分轨完成（已写回原节点）'
  })
}

async function runDubbing(): Promise<void> {
  const cfg = readConfig()
  if (!cfg || running.value) return
  const lang = targetLanguage.value
  const level = enhancement.value
  const wantVideo = includeVideo.value
  const wantSubs = includeSubtitles.value
  const wantSourceSubs = includeSourceSubtitles.value
  await runWithProgress('正在翻译视频…', async (onProgress, signal) => {
    const res = await dubVideo(ctx as unknown as OpsCtx, cfg, {
      nodeId: nodeId.value,
      targetLanguage: lang,
      enhancement: level,
      includeVideo: wantVideo,
      includeSubtitles: wantSubs,
      includeSourceSubtitles: wantSourceSubs,
      upload: { url: cfg.uploadUrl, token: cfg.uploadToken },
      onProgress,
      signal,
    })
    const parts: string[] = []
    if (res.videoNodeId) parts.push('视频')
    if (res.audioNodeIds.length > 0) parts.push(res.audioNodeIds.length + ' 条音频')
    if (res.subtitleNodeIds.length > 0) parts.push(res.subtitleNodeIds.length + ' 份字幕')
    return '翻译完成：' + (parts.length > 0 ? parts.join(' / ') : '已返回音频')
  })
}

/** 音频波形：五根高低不同的竖条，与音频节点顶栏的语义一致（不再用「列表 + 箭头」那种看不懂的图标） */
const ICON_TOOLS =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 10v4"/><path d="M8 7v10"/><path d="M12 4v16"/><path d="M16 7v10"/><path d="M20 10v4"/></svg>'

const languageLabel = computed(
  () => DUBBING_LANGUAGES.find((l) => l.value === targetLanguage.value)?.label ?? targetLanguage.value,
)
const enhancementLabel = computed(() => {
  const map: Record<DialogueEnhancement, string> = {
    off: '不增强',
    low: '轻度',
    medium: '中等',
    high: '强',
  }
  return map[enhancement.value]
})
</script>

<template>
  <!--
    根元素**不能**再套 .ntp-root：本组件是插进音频 / 视频顶栏 SlotComposer 的一条，
    外框已经由那个顶栏提供。再套一层会出现「按钮外面还有一个小胶囊」（用户 2026-12-03 截图）。
    这里只保留节点拖拽隔离（nodrag/nopan）。
  -->
  <div v-if="visible" class="sat-root nodrag nopan">
    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <Button variant="ghost" size="icon-sm" type="button" title="音频工具" aria-label="音频工具">
          <ToolbarIcon :icon="ICON_TOOLS" />
        </Button>
      </DropdownMenuTrigger>
      <!--
        直接打开操作面板，不再套一层「音频分轨 / 视频翻译」入口：
        用户 2026-12-03 反馈，顶栏按钮只有一种用途，点一下就应该看到真正的操作项。
      -->
      <DropdownMenuContent align="start" :side-offset="8" :style="{ minWidth: '240px' }" class="sat-menu">
        <!-- 音频节点：音频分轨 -->
        <template v-if="isAudio">
          <DropdownMenuLabel>音频分轨</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuLabel class="sat-sub-label">要分离的轨道</DropdownMenuLabel>
          <DropdownMenuCheckboxItem
            v-for="kind in (['speaker', 'bgm', 'sfx'] as StemKind[])"
            :key="kind"
            :model-value="stems.includes(kind)"
            :disabled="running"
            @select="(e: Event) => onStemSelect(kind, e)"
          >
            {{ STEM_LABELS[kind] }}
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem :disabled="running" @select="runSeparate">
            {{ running ? '处理中…' : '开始分轨' }}
          </DropdownMenuItem>
        </template>

        <!-- 视频节点：视频翻译 -->
        <template v-else>
          <DropdownMenuLabel>视频翻译</DropdownMenuLabel>
          <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger :disabled="running">目标语言：{{ languageLabel }}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent class="sat-lang-panel">
                <DropdownMenuRadioGroup
                  :model-value="targetLanguage"
                  @update:model-value="(v: string) => (targetLanguage = v)"
                >
                  <div class="sat-lang-grid">
                    <DropdownMenuRadioItem
                      v-for="lang in DUBBING_LANGUAGES"
                      :key="lang.value"
                      :value="lang.value"
                      class="sat-lang-item"
                      @select="keepOpen"
                    >
                      {{ lang.label }}
                    </DropdownMenuRadioItem>
                  </div>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuSub>
              <DropdownMenuSubTrigger :disabled="running">人声增强：{{ enhancementLabel }}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent :style="{ minWidth: '180px' }">
                <DropdownMenuRadioGroup
                  :model-value="enhancement"
                  @update:model-value="(v: string) => (enhancement = v as DialogueEnhancement)"
                >
                  <DropdownMenuRadioItem value="off" @select="keepOpen">不增强</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="low" @select="keepOpen">轻度</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="medium" @select="keepOpen">中等</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="high" @select="keepOpen">强</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              :model-value="includeVideo"
              :disabled="running"
              @select="(e: Event) => (keepOpen(e), (includeVideo = !includeVideo))"
            >
              输出配音视频
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              :model-value="includeSubtitles"
              :disabled="running"
              @select="(e: Event) => (keepOpen(e), (includeSubtitles = !includeSubtitles))"
            >
              输出译文字幕
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              :model-value="includeSourceSubtitles"
              :disabled="running"
              @select="(e: Event) => (keepOpen(e), (includeSourceSubtitles = !includeSourceSubtitles))"
            >
              输出原文字幕
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem :disabled="running" @select="runDubbing">
              {{ running ? '处理中…' : '开始翻译' }}
            </DropdownMenuItem>
        </template>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
</template>

<style scoped>
/* 外框与间距由全局 .ntp-root 提供（与默认顶栏同一个胶囊）；这里只保证不换行 */
.sat-root {
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
}

/* 菜单本身：固定宽度，一列排开，不随内容拉伸 */
.sat-menu {
  width: 240px;
}

.sat-sub-label {
  font-size: var(--ui-text-xs, 11px);
  font-weight: 500;
  color: var(--ui-ink-dim, #6b7280);
}

.sat-lang-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(96px, 1fr));
  gap: 2px;
}

.sat-lang-item {
  min-width: 0;
}
</style>

<!--
  子菜单根元素是 reka 的组件，经 Teleport 挂到 body 上，**拿不到 scoped 的 data-v 属性**，
  所以面板外框的样式必须写在非 scoped 块里（两列网格在内层 div 上，写 scoped 仍生效）。

  用户 2026-12-03 截图：30 种语言一列排开、直接铺到屏幕外。这里限高 340px 并在面板内滚动，
  换屏幕 / 缩放都不会出界。
-->
<style>
.sat-lang-panel {
  padding: 4px;
  max-height: 340px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
</style>

