<script setup lang="ts">
/**
 * SkillsPage —— 技能页：已安装 / 可导入 / 按目录导入。
 *
 * 只换 UI 层：控件按名从 UI 目录取（useUiComponent，由主题插件登记），
 * 数据与调用仍走 agent 服务。
 * 行结构 = 左侧名称与说明、右侧动作（ShadcnSettingsRow 在同一张卡片里带分割线）。
 */
import { onMounted, ref } from 'vue'
import { useCanvasContextOrRender, useUiComponent } from '@plume-canvas/canvas-render'
import type { FeedbackService } from '@plume-canvas/canvas-render'
import { Trash2, Upload } from 'lucide-vue-next'
import { useAgent } from '../../plugin/useAgent.js'
import './settings.css'

const Button = useUiComponent('Button')
const Input = useUiComponent('Input')
const ShadcnSettingsRow = useUiComponent('settingsRow')
const ShadcnSettingsSection = useUiComponent('settingsSection')

const agent = useAgent()
const s = agent.state
const feedback = useCanvasContextOrRender().ctx.tryGet<FeedbackService>('feedback')
const dir = ref('')
const busy = ref(false)

onMounted(async () => {
  await agent.refresh()
  await agent.loadSkillCandidates()
  await agent.loadSharedSkills()
})

/** 把共享库里的一个技能挂到当前 Agent（只写指路文件，真实内容仍只有一份） */
async function linkSkill(name: string): Promise<void> {
  busy.value = true
  try {
    await agent.linkSkill(name)
  } catch (err) {
    s.error = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

/** 删除共享技能：会把它从所有 Agent 的引用里摘掉（有确认，防误删整包） */
async function removeShared(name: string): Promise<void> {
  const ok = await feedback?.confirm({
    title: '删除共享技能「' + name + '」？',
    description: '所有 Agent 里指向它的引用都会一起移除；共享库里的真实文件会被删掉。',
    confirmText: '删除',
    cancelText: '取消',
  })
  if (!ok) return
  busy.value = true
  try {
    await agent.removeSharedSkill(name)
  } catch (err) {
    s.error = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

async function importDir(): Promise<void> {
  const value = dir.value.trim()
  if (!value) return
  busy.value = true
  try {
    await agent.importSkill(value)
    dir.value = ''
    await agent.loadSkillCandidates()
  } catch (err) {
    s.error = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="ap ap-skills">
    <p v-if="s.error" class="ap-error">{{ s.error }}</p>

    <ShadcnSettingsSection title="已安装的技能">
      <ShadcnSettingsRow
        v-for="k in s.skills"
        :key="k.name"
        :label="k.name"
        :description="(k.sharedDir ? '共享库：' + k.sharedDir + ' · ' : '') + (k.description || '（无描述）')"
      >
        <Button variant="destructive" size="sm" type="button" :aria-label="'卸载 ' + k.name" @click="agent.removeSkill(k.name)">
          <Trash2 :size="13" aria-hidden="true" /> 卸载
        </Button>
      </ShadcnSettingsRow>
      <p v-if="!s.skills.length" class="ap-empty">还没有安装技能</p>
    </ShadcnSettingsSection>

    <!-- 共享技能库：真实文件只存一份，这里只把「指路目录」挂到当前 Agent -->
    <ShadcnSettingsSection
      title="共享技能库"
      description="真实文件只存一份在数据根的 skills/ 下；挂到某个 Agent 时只写一个指路文件，不复制内容。"
    >
      <ShadcnSettingsRow
        v-for="k in s.sharedSkills"
        :key="k.name"
        :label="k.name"
        :description="k.description || '（无描述）'"
      >
        <span v-if="s.skills.some((x) => x.name === k.name)" class="ap-tag">已挂载</span>
        <Button v-else variant="outline" size="sm" type="button" :disabled="busy" :aria-label="'挂到当前 Agent: ' + k.name" @click="linkSkill(k.name)">
          挂到当前 Agent
        </Button>
        <Button
          variant="destructive"
          size="sm"
          type="button"
          :disabled="busy"
          :aria-label="'删除共享技能 ' + k.name"
          @click="removeShared(k.name)"
        >
          删除
        </Button>
      </ShadcnSettingsRow>
      <p v-if="!s.sharedSkills.length" class="ap-empty">共享库还是空的：放入 .plume/skills/&lt;技能名&gt;/SKILL.md 后会出现在这里</p>
    </ShadcnSettingsSection>

    <ShadcnSettingsSection title="可导入的技能" description="扫描技能来源目录得到的候选">
      <ShadcnSettingsRow
        v-for="c in s.skillCandidates"
        :key="c.dir"
        :label="c.name"
        :description="c.description || '（无描述）'"
      >
        <span v-if="c.installed" class="ap-tag">已安装</span>
        <Button v-else variant="outline" size="sm" type="button" :aria-label="'导入 ' + c.name" @click="agent.importSkill(c.dir)">
          导入
        </Button>
      </ShadcnSettingsRow>
      <p v-if="!s.skillCandidates.length" class="ap-empty">来源目录里没有可用技能</p>
    </ShadcnSettingsSection>

    <ShadcnSettingsSection title="按目录导入">
      <form class="ap-form-stack ap-skill-form" @submit.prevent="importDir">
        <Input
          v-model="dir"
          aria-label="技能目录"
          placeholder="{技能来源目录}/<技能名>"
        />
        <div class="ap-form-actions">
          <Button type="submit" size="sm" :disabled="busy || !dir.trim()">
            <Upload :size="13" aria-hidden="true" /> {{ busy ? '导入中…' : '导入' }}
          </Button>
          <span class="ap-hint">填技能目录在来源目录下的绝对路径</span>
        </div>
      </form>
    </ShadcnSettingsSection>
  </div>
</template>

<style scoped>
.ap-skill-form { padding: 10px 0; }
.ap-form-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
</style>
