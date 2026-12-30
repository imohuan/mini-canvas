<script setup lang="ts">
/**
 * SettingsPage —— 「火山音频工具」设置页。
 *
 * 用户 2026-12-03：设置界面里要能配置对应的 token。
 * 这里直接读写设置单一数据源（ctx.get('settings')）：改完立即保存，
 * 与 Config schema 的字段同名（seedAudioApiKey / seedAudioBaseUrl / seedAudioModel /
 * seedAudioTosUploadUrl / seedAudioTosUploadToken）。
 *
 * 不回显 Key 的完整值（只显示末四位）：设置页可能被投屏或截图。
 */
import { computed, ref } from 'vue'
import { useCanvasRender, useUiComponent } from '@plume-canvas/canvas-render'
import { ARK_DEFAULT_BASE, ARK_DEFAULT_MODEL, SEED_AUDIO_SETTING_KEYS as KEYS } from './config'
import { notifyUser, type OpsCtx } from './jobs'

const { ctx } = useCanvasRender()
const Input = useUiComponent('Input')
const Button = useUiComponent('Button')
const Badge = useUiComponent('Badge')

type SettingsLike = {
  get(key: string): string | number | boolean
  set(key: string, value: string | number | boolean): boolean
}

const settings = ctx.tryGet<SettingsLike>('settings')

function read(key: string, fallback = ''): string {
  const v = settings?.get(key)
  return typeof v === 'string' ? v : fallback
}

const apiKey = ref(read(KEYS.apiKey))
const baseUrl = ref(read(KEYS.baseUrl, ARK_DEFAULT_BASE) || ARK_DEFAULT_BASE)
const model = ref(read(KEYS.model, ARK_DEFAULT_MODEL) || ARK_DEFAULT_MODEL)
const uploadUrl = ref(read(KEYS.tosUploadUrl))
const uploadToken = ref(read(KEYS.tosUploadToken))
const saved = ref(false)

/** 只露末四位，避免整串 Key 出现在截图中 */
const maskedKey = computed(() => {
  const v = apiKey.value.trim()
  if (!v) return '未填写'
  if (v.length <= 8) return '已填写'
  return '…' + v.slice(-4)
})

function save(): void {
  if (!settings) return
  const ops = ctx as unknown as OpsCtx
  try {
    settings.set(KEYS.apiKey, apiKey.value.trim())
    settings.set(KEYS.baseUrl, baseUrl.value.trim() || ARK_DEFAULT_BASE)
    settings.set(KEYS.model, model.value.trim() || ARK_DEFAULT_MODEL)
    settings.set(KEYS.tosUploadUrl, uploadUrl.value.trim())
    settings.set(KEYS.tosUploadToken, uploadToken.value.trim())
    saved.value = true
    notifyUser(ops, 'success', '已保存')
  } catch (err) {
    notifyUser(ops, 'error', '保存失败：' + (err instanceof Error ? err.message : String(err)))
  }
}
</script>

<template>
  <div class="sat-page">
    <section class="sat-section">
      <header class="sat-head">
        <h3>火山方舟</h3>
        <Badge variant="secondary">{{ maskedKey }}</Badge>
      </header>
      <p class="sat-hint">
        音频分轨和视频翻译都调用 Seed Audio 1.5。API Key 在
        <a href="https://ark.volcengine.com/region:cn-beijing/apikey" target="_blank" rel="noreferrer">方舟 API Key 管理</a>
        里创建，只保存在你自己的设置里。
      </p>

      <label class="sat-field">
        <span>方舟 API Key</span>
        <Input v-model="apiKey" type="password" placeholder="粘贴 API Key" autocomplete="off" />
        <em>必填。换 Key 后直接保存即可，下一次点击顶栏按钮就会用它。</em>
      </label>

      <label class="sat-field">
        <span>方舟服务地址</span>
        <Input v-model="baseUrl" :placeholder="ARK_DEFAULT_BASE" />
        <em>默认官方地址，一般不用改。</em>
      </label>

      <label class="sat-field">
        <span>模型 ID</span>
        <Input v-model="model" :placeholder="ARK_DEFAULT_MODEL" />
        <em>默认是 Seed Audio 1.5；用了接入点时填接入点 ID。</em>
      </label>
    </section>

    <section class="sat-section">
      <header class="sat-head">
        <h3>视频翻译的公网地址</h3>
      </header>
      <p class="sat-hint">
        视频翻译只能把公网能访问的视频交给方舟。若你的视频在画布本地，可以填一个上传接口：
        插件会把视频以 multipart 表单 POST 过去，读取返回 JSON 里的 <code>url</code>。
        已经是公网地址的视频不受影响。
      </p>

      <label class="sat-field">
        <span>公网上传地址（可选）</span>
        <Input v-model="uploadUrl" placeholder="https://your-domain.com/upload" />
        <em>留空 = 只翻译已经是公网 http(s) 地址的视频。</em>
      </label>

      <label class="sat-field">
        <span>上传服务 token（可选）</span>
        <Input v-model="uploadToken" type="password" placeholder="留空则不带 Authorization" autocomplete="off" />
        <em>会作为 Authorization: Bearer &lt;token&gt; 发送。</em>
      </label>
    </section>

    <footer class="sat-footer">
      <Button variant="default" size="sm" type="button" @click="save">保存</Button>
      <span v-if="saved" class="sat-saved">已保存</span>
    </footer>
  </div>
</template>

<style scoped>
.sat-page {
  display: flex;
  flex-direction: column;
  gap: 18px;
  max-width: 620px;
}
.sat-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--ui-line-soft, #eef0f4);
}
.sat-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sat-head h3 {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  color: var(--ui-ink, #18202b);
}
.sat-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.7;
  color: var(--ui-ink-dim, #6b7280);
}
.sat-hint a {
  color: var(--ui-accent, #0891b2);
}
.sat-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  color: var(--ui-ink, #18202b);
}
.sat-field em {
  font-style: normal;
  font-size: 11px;
  color: var(--ui-ink-mute, #8c95a3);
}
.sat-footer {
  display: flex;
  align-items: center;
  gap: 10px;
}
.sat-saved {
  font-size: 11px;
  color: var(--ui-accent-hover, #0e7490);
}
</style>
