<script setup lang="ts">
/**
 * HomeView —— 项目页的「首页」（对标即梦首页的信息结构，但用 Plume 自己的视觉）。
 *
 * 这一页只做三件事，从上到下：
 *   1. 一句大标题 + 一个创作输入框：写一句话就能开始，回车直接建画布；
 *   2. 一排快捷入口：新建项目 / 新建图片 / 新建文本 / 打开素材库；
 *   3. 灵感案例墙：点哪张卡，就在「灵感案例」项目里建一张带内容的画布。
 *
 * 页面本身不直接调后端：建画布、跳路由都交给 ProjectsPage，
 * 这样「新建项目」这类动作只有一套实现，首页和项目页不会各说各话。
 */
import { computed, ref } from 'vue'
import {
  ArrowUp, ChevronRight, FolderPlus, Image as ImageIcon, LibraryBig, Sparkles, Type, Wand2,
} from 'lucide-vue-next'
import { useUiComponentOutside } from '../../composables/ui'
import HomeCaseCover from './HomeCaseCover.vue'
import { HOME_CASES, type HomeCase } from './homeCases'

const Button = useUiComponentOutside('Button')

const props = defineProps<{
  /** 最近有没有画布：没有时案例墙换成空态提示 */
  busy?: boolean
}>()

const emit = defineEmits<{
  /** 用一句话开始创作 */
  create: [prompt: string]
  /** 新建项目（项目页已有实现） */
  newProject: []
  /** 新建一张空画布 */
  newCanvas: []
  /** 打开素材库 */
  openLibrary: []
  /** 打开某个案例 */
  openCase: [item: HomeCase]
}>()

const prompt = ref('')
const activeTag = ref('全部')

const TAGS = ['全部', '图片', '视频', '设计', '音频']

/** 标签过滤：案例的 kind 与标签第一段对应（「图片 · 海报」→ 图片） */
const shownCases = computed(() =>
  activeTag.value === '全部'
    ? HOME_CASES
    : HOME_CASES.filter((c) => c.tag.startsWith(activeTag.value)),
)

function submit(): void {
  const text = prompt.value.trim()
  if (!text || props.busy) return
  emit('create', text)
  prompt.value = ''
}

/** 回车提交、Shift+回车换行：输入框是多行框，需要自己判 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    submit()
  }
}
</script>

<template>
  <div class="home-view">
    <!-- ① 标题 + 创作输入框 -->
    <section class="home-hero">
      <p class="home-eyebrow">
        <Sparkles :size="13" class="home-eyebrow-icon" />
        画布式 AI 创作
      </p>
      <h1 class="home-title">今天想创作点什么？</h1>
      <p class="home-subtitle">写一句话，或者挑一个案例，从一张能继续修改的画布开始。</p>

      <form class="home-composer" @submit.prevent="submit">
        <label class="home-composer-box">
          <textarea
            v-model="prompt"
            class="home-composer-input"
            rows="2"
            placeholder="例如：一张秋天的电影海报，暖色逆光、胶片颗粒……"
            aria-label="描述你想创作的内容"
            @keydown="onKeydown"
          ></textarea>
          <span class="home-composer-foot">
            <span class="home-composer-hint">Enter 开始 · Shift + Enter 换行</span>
            <Button
              type="submit"
              size="icon"
              class="home-send"
              :disabled="!prompt.trim() || busy"
              :aria-label="busy ? '正在创建' : '开始创作'"
            >
              <ArrowUp :size="18" />
            </Button>
          </span>
        </label>
      </form>

      <!-- ② 快捷入口 -->
      <div class="home-quick">
        <button type="button" class="home-quick-item" @click="emit('newProject')">
          <span class="home-quick-icon"><FolderPlus :size="16" /></span>
          <span class="home-quick-text"><strong>新建项目</strong><small>从头开始</small></span>
        </button>
        <button type="button" class="home-quick-item" @click="emit('newCanvas')">
          <span class="home-quick-icon"><ImageIcon :size="16" /></span>
          <span class="home-quick-text"><strong>空白画布</strong><small>自由搭流程</small></span>
        </button>
        <button type="button" class="home-quick-item" @click="emit('create', '把这段文字拆成三张配图的分镜：清晨骑车出门，傍晚回到家，夜里整理照片。')">
          <span class="home-quick-icon"><Type :size="16" /></span>
          <span class="home-quick-text"><strong>文字变分镜</strong><small>先写故事</small></span>
        </button>
        <button type="button" class="home-quick-item" @click="emit('openLibrary')">
          <span class="home-quick-icon"><LibraryBig :size="16" /></span>
          <span class="home-quick-text"><strong>素材库</strong><small>风格与特效</small></span>
        </button>
      </div>
    </section>

    <!-- ③ 灵感案例墙 -->
    <section class="home-cases">
      <header class="home-cases-head">
        <div>
          <h2 class="home-cases-title">灵感案例</h2>
          <p class="home-cases-desc">每个案例都会打开一张带提示词和示例图的画布，直接改就能用。</p>
        </div>
        <div class="home-tags" role="tablist" aria-label="案例分类">
          <button
            v-for="tag in TAGS"
            :key="tag"
            type="button"
            role="tab"
            class="home-tag"
            :class="tag === activeTag ? 'is-active' : ''"
            :aria-selected="tag === activeTag"
            @click="activeTag = tag"
          >
            {{ tag }}
          </button>
        </div>
      </header>

      <div class="home-case-grid">
        <button
          v-for="item in shownCases"
          :key="item.id"
          type="button"
          class="home-case"
          :aria-label="'打开案例：' + item.title"
          @click="emit('openCase', item)"
        >
          <span class="home-case-cover">
            <HomeCaseCover :kind="item.kind" />
            <span class="home-case-open">
              打开案例 <ChevronRight :size="13" />
            </span>
          </span>
          <span class="home-case-body">
            <span class="home-case-tag"><Wand2 :size="11" /> {{ item.tag }}</span>
            <strong class="home-case-title">{{ item.title }}</strong>
            <span class="home-case-desc">{{ item.desc }}</span>
          </span>
        </button>
      </div>

      <p v-if="shownCases.length === 0" class="home-cases-empty">这一类还没有案例，换一个分类看看。</p>

      <p class="home-cases-foot">
        案例里的提示词只是起点，打开后可以接上自己的图片、视频，或者交给 Agent 继续改。
      </p>
    </section>
  </div>
</template>

<style scoped>
/* ===== 整页：内容居中、留白足够，窄屏自然收窄 ===== */
.home-view {
  max-width: 1180px;
  margin: 0 auto;
  padding: 28px 0 56px;
}

/* ===== ① 标题区 ===== */
.home-hero { text-align: center; padding: 12px 0 8px; }
.home-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 12px;
  border-radius: var(--radius-pill, 999px);
  background: var(--ui-accent-soft, rgba(8, 145, 178, 0.12));
  color: var(--ui-accent, #0891b2);
  font-size: 12px;
  font-weight: 600;
}
.home-eyebrow-icon { flex: none; }
.home-title {
  margin: 18px 0 0;
  font-size: clamp(26px, 3.4vw, 40px);
  line-height: 1.25;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.home-subtitle {
  margin: 10px auto 0;
  max-width: 520px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ui-ink-dim, #6b7280);
}

/* 输入框：大一点、圆一点，像一个真的创作入口 */
.home-composer { max-width: 760px; margin: 24px auto 0; }
.home-composer-box {
  display: block;
  padding: 14px 14px 10px 18px;
  border: 1px solid var(--ui-line, #e2e5ea);
  border-radius: 20px;
  background: var(--ui-panel, #fff);
  box-shadow: var(--ui-shadow-e1, 0 2px 10px rgb(0 0 0 / 0.04));
  transition: border-color var(--dur-hover, 0.18s) ease, box-shadow var(--dur-hover, 0.18s) ease;
  text-align: left;
}
.home-composer-box:focus-within {
  border-color: var(--ui-accent-line, rgba(8, 145, 178, 0.28));
  box-shadow: 0 0 0 3px var(--ui-accent-soft, rgba(8, 145, 178, 0.12));
}
.home-composer-input {
  display: block;
  width: 100%;
  min-height: 58px;
  resize: none;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--ui-ink, #18202b);
  font: inherit;
  font-size: 14px;
  line-height: 1.65;
}
.home-composer-input::placeholder { color: var(--ui-ink-mute, #8c95a3); }
.home-composer-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.home-composer-hint { font-size: 11px; color: var(--ui-ink-mute, #8c95a3); }
.home-send { border-radius: 50% !important; }

/* ===== ② 快捷入口：四张小卡，窄屏两列 ===== */
.home-quick {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  max-width: 760px;
  margin: 16px auto 0;
}
.home-quick-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--ui-line, #e2e5ea);
  border-radius: 14px;
  background: var(--ui-panel, #fff);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color var(--dur-hover, 0.18s) ease, background var(--dur-hover, 0.18s) ease,
    transform var(--dur-hover, 0.18s) ease;
}
.home-quick-item:hover {
  border-color: var(--ui-accent-line, rgba(8, 145, 178, 0.28));
  background: var(--ui-hover-soft, rgba(0, 0, 0, 0.035));
  transform: translateY(-1px);
}
.home-quick-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 10px;
  background: var(--ui-accent-soft, rgba(8, 145, 178, 0.12));
  color: var(--ui-accent, #0891b2);
}
.home-quick-text { display: flex; flex-direction: column; min-width: 0; line-height: 1.35; }
.home-quick-text strong { font-size: 13px; font-weight: 600; }
.home-quick-text small { font-size: 11px; color: var(--ui-ink-mute, #8c95a3); }

/* ===== ③ 案例墙 ===== */
.home-cases { margin-top: 44px; }
.home-cases-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.home-cases-title { margin: 0; font-size: 18px; font-weight: 650; line-height: 1.3; }
.home-cases-desc { margin: 6px 0 0; font-size: 12px; line-height: 1.6; color: var(--ui-ink-dim, #6b7280); }
.home-tags { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.home-tag {
  height: 28px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: var(--radius-pill, 999px);
  background: var(--ui-veil, rgba(0, 0, 0, 0.04));
  color: var(--ui-ink-dim, #6b7280);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: background var(--dur-hover, 0.18s) ease, color var(--dur-hover, 0.18s) ease;
}
.home-tag:hover { background: var(--ui-hover, rgba(0, 0, 0, 0.06)); color: var(--ui-ink, #18202b); }
.home-tag.is-active { background: var(--ui-ink, #18202b); color: var(--ui-panel, #fff); }

.home-case-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr));
  gap: 16px;
}
.home-case {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--ui-line, #e2e5ea);
  border-radius: 16px;
  background: var(--ui-panel, #fff);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color var(--dur-hover, 0.18s) ease, box-shadow var(--dur-hover, 0.18s) ease,
    transform var(--dur-hover, 0.18s) ease;
}
.home-case:hover {
  border-color: var(--ui-accent-line, rgba(8, 145, 178, 0.28));
  box-shadow: var(--ui-shadow-e2, 0 20px 40px rgb(0 0 0 / 0.08));
  transform: translateY(-2px);
}
.home-case-cover {
  position: relative;
  display: block;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  background: var(--ui-thumb-soft, #f2f4f7);
}
.home-case-cover :deep(svg) { transition: transform 0.35s cubic-bezier(0.2, 0.7, 0.3, 1); }
.home-case:hover .home-case-cover :deep(svg) { transform: scale(1.04); }
.home-case-open {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--radius-pill, 999px);
  background: var(--ui-overlay-solid, #fff);
  color: var(--ui-ink, #18202b);
  font-size: 11px;
  font-weight: 600;
  opacity: 0;
  transform: translateY(4px);
  transition: opacity var(--dur-hover, 0.18s) ease, transform var(--dur-hover, 0.18s) ease;
}
.home-case:hover .home-case-open { opacity: 1; transform: translateY(0); }
.home-case-body { display: flex; flex-direction: column; gap: 4px; padding: 12px 14px 14px; }
.home-case-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  align-self: flex-start;
  font-size: 11px;
  color: var(--ui-accent, #0891b2);
}
.home-case-title { font-size: 14px; font-weight: 600; line-height: 1.4; }
.home-case-desc { font-size: 12px; line-height: 1.6; color: var(--ui-ink-dim, #6b7280); }
.home-cases-empty { padding: 28px 0; text-align: center; font-size: 12px; color: var(--ui-ink-mute, #8c95a3); }
.home-cases-foot {
  margin: 18px 0 0;
  text-align: center;
  font-size: 11px;
  color: var(--ui-ink-mute, #8c95a3);
}

/* ===== 窄屏：快捷入口两列，标题缩一点 ===== */
@media (max-width: 760px) {
  .home-view { padding: 16px 0 36px; }
  .home-quick { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .home-case-grid { grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr)); gap: 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .home-quick-item,
  .home-case,
  .home-case-cover :deep(svg) { transition: none !important; }
}
</style>
