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
const registryUrl = ref('')
const busy = ref(false)

onMounted(async () => {
  await agent.refresh()
  await agent.loadSkillCandidates()
  await agent.loadSharedSkills()
  await Promise.all([
    agent.loadSkillRegistry(),
    agent.loadSkillStatus(),
    agent.loadSkillBootstrap(),
    agent.loadSkillRefs(),
  ])
  registryUrl.value = s.skillRegistry?.url ?? ''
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

/** 装一个清单里的技能（按 key；失败原因直接显示在行里） */
async function installKey(key: string): Promise<void> {
  busy.value = true
  try {
    await agent.installSkillRef({ key })
  } catch (err) {
    s.error = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

/** 刷新远程清单 */
async function refreshRegistry(): Promise<void> {
  busy.value = true
  try {
    await agent.refreshSkillRegistry()
    registryUrl.value = s.skillRegistry?.url ?? registryUrl.value
  } catch (err) {
    s.error = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

/** 保存清单地址，保存成功后服务端会立即刷新一次 */
async function saveRegistryUrl(): Promise<void> {
  busy.value = true
  try {
    await agent.saveSkillRegistryUrl(registryUrl.value.trim())
    registryUrl.value = s.skillRegistry?.url ?? registryUrl.value.trim()
  } catch (err) {
    s.error = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

/** 删一条启动任务（只影响任务本身，已装的文件不动） */
async function removeBootstrap(id: string, owner: string): Promise<void> {
  busy.value = true
  try {
    await agent.removeSkillBootstrap(id, owner)
  } catch (err) {
    s.error = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

/** 重跑一条启动任务：装完会挂到当前 Agent，失败原因会留在任务上 */
async function runBootstrap(id: string, owner: string): Promise<void> {
  busy.value = true
  try {
    await agent.runSkillBootstrap(id, owner)
  } catch (err) {
    s.error = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

/** 时间戳 → 人看的短文案 */
function timeText(ms: number | null | undefined): string {
  if (!ms) return '还没检查过'
  return new Date(ms).toLocaleString()
}
</script>

<template>
  <div class="ap ap-skills">
    <p v-if="s.error" class="ap-error">{{ s.error }}</p>

    <!-- 技能清单：来源 / 上次检查 / 刷新。计划里的第 1 块 -->
    <ShadcnSettingsSection
      title="技能清单"
      description="作者清单里的技能按 key 安装；远程拉不到时继续用上次缓存，不阻塞启动。"
    >
      <ShadcnSettingsRow
        label="清单来源"
        :description="s.skillRegistry?.url ? s.skillRegistry.url : '未配置远程清单，只用内置技能'"
      >
        <span class="ap-tag">{{ s.skillRegistry?.count ?? 0 }} 条</span>
        <span class="ap-tag">{{ s.skillRegistry?.fromCache ? '使用缓存' : '已是最新' }}</span>
        <span class="ap-tag">{{ timeText(s.skillRegistry?.checkedAt) }}</span>
      </ShadcnSettingsRow>
      <div class="ap-registry-form">
        <Input
          v-model="registryUrl"
          aria-label="技能清单地址"
          placeholder="https://example.com/skills-registry.json"
        />
        <Button variant="outline" size="sm" type="button" :disabled="busy" @click="saveRegistryUrl">
          保存并刷新
        </Button>
        <Button variant="outline" size="sm" type="button" :disabled="busy" @click="refreshRegistry">
          刷新
        </Button>
      </div>
      <p v-if="s.skillRegistry?.error" class="ap-hint">上次刷新失败：{{ s.skillRegistry.error }}</p>
    </ShadcnSettingsSection>

    <!-- 内置 / 启动任务：插件注册的与 Agent 种子。计划里的第 2 块 -->
    <ShadcnSettingsSection
      title="启动任务"
      description="插件注册的启动任务和 Agent 自带种子。装过的会跳过；删掉任务不会删已装的文件。"
    >
      <ShadcnSettingsRow
        v-for="t in s.skillBootstrap"
        :key="t.owner + '/' + t.id"
        :label="t.id"
        :description="
          '来源：' + t.owner +
          ' · ' + (t.optional === false ? '失败会拦启动' : '失败不拦启动') +
          (t.lastState === 'ready'
            ? ' · 已装'
            : t.lastState === 'failed'
              ? ' · 失败：' + (t.lastError || '未知原因')
              : ' · 还没运行') +
          (t.lastAttemptAt ? ' · ' + timeText(t.lastAttemptAt) : '')
        "
      >
        <Button
          variant="outline"
          size="sm"
          type="button"
          :disabled="busy"
          :aria-label="'重跑启动任务 ' + t.id"
          @click="runBootstrap(t.id, t.owner)"
        >
          {{ t.lastState === 'failed' ? '重试' : '立即安装' }}
        </Button>
        <Button
          variant="destructive"
          size="sm"
          type="button"
          :disabled="busy"
          :aria-label="'删除启动任务 ' + t.id"
          @click="removeBootstrap(t.id, t.owner)"
        >
          删除任务
        </Button>
      </ShadcnSettingsRow>
      <p v-if="!s.skillBootstrap.length" class="ap-empty">还没有启动任务</p>
    </ShadcnSettingsSection>

    <!-- 全部技能状态：已装 + 清单里没装的。计划里的第 4 块（保留现有列表并补状态） -->
    <ShadcnSettingsSection title="技能状态" description="已装的显示来源与目录；清单里没装的可以直接装。">
      <ShadcnSettingsRow
        v-for="k in s.skillStatus"
        :key="k.key"
        :label="k.key"
        :description="
          (k.title ? k.title + ' · ' : '') +
          (k.description || '（无描述）') +
          (k.error ? ' · 失败：' + k.error : '')
        "
      >
        <span v-if="k.state === 'ready'" class="ap-tag">已装{{ k.source ? ' · ' + k.source : '' }}</span>
        <Button
          v-else
          variant="outline"
          size="sm"
          type="button"
          :disabled="busy"
          :aria-label="'安装技能 ' + k.key"
          @click="installKey(k.key)"
        >
          {{ k.state === 'failed' ? '重试' : '安装' }}
        </Button>
      </ShadcnSettingsRow>
      <p v-if="!s.skillStatus.length" class="ap-empty">清单里还没有技能</p>
    </ShadcnSettingsSection>

    <!-- Provider 引用：按平台 / 模型分组。计划里的第 3 块 -->
    <ShadcnSettingsSection
      title="Provider 引用的技能"
      description="模型声明了哪些技能、装没装。Agent 只会在真正用到这个模型时才安装。"
    >
      <ShadcnSettingsRow
        v-for="r in s.skillRefs"
        :key="r.actionId"
        :label="r.actionTitle"
        :description="r.providerTitle + ' · ' + r.actionId"
      >
        <span
          v-for="x in r.refs"
          :key="(x.key || 'ref') + JSON.stringify(x.ref)"
          class="ap-tag"
        >
          {{ x.key || '外部引用' }}{{ x.installed ? ' ✓' : '' }}
        </span>
      </ShadcnSettingsRow>
      <p v-if="!s.skillRefs.length" class="ap-empty">还没有模型引用技能</p>
    </ShadcnSettingsSection>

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
.ap-registry-form { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 0; }
.ap-registry-form :deep(input) { min-width: 220px; flex: 1; }
</style>
