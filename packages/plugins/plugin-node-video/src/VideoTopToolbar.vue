<script setup lang="ts">
/**
 * VideoTopToolbar —— 视频节点顶部操作条（**内容**部分）。
 *
 * 定位不在这里：离卡片多远、怎么居中、怎么反缩放，全由节点壳 BaseNode 的上插槽定位层统一负责
 * （与图片节点同约定）。本组件只负责「放哪些按钮、点了干什么」。
 *
 * **两套按钮，按会话态切换**（用户要求「确认按钮应该放在上下控制栏」）：
 * - 平时：上传 / 剪辑 / 裁剪 / 下载（以及裁剪或剪辑后的「恢复」）；
 *   截图**不在顶栏**：视频播放控件条里的相机按钮（VideoCaptureMenu，含当前帧/首帧/尾帧）才是唯一入口。
 *   裁剪入口 2026-10-29 恢复：裁剪会话此前只能经命令（video:crop）进入，界面上不可达；
 *   与图片节点同一条口径 —— 入口按钮 + 编辑态换确认/取消（文档案例 9 的方式 C 同款）。
 * - 编辑态（正在裁剪或扩展）：只剩 **取消** 与 **确认** —— 编辑时其它入口都没有意义，
 *   留着反而容易误点（一边调框一边点到下载）。这一条同时解决了「浮层里不该有按钮」的问题：
 *   浮层只负责画框，按钮永远在控制栏这个固定位置上。
 */
import { computed, ref } from 'vue'
import { beginOverlay, endOverlay, isCropPending, isCropping, isClipping, overlayDraft, setOverlayDraft } from './videoSession'
import { CROP_RATIO_OPTIONS, DEFAULT_CROP_RATIO_VALUE } from '@plume-canvas/canvas-render'
import { SlotAnchor, SlotComposer, useCanvasRender, useSoleNodeSelected, useUiComponent, ToolbarIcon } from '@plume-canvas/canvas-render'
import { createVideoOps, uploadVideo } from './videoOps'
import { readVideoSourceFields } from './videoRefs'
import type { Rect } from './videoCrop'

const props = defineProps<{ id: string; data: Record<string, unknown> }>()

const { ctx } = useCanvasRender()
const Button = useUiComponent('Button')
/** 加载态按名从 ui 目录取（主题登记，换皮时一起换） */
const NodeLoadingState = useUiComponent('nodeLoadingState')
const DropdownMenu = useUiComponent('DropdownMenu')
const DropdownMenuContent = useUiComponent('DropdownMenuContent')
const DropdownMenuItem = useUiComponent('DropdownMenuItem')
const DropdownMenuTrigger = useUiComponent('DropdownMenuTrigger')
const selected = useSoleNodeSelected(props.id)

/** 有没有视频：没有就只留「上传」 */
/**
 * 有没有视频：节点可能只存 resourceId，只看 data.url 会把有视频的节点当成空节点。
 * 判据 = 有引用或有地址。
 */
const hasVideo = computed(() => {
  const { resourceId, url } = readVideoSourceFields(props.data)
  return resourceId !== '' || url !== ''
})
/** 正在裁剪画面：此时顶栏换成确认/取消 */
const editing = computed(() => isCropping(props.id))
/** 后台转码中：确认/取消都禁用（同名槽位重复提交会互相覆盖） */
const pending = computed(() => isCropPending(props.id))
const clipping = computed(() => isClipping(props.id))
/**
 * 顶栏在剪辑会话里**也留着**（用户实测反馈：点「剪辑时长」后顶栏消失，看不出发生了什么）。
 * 剪辑的胶片条在底栏，顶栏这一格显示「退出剪辑」+ 常用入口，位置稳定不跳。
 */
const visible = computed(() => selected.value)

const fileInput = ref<HTMLInputElement | null>(null)
const uploading = ref(false)

/** 比例下拉的选项（key/label 直接喂 DropdownMenuItem，与图片裁剪顶栏同源） */
const ratioOptions = computed(() => CROP_RATIO_OPTIONS.map((o) => ({ key: o.value, label: o.label })))
/** 当前比例（会话态：换比例只改草稿，确认时才落库） */
const ratioValue = computed(() => (overlayDraft(props.id)._ratioValue as string) ?? DEFAULT_CROP_RATIO_VALUE)
/** 触发按钮上显示当前比例名（与图片裁剪同一条文案规则） */
const ratioTitle = computed(() => {
  const hit = CROP_RATIO_OPTIONS.find((o) => o.value === ratioValue.value)
  return '比例：' + (hit?.label ?? '自由')
})

/**
 * 改比例：只把选择记进会话草稿，**框的调整交给浮层**。
 *
 * 分工的理由（避免同一套比例数学写两遍、必然漂移）：
 * - 控制栏负责 UI：下拉在**控制栏**（用户要求，与 liblib 的 `× | 原比例 | 确认` 一致）；
 * - 浮层负责几何：它持有当前框（拖拽中是高频变化的内存态），收到比例变化就把框调对。
 * 两边只通过会话态通信，互不反向依赖。值也一起记进草稿，二次打开下拉能显示当前选择。
 */
function onRatioChange(key: string): void {
  setOverlayDraft(props.id, { ...overlayDraft(props.id), _ratioValue: key })
}

/* 图标内联 SVG（viewBox 24、线性、currentColor；尺寸由按钮决定） */
const ICON_UPLOAD =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>'
const ICON_CLIP =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M4 17h16"/><path d="M8 4v16"/><path d="M16 4v16"/></svg>'
const ICON_CROP =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>'
const ICON_DOWNLOAD =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>'
/** 转音频：音符 + 向右箭头（"声音被取出来"） */
const ICON_AUDIO =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V6l10-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/></svg>'
const ICON_RESET =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><polyline points="3 4 3 10 9 10"/></svg>'
const ICON_CONFIRM =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
const ICON_CANCEL =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'

/** 读/写句柄：读 nodeStore、写 graph（唯一写入口 → 进历史 + 落盘）；与命令侧同一份接线 */
const ops = createVideoOps(ctx)

const cropped = computed(() => Boolean(props.data?.cropRect))
const clipped = computed(() => props.data?.clipStart !== undefined || props.data?.clipEnd !== undefined)

function run(id: string, payload: Record<string, unknown> = {}): void {
  ctx.get('canvas').runCommand(id, { nodeId: props.id, ...payload })
}

function openPicker(): void {
  fileInput.value?.click()
}

async function onFileChange(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files && input.files[0]
  // 先清空 input：同一文件二次选择也要能触发 change
  input.value = ''
  if (!file || uploading.value) return
  uploading.value = true
  try {
    // 资源登记（put → resolve）在 createVideoOps 里接线，节点里写的是资源库地址、不是临时 objectURL
    await uploadVideo(ops, props.id, file)
  } finally {
    uploading.value = false
  }
}

/** 确认编辑：把会话里的草稿交给命令（命令负责写回 + 退出编辑态） */
function confirmEdit(): void {
  // 草稿在会话态里（拖拽期间不写库）
  const draft = overlayDraft(props.id)
  const cropRect = draft._cropRect as Rect | undefined
  if (!cropRect) return
  run('video:crop-confirm', { rect: cropRect })
}

function cancelEdit(): void {
  endOverlay(props.id)
}
</script>

<template>
  <div v-if="visible" class="ntp-root vt-root nodrag nopan">
    <input ref="fileInput" class="vt-file" type="file" accept="video/*" @change="onFileChange" />

    <!-- 编辑态：只剩确认 / 取消（用户要求「确认按钮应该放在上下控制栏」）。
         布局对齐 liblib 的 `× | 原比例 | 确认`：取消在最左、比例下拉居中、确认在最右。 -->
    <template v-if="editing">
      <Button variant="destructive" size="icon-sm" type="button"
        title="取消编辑" aria-label="取消编辑" :disabled="pending" @click="cancelEdit">
        <ToolbarIcon :icon="ICON_CANCEL" />
      </Button>
      <!-- 比例下拉：选中后裁剪框会按该比例调整（中心不动）。
           只在裁剪态给（剪辑是时间轴，没有画面比例这回事）。 -->
      <DropdownMenu v-if="editing">
        <DropdownMenuTrigger as-child>
          <Button class="vt-ratio" variant="ghost" size="sm" type="button"
            :title="ratioTitle" :aria-label="ratioTitle">
            <span>{{ ratioTitle }}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" :side-offset="6" :style="{ minWidth: '160px' }">
          <DropdownMenuItem v-for="o in ratioOptions" :key="o.key" @select="onRatioChange(o.key)">
            {{ o.label }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <!-- 转码中禁用并换文案：后台同一节点只收一个任务，连点会被 busy 拒（那时用户只会看到"没反应"）。
           处理中的那一格用默认加载件（紧凑形态），不再自造一套文字 + 转圈。 -->
      <NodeLoadingState v-if="pending" variant="chip" label="裁剪中" message="正在处理…" />
      <Button v-else variant="default" size="sm" type="button"
        title="确认编辑" aria-label="确认编辑" @click="confirmEdit">
        <ToolbarIcon :icon="ICON_CONFIRM" />
        <span>确认</span>
      </Button>
    </template>

    <!-- 平时：上传 / 剪辑 / 裁剪 / 扩展 / 下载 / 恢复
         截图不在这里：视频控件条里的相机按钮（三帧菜单）是唯一入口。 -->
    <!-- 平时这一排只有**一个**外框：内置按钮放进 SlotComposer，插件条目与它们同排，
         不再各自另起一个胶囊（与图片顶栏 image.topToolbar 同一条规矩）。 -->
    <SlotComposer v-else slot="video.topToolbar" class="vt-slot" :shared-props="{ nodeId: props.id, data: props.data }">
      <!-- 剪辑会话：顶栏给一个明确的退出入口（底栏的胶片条也有，但顶部这格不能空着） -->
      <SlotAnchor v-if="clipping" id="host/clip-exit" :order="50">
        <Button variant="destructive" size="icon-sm" type="button"
          title="退出剪辑" aria-label="退出剪辑" @click="endOverlay(props.id)">
          <ToolbarIcon :icon="ICON_CANCEL" />
        </Button>
      </SlotAnchor>
      <SlotAnchor id="host/upload" :order="100">
        <Button variant="ghost" size="icon-sm" type="button"
          title="上传视频" aria-label="上传视频" :disabled="uploading" @click="openPicker">
          <ToolbarIcon :icon="ICON_UPLOAD" />
        </Button>
      </SlotAnchor>

      <template v-if="hasVideo">
        <SlotAnchor id="host/clip" :order="200">
          <Button variant="ghost" size="icon-sm" type="button" title="剪辑时长" aria-label="剪辑时长"
            @click="beginOverlay(props.id, 'clip')">
            <ToolbarIcon :icon="ICON_CLIP" />
          </Button>
        </SlotAnchor>
        <SlotAnchor id="host/crop" :order="300">
          <Button variant="ghost" size="icon-sm" type="button" title="裁剪画面" aria-label="裁剪画面"
            @click="beginOverlay(props.id, 'crop')">
            <ToolbarIcon :icon="ICON_CROP" />
          </Button>
        </SlotAnchor>
        <!-- 转音频：后台 ffmpeg 抽音轨，新建一个音频节点 + 连线（与裁剪/剪辑同一条顺序） -->
        <SlotAnchor id="host/to-audio" :order="400">
          <Button variant="ghost" size="icon-sm" type="button" title="转为音频" aria-label="转为音频"
            @click="run('video:to-audio')">
            <ToolbarIcon :icon="ICON_AUDIO" />
          </Button>
        </SlotAnchor>
        <SlotAnchor id="host/download" :order="500">
          <Button variant="ghost" size="icon-sm" type="button" title="下载视频" aria-label="下载视频"
            @click="run('video:download')">
            <ToolbarIcon :icon="ICON_DOWNLOAD" />
          </Button>
        </SlotAnchor>
        <SlotAnchor v-if="cropped" id="host/reset-crop" :order="600">
          <Button variant="ghost" size="icon-sm" type="button"
            title="恢复整幅画面" aria-label="恢复整幅画面" @click="run('video:reset-crop')">
            <ToolbarIcon :icon="ICON_RESET" />
          </Button>
        </SlotAnchor>
        <SlotAnchor v-if="clipped" id="host/reset-clip" :order="700">
          <Button variant="ghost" size="icon-sm" type="button"
            title="恢复整段时长" aria-label="恢复整段时长" @click="run('video:reset-clip')">
            <ToolbarIcon :icon="ICON_RESET" />
          </Button>
        </SlotAnchor>
      </template>
    </SlotComposer>
  </div>
</template>

<style scoped>
/* 容器（排一行 + 一块面板）由全局 `.ntp-root` 提供（canvas-render 的 ui-theme.css）——
   位置（贴边/居中/反缩放）由壳的上插槽定位层给，本组件只管内容。
   数值照 ui-style-guide：圆角 10（内嵌行档）、发丝边、e2 柔影 —— 都在 `.ntp-root` 里。 */

.vt-file {
  display: none;
}

/* SlotComposer 根容器：与按钮同一横排（外框仍是外层这一个 .ntp-root） */
.vt-slot {
  display: flex;
  align-items: center;
  gap: 4px;
}

/* 比例下拉是文本按钮（与图片裁剪同款）：宽度由文案决定，不锁死 ——
   锁 96px 时"比例：1:1"能显示、"比例：原始比例"会被截掉。 */
.vt-ratio {
  flex: none;
}
</style>
