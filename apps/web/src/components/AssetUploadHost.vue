<script setup lang="ts">
/**
 * AssetUploadHost —— 接住「加入资产库」贴进来的图，并挂**左侧同一个上传弹窗**。
 *
 * 用户口径（2026-10-07）：「点击之后功能和左侧侧边栏点击一样，上传资产把图片贴入进去」——
 * 所以不是"静默传完就完事"，而是**把图预填进上传弹窗**（能改名 / 选文件夹 / 打标签），
 * 用户确认后才落库；与左侧「+ → 上传资产」同一个组件、同一条 API。
 *
 * 图从 assetUploadBus 来（节点右键 / 多选上控制栏两条入口都写那里）；
 * 保存时本地文件走 uploadAssetsTo、画布图走 uploadAssetsFromUrls。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import AssetUploadDialog from './AssetUploadDialog.vue'
import { useUi } from '../composables/ui'
import { drainUploads, onUploadRequested, type PendingUpload } from '../composables/assetUploadBus'

const ui = useUi()
/** 打开中的弹窗内容：null = 关闭 */
const prefill = ref<PendingUpload[] | null>(null)
/**
 * 这一趟的预选（来自预填项本身）：标签 / 保存位置。
 *
 * 用户口径（2026-10-14）：「如果是节点收藏资源库的话，打开这个弹出框，你这边的类型可以自动选择
 * 这个节点」+「文件地址：默认选择根目录下的一个节点库」—— 由写总线的那一方带上，
 * 宿主原样转给弹窗（它自己不该知道"哪些类型该预选什么"）。
 */
const preset = ref<{ tags: string[]; folderId?: string }>({ tags: [] })
/** 保存进行中：弹窗据此显示「保存中…」并禁用按钮（用户 2026-12-03：上传没有加载感） */
const saving = ref(false)

/** 有人请求传图（节点右键 / 多选按钮）→ 取图并开弹窗 */
function open(): void {
  const items = drainUploads()
  // 「保存位置 / 设置标签」的数据在这里现拉：
  // 资产文件夹清单原先只在**打开左侧「资产」tab**时才拉（见 ui.ts），
  // 而这两个入口在抽屉关着时也能用 —— 不拉就出现"下拉里只有个人资产库、后台的文件夹全不见"
  // （用户报的「没有打开左侧侧边栏时，下拉菜单里的列表数据是错误的」）。
  void ui.loadAssetFolders()
  void ui.loadAssets()
  // 预选取**所有**预填项里第一个带值的（同一次请求里的项来自同一个入口，口径一致）
  preset.value = {
    tags: items.find((x) => x.tags?.length)?.tags ?? [],
    ...(items.find((x) => x.folderId)?.folderId ? { folderId: items.find((x) => x.folderId)!.folderId } : {}),
  }
  // 预选了位置就先确保文件夹清单已就绪（弹窗的"保存位置"要按 id 找名字）
  if (preset.value.folderId) void ui.loadAssetFolders()
  prefill.value = items
}

onMounted(() => onUploadRequested(open))
onBeforeUnmount(() => onUploadRequested(null))

/**
 * 保存：本地文件直传；画布图先 fetch 字节再直传（与侧边栏「上传资产」同一条 API）。
 * 两条都带目标文件夹，保存后按名字补标签（与 LeftDrawer.onUploadSave 同一口径）。
 */
async function onSave(p: { files: File[]; folderId?: string; tags: string[]; urls: { url: string; name: string }[] }): Promise<void> {
  if (saving.value) return
  /*
   * 上传期间弹窗保持打开并显示「保存中…」：以前在这里立刻 `prefill.value = null`，
   * 大文件上传时界面瞬间消失、什么都看不到（用户 2026-12-03 线上反馈）。
   * 失败时也不直接关窗，让用户可以重试或改参数。
   */
  saving.value = true
  const names = new Set<string>()
  for (const f of p.files) names.add(f.name)
  for (const u of p.urls) names.add(u.name)
  try {
    if (p.files.length) await ui.uploadAssetsTo(p.files, p.folderId)
    if (p.urls.length) await ui.uploadAssetsFromUrls(p.urls, p.folderId)
    if (p.tags.length && names.size) {
      await ui.loadAssets()
      // 刚传的这几条：按名字对回清单（同一批重名也能覆盖到）
      for (const a of ui.assetItems.value) if (names.has(a.name)) await ui.tagsForAsset(a.id, p.tags)
    }
    prefill.value = null
  } catch (err) {
    ui.showToast('保存到资产库失败：' + (err instanceof Error ? err.message : String(err)))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <AssetUploadDialog
    v-if="prefill"
    :folders="ui.flatFoldersForUpload.value"
    :tag-options="ui.assetTagOptions.value"
    :prefill="prefill"
    :initial-folder-id="preset.folderId"
    :initial-tags="preset.tags"
    :saving="saving"
    @close="prefill = null"
    @save="onSave"
  />
</template>
