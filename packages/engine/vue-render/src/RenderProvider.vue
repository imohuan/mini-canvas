<script setup lang="ts">
/**
 * RenderProvider —— 唯一的外壳 Provider（住在 vue-render，不属于具体渲染器）。
 *
 * 它只做三件事：
 * 1. 调一次 `bootstrap()`（由入口注入：建内核 Context、装应用级与画布级插件）；
 * 2. 把外壳上下文 `shell` 与渲染上下文令牌 provide 给整棵树；
 * 3. 卸载时调 `bootstrap` 返回的 dispose，或兜底 `ctx.stop()`。
 *
 * 它**不认识** doc / node / edge / viewport：画布服务由 bootstrap 在进入画布时
 * 装进同一份 Context；项目页没有这些服务也没关系（依赖方停在 PENDING）。
 *
 * 启动顺序：`bootstrap()` 完成前只渲染 loading 与错误态，子组件不会提前拿到 ctx。
 */
import { computed, onMounted, onUnmounted, provide, ref, shallowRef, watch } from 'vue'
import type { ContextWithSlots } from './context'
import { CANVAS_CONTEXT_KEY } from './context'
import { RENDER_SHELL_KEY, type RenderBootstrapResult, type RenderSession, type RenderShell } from './shell'

const props = withDefaults(
  defineProps<{
    /** 启动函数：建 Context、登记插件、start()；返回 ctx / appBase / dispose */
    bootstrap: () => Promise<RenderBootstrapResult>
    /** 加载中文案 */
    loadingText?: string
    /** 错误前缀文案 */
    errorPrefix?: string
  }>(),
  { loadingText: '正在启动应用…', errorPrefix: '应用启动失败' },
)

const ready = ref(false)
const error = ref<Error | null>(null)
const boot = shallowRef<RenderBootstrapResult | null>(null)
/** 当前会话宿主；项目页为 undefined。 */
const sessionHost = shallowRef<unknown>(undefined)
const session = shallowRef<RenderSession | undefined>(undefined)
let disposed = false

const shell: RenderShell = {
  get ctx() {
    return mustBoot().ctx
  },
  get appBase() {
    return mustBoot().appBase
  },
  sessionHost,
  setSession(next) {
    session.value = next
    sessionHost.value = next?.host
  },
}

/**
 * 渲染上下文：ctx 恒在；host/api/manager 只在会话内存在。
 * 项目页访问它们会给出明确错误，而不是静默返回 undefined。
 */
const context = {
  get ctx() {
    return mustBoot().ctx
  },
  get host(): never {
    return mustSession('host') as never
  },
  get api(): never {
    return mustSession('api') as never
  },
  get manager(): never {
    return mustSession('manager') as never
  },
}

provide(RENDER_SHELL_KEY, shell)
provide(CANVAS_CONTEXT_KEY, context)

function mustBoot(): RenderBootstrapResult {
  if (!boot.value) throw new Error('[RenderProvider] 上下文尚未就绪')
  return boot.value
}

function mustSession(key: 'host' | 'api' | 'manager'): unknown {
  const value = session.value?.[key]
  if (!value) {
    throw new Error('[RenderProvider] 当前不在会话内：' + key + ' 只在进入渲染会话后存在。')
  }
  return value
}

onMounted(async () => {
  try {
    const result = await props.bootstrap()
    if (disposed) {
      try {
        await result.dispose?.()
      } finally {
        if (!result.dispose) (result.ctx as ContextWithSlots & { stop?: () => void }).stop?.()
      }
      return
    }
    boot.value = result
    ready.value = true
  } catch (e) {
    if (disposed) return
    error.value = e instanceof Error ? e : new Error(String(e))
  }
})

onUnmounted(() => {
  disposed = true
  const value = boot.value
  if (!value) return
  boot.value = null
  ready.value = false
  void value.dispose?.()
})

const statusText = computed(() => (error.value ? props.errorPrefix + '：' + error.value.message : props.loadingText))

/**
 * 启动阶段的说明文案（用户 2026-12-03：线上启动只有一句「正在启动应用…」，看起来像卡死）。
 *
 * 时间轴不代表真实进度（各阶段耗时随网络和机器差异很大），它的作用是让等待有动静：
 * 前几秒逐步列出启动步骤，10 秒后提示「首次启动要下载插件，可能久一点」，30 秒后仍没起来
 * 才显示慢启动提示。真正失败仍由 error 态接管，这里不猜错误。
 */
const bootPhase = ref(0)
const phaseTimer = setInterval(() => {
  bootPhase.value += 1
}, 1200)
onUnmounted(() => clearInterval(phaseTimer))

const BOOT_STEPS = ['准备运行环境', '加载内核与插件', '恢复画布数据', '准备界面']
const bootStep = computed(() => BOOT_STEPS[Math.min(bootPhase.value, BOOT_STEPS.length - 1)])
const bootHint = computed(() => {
  if (bootPhase.value >= 25) return '首次启动或网络较慢时会久一点，请稍等；一直停在这里可以刷新重试。'
  if (bootPhase.value >= 9) return '首次启动要从 npm 下载画布界面与插件，通常需要几十秒。'
  return '正在准备画布，很快就好。'
})
/* 启动完成后把计时器停掉，避免后台空转 */
watch(ready, (value) => { if (value) clearInterval(phaseTimer) })

defineExpose({
  get ctx() {
    return boot.value?.ctx
  },
  get appBase() {
    return boot.value?.appBase
  },
})
</script>

<template>
  <div class="render-provider-root">
    <slot v-if="ready" />
    <div v-else class="render-provider-status" :class="{ 'is-error': !!error }">
      <div v-if="!error" class="boot-card" role="status" aria-live="polite">
        <div class="boot-mark" aria-hidden="true">
          <span class="boot-logo">P</span>
          <span class="boot-ring" />
        </div>
        <div class="boot-title">{{ props.loadingText }}</div>
        <div class="boot-step">
          <span class="boot-dots" aria-hidden="true"><i /><i /><i /></span>
          {{ bootStep }}
        </div>
        <div class="boot-track" aria-hidden="true"><span class="boot-track-fill" /></div>
        <div class="boot-hint">{{ bootHint }}</div>
      </div>
      <div v-else class="boot-error">{{ statusText }}</div>
    </div>
  </div>
</template>

<style scoped>
.render-provider-root {
  display: contents;
}

.render-provider-status {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 100vh;
  padding: 24px;
  font: 13px system-ui, -apple-system, 'Segoe UI', sans-serif;
  color: var(--ui-ink-dim, #9aa4b2);
  background: var(--ui-canvas-bg, #f5f6f8);
}

.render-provider-status.is-error {
  color: var(--ui-danger, #dc2626);
}

/* 启动卡：品牌标记 + 阶段文案 + 不确定进度条；纯 CSS，不依赖任何插件 */
.boot-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  width: min(360px, 100%);
  padding: 28px 24px 22px;
  border: 1px solid var(--ui-line, rgba(255, 255, 255, 0.08));
  border-radius: 16px;
  background: var(--ui-panel, rgba(255, 255, 255, 0.03));
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.18);
}

.boot-mark {
  position: relative;
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  margin-bottom: 4px;
}

.boot-logo {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 11px;
  background: var(--ui-accent, #0891b2);
  color: var(--ui-accent-ink, #fff);
  font-size: 18px;
  font-weight: 700;
}

/* 一圈缓慢旋转的环，让“在动”这件事一眼可见 */
.boot-ring {
  position: absolute;
  inset: 0;
  border: 2px solid transparent;
  border-top-color: var(--ui-accent, #0891b2);
  border-radius: 50%;
  opacity: 0.7;
  animation: boot-spin 1.1s linear infinite;
}

.boot-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--ui-ink, #f7f7f7);
}

.boot-step {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}

.boot-dots {
  display: inline-flex;
  gap: 3px;
}

.boot-dots i {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
  animation: boot-pulse 1.2s ease-in-out infinite;
}

.boot-dots i:nth-child(2) { animation-delay: 0.15s; }
.boot-dots i:nth-child(3) { animation-delay: 0.3s; }

.boot-track {
  position: relative;
  width: 100%;
  height: 3px;
  margin-top: 2px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--ui-hover-soft, rgba(255, 255, 255, 0.08));
}

.boot-track-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 40%;
  border-radius: 999px;
  background: var(--ui-accent, #0891b2);
  animation: boot-slide 1.6s ease-in-out infinite;
}

.boot-hint {
  max-width: 280px;
  font-size: 11.5px;
  line-height: 1.6;
  text-align: center;
  color: var(--ui-ink-mute, #7c8595);
}

.boot-error {
  max-width: 480px;
  font-size: 13px;
  line-height: 1.7;
  text-align: center;
}

@keyframes boot-spin {
  to { transform: rotate(360deg); }
}

@keyframes boot-pulse {
  0%, 100% { opacity: 0.25; transform: translateY(0); }
  50% { opacity: 1; transform: translateY(-2px); }
}

@keyframes boot-slide {
  0% { left: -40%; }
  100% { left: 100%; }
}

/* 尊重系统的「减少动态效果」：只保留静态文案与进度条 */
@media (prefers-reduced-motion: reduce) {
  .boot-ring,
  .boot-dots i,
  .boot-track-fill {
    animation: none;
  }
}
</style>
