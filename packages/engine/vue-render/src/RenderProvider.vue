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
import BootGlow from './components/BootGlow.vue'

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
      await shutdownResult(result)
      return
    }
    boot.value = result
    ready.value = true
  } catch (e) {
    if (disposed) return
    clearPhaseTimer()
    error.value = e instanceof Error ? e : new Error(String(e))
  }
})

onUnmounted(() => {
  disposed = true
  clearPhaseTimer()
  const value = boot.value
  if (!value) return
  boot.value = null
  ready.value = false
  void shutdownResult(value)
})

/** 统一关闭：优先 dispose；没有 dispose 时兜底 ctx.stop()；dispose 抛错/拒绝也不留未处理异常 */
function reportShutdownError(err: unknown): void {
  console.warn('[RenderProvider] 关闭失败', err)
}

function stopContext(result: RenderBootstrapResult): void {
  try {
    ;(result.ctx as ContextWithSlots & { stop?: () => void }).stop?.()
  } catch (err) {
    reportShutdownError(err)
  }
}

async function shutdownResult(result: RenderBootstrapResult): Promise<void> {
  if (typeof result.dispose !== 'function') {
    stopContext(result)
    return
  }
  try {
    await result.dispose()
  } catch (err) {
    reportShutdownError(err)
    // dispose 失败时兜底 stop，别让插件定时器/订阅泄漏
    stopContext(result)
  }
}

const statusText = computed(() => (error.value ? props.errorPrefix + '：' + error.value.message : props.loadingText))

/**
 * 启动阶段的说明文案（用户 2026-12-03：线上启动只有一句「正在启动应用…」，看起来像卡死）。
 *
 * 时间轴不代表真实进度（各阶段耗时随网络和机器差异很大），它的作用是让等待有动静：
 * 前几秒逐步列出启动步骤，10 秒后提示「首次启动要下载插件，可能久一点」，30 秒后仍没起来
 * 才显示慢启动提示。真正失败仍由 error 态接管，这里不猜错误。
 */
const bootPhase = ref(0)
let phaseTimer: ReturnType<typeof setInterval> | null = setInterval(() => {
  bootPhase.value += 1
}, 1200)
function clearPhaseTimer(): void {
  if (phaseTimer === null) return
  clearInterval(phaseTimer)
  phaseTimer = null
}

const BOOT_STEPS = ['准备运行环境', '加载内核与插件', '恢复画布数据', '准备界面']
const bootStep = computed(() => BOOT_STEPS[Math.min(bootPhase.value, BOOT_STEPS.length - 1)])
const bootHint = computed(() => {
  if (bootPhase.value >= 25) return '首次启动或网络较慢时会久一点，请稍等；一直停在这里可以刷新重试。'
  if (bootPhase.value >= 9) return '首次启动要从 npm 下载画布界面与插件，通常需要几十秒。'
  // 前几秒只在下方写当前阶段（「墨光呼吸」本身不放一堆字）
  return bootStep.value
})
/* 启动完成或失败后把计时器停掉，避免后台空转 */
watch(ready, (value) => { if (value) clearPhaseTimer() })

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
      <!--
        启动画面（用户 2026-12-04 选定「墨光呼吸」）：与「正在打开画布」共用同一个组件，
        用户从首页点进画布时不会看到两套皮肤。阶段文案降级成下方一行小字。
      -->
      <BootGlow v-if="!error" :message="props.loadingText" :hint="bootHint" />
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
  font: 13px system-ui, -apple-system, 'Segoe UI', sans-serif;
  color: var(--ui-ink-dim, #9aa4b2);
  background: var(--ui-canvas-bg, #f5f6f8);
}

.render-provider-status.is-error {
  padding: 24px;
  color: var(--ui-danger, #dc2626);
}

.boot-error {
  max-width: 480px;
  font-size: 13px;
  line-height: 1.7;
  text-align: center;
}
</style>
