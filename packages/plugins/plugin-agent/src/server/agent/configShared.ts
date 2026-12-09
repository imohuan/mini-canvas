/**
 * AgentConfigBase —— 配置面里与模型、MCP 无关的共享实现。
 *
 * 提示词 / 模板体检 / 运行上下文 / 技能这些方法原样搬到这里；
 * AgentConfigService 继承它，外部 import 路径与调用方式不变。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  ensureDataRootLayout,
  loadAgentState,
  systemConfigPath,
  agentStateDir as sdkAgentStateDir,
  skillsDir as sdkSkillsDir,
  agentsMdPath as sdkAgentsMdPath,
  installSkill,
  listInstalledSkills,
  parseSkillFrontmatter,
  removeSkill,
  defaultSystemConfig,
} from '@prismshadow/penguin-core'
import {
  AGENT_ID,
  AGENT_PROJECT_ID,
  agentAgentsPath,
  agentRoot,
  agentSkillSources,
  sharedSkillsDir,
} from './agentPaths.js'
import { isSafeAgentId } from './profiles.js'
import type { AgentKvPort, AgentPromptSectionView, AgentSkillLibraryPort } from '../ports.js'
import {
  agentContextPlaceholders,
  agentContextInfo,
  buildRuntimeContext,
  expandAgentContext,
  type AgentContextInfo,
  type AgentRuntimeContext,
} from './runtimeContext.js'
import type { AgentSkillCandidate, AgentSkillView, PromptPreset } from './configTypes.js'
import { AGENT_PROMPTS_KEY, AGENT_PROMPTS_KV_TYPE, DEFAULT_PROMPTS, normalizePrompts } from './configTypes.js'
import {
  acquireQueue,
  loadSystemConfig,
  templateMissing,
  walk,
  writeSystemConfig,
} from './configTools.js'
import { createDirectoryLink } from './directoryLink.js'

/**
 * 共享技能名必须是**单个普通目录名**。
 *
 * 旧校验 `/^[A-Za-z0-9_.-]+$/` 放过了 `.` 和 `..`；`removeSharedSkill('..')`
 * 会解析到数据根并递归删除。这里和安装器的白名单对齐，并额外挡住点开头、
 * 连续点、尾点、原型键名与 Windows 设备名。
 */
export function isSafeSharedSkillName(name: string): boolean {
  if (name.length < 1 || name.length > 64) return false
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return false
  if (name.includes('..') || name.endsWith('.')) return false
  if (name === '__proto__' || name === 'constructor' || name === 'prototype') return false
  return !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)
}

/** 解析共享技能目录，并再按 path.relative 做一次边界检查。 */
function sharedSkillPathOf(dataRoot: string, name: string): string {
  if (!isSafeSharedSkillName(name)) throw new Error('技能名不合法：' + name)
  const root = path.resolve(sharedSkillsDir(dataRoot))
  const target = path.resolve(root, name)
  const rel = path.relative(root, target)
  if (!rel || rel !== name || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('技能名不合法：' + name)
  }
  return target
}

export class AgentConfigBase {
  /**
   * 共享技能名 → Agent 技能目录名。
   *
   * SDK 的 skill_name 只允许字母 / 数字 / `_` / `-`（`seedance-2.0` 里的点会让 installSkill 直接抛错）。
   * 共享库保留用户看得懂的原名（`.plume/skills/seedance-2.0`），挂到 Agent 时把不合法字符换成 `_`，
   * 再在这个名字上创建真正的目录联接 / 软链接。共享库仍是唯一真实副本。
   */
  private static linkIdOf(sharedName: string): string {
    return sharedName.replace(/[^A-Za-z0-9_-]/g, '_')
  }

  /**
   * 当前配置作用于哪个 Agent 目录。
   *
   * 为什么是一个可切换字段而不是常量：设置页要在多个 Agent 之间切换；
   * 每切一次，技能 / MCP / 提示词 / 模板读写都应落到那一个 agent_state 下。
   * 模型表不在这里 —— 它按 Project 共享（见 config.ts）。
   */
  private agentId: string = AGENT_ID

  /** 切换当前 Agent（调用方负责做合法性校验） */
  setAgentId(agentId: string): void {
    if (agentId === this.agentId) return
    this.agentId = agentId
    // 初始化状态跟着 Agent 走：不同 Agent 的 system_config 是不同文件
    this.initPromise = undefined
  }

  getAgentId(): string {
    return this.agentId
  }

  /**
   * 当前 Agent 的配置根（`.../agents/<agentId>`）。引导 / Trace 等按 Agent 分家的数据要用它。
   *
   * 返回 SDK 口径的 root + agentId，调用方别再自己拼 `agents/<id>` —— 路径规则只留一份。
   */
  sdkAgent(): { root: string; projectId: string; agentId: string } {
    return { root: this.sdkRoot, projectId: AGENT_PROJECT_ID, agentId: this.agentId }
  }

  /** Agent 的系统提示词（agent_state/AGENTS.md） */
  async systemPrompt(): Promise<string> {
    await this.ensureInit()
    try {
      const raw = await fs.readFile(sdkAgentsMdPath(this.sdkRoot, AGENT_PROJECT_ID, this.agentId), 'utf8')
      // **返回原文**（不展开自定义占位符）：这个值会被界面拿去做「读 → 改 → 写回」的
      // 往返编辑，展开一次就把记号冻成了当时的值 —— 端口一换、画布一挪，用户写的模板
      // 就永远停在旧地址上，而他根本没改过。
      // 展开后的样子走 contextInfo().placeholders 给界面显示，两件事分开。
      return raw
    } catch {
      return ''
    }
  }

  /**
   * 写入系统提示词（空串也允许 —— 那就是「没有额外指令」）。
   *
   * 这里**不展开**本站变量：用户随时会回来改一行，展开一次就把记号冻成当时的值。
   */
  async setSystemPrompt(text: string): Promise<void> {
    await this.ensureInit()
    // 与「建会话时临时替换 AGENTS.md」排同一条队：否则一次保存可能落在
    // withSystemPrompt 的「读旧值 → 还原」中间，用户刚写的提示词会被旧值盖回去。
    const release = await this.acquirePromptLock()
    try {
      const target = sdkAgentsMdPath(this.sdkRoot, AGENT_PROJECT_ID, this.agentId)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, text, 'utf8')
    } finally {
      release()
    }
  }

  /**
   * 临场把 AGENTS.md 换成「**用户自己的 AGENTS.md + 这段文本**」，返回还原函数。
   *
   * 为什么用这个手法（与 subsetMcp 同款）：SDK 只在**建会话时**读一次 AGENTS.md
   * 来组装系统提示词。所以「建会话前换成模式提示词、建完立刻还原」正好卡在那个点上 ——
   * 既让这一条会话用上模式提示词，又不永久改动 AGENTS.md（用户自己的系统提示词还在）。
   *
   * ⚠️ **不能直接替换**（2026-10-14 用户实测的真 bug）：那样一来选着模式时，「Agent 提示词」
   * 里写的东西**一个字都进不去模型** —— 真机上表现为「设置里改了 Agent 提示词，AI 毫无反应」。
   * 模式提示词是**附加在用户自己的指令之上**（`<AGENTS.md 原文>\n\n<模式提示词>`），
   * 不是替换掉它。两者都进 `{{AGENTS_MD}}` 那个位置。
   *
   * 还原失败不抛（宁可留下模式提示词，也不能让建会话这一步崩掉）。
   */
  async withSystemPrompt(text: string): Promise<() => Promise<void>> {
    await this.ensureInit()
    // 取互斥锁：一次只容一个「换 → 建会话 → 还原」走完（见 acquirePromptLock 的说明）。
    // 锁一直握到还原（返回的 restore 里释放），所以并发建会话不会互相覆盖 AGENTS.md。
    const release = await this.acquirePromptLock()
    let previous = ''
    const target = sdkAgentsMdPath(this.sdkRoot, AGENT_PROJECT_ID, this.agentId)
    /** 模板原文与展开后的正文：只有模板真的带本站变量时才写盘 */
    let templateRaw = ''
    let templateExpanded = ''
    try {
      previous = await fs.readFile(target, 'utf8').catch(() => '')
      await fs.mkdir(path.dirname(target), { recursive: true })
      // 展开自定义占位符（{{BACKEND_BASE_URL}} 等）——**卡在建会话这一刻**：
      // 端口/目录是运行期才定下来的，写盘时就展开会把值冻死（换了端口还发旧地址）。
      // 注意只展开本服务这套记号：SDK 自带的 {{CWD}} 等留给 SDK 自己展开。
      // **用户自己的 AGENTS.md 排在最前**：模式提示词 / 插件小节都加在它后面，谁都不顶掉谁。
      // SDK 自带的技能索引会跳过 junction / symlink，所以这里补一份“已连接技能”清单。
      // 路径仍指向 Agent 自己的 skills/<linkId>/SKILL.md，文件工具顺着链接即可读到真实内容。
      const linkedSkills = await this.linkedSkillPromptSection(this.agentId)
      const combined = [previous.trim(), text, linkedSkills].filter(Boolean).join('\n\n')
      await fs.writeFile(target, this.expandContext(combined), 'utf8')

      // **系统提示词模板也支持同一套本站变量**（用户口径 2026-11-11：三种提示词共用一套变量）。
      // SDK 只认它自己的 {{CWD}} / {{AGENTS_MD}} 等名字，不认 {{BACKEND_BASE_URL}}；
      // 所以卡在「建会话前」把本站记号临时换成当前值，建完立刻还原（与 AGENTS.md 同一段锁）。
      const cfg = await loadSystemConfig(this.sdkRoot, this.agentId)
      templateRaw = String((cfg as { system_prompt?: unknown }).system_prompt ?? '')
      templateExpanded = this.expandContext(templateRaw)
      if (templateExpanded !== templateRaw) {
        await this.withConfigLock(() =>
          writeSystemConfig(this.sdkRoot, { ...cfg, system_prompt: templateExpanded }, this.agentId),
        )
      }
    } catch (err) {
      // 写 AGENTS.md 之后、模板展开之前失败时，把 AGENTS.md 收回去，别把展开后的值留在盘上。
      try {
        await fs.writeFile(target, previous, 'utf8')
      } catch {
        /* 收不回去也只能这样：锁必须还，错误照抛 */
      }
      // 写不进去就把锁还回去：否则这一条失败会把它后面的建会话全卡死。
      release()
      throw err
    }
    return async () => {
      try {
        await fs.writeFile(target, previous, 'utf8')
      } catch {
        /* 还原失败：保住眼下这条会话，别把错抛出去 */
      }
      // 模板还原：只在「当前还是我们写进去的那份」时退回原文。
      // 否则说明这期间用户 / 别的写者改过配置，不能拿旧值盖掉。
      try {
        if (templateExpanded && templateExpanded !== templateRaw) {
          await this.withConfigLock(async () => {
            const fresh = await loadSystemConfig(this.sdkRoot, this.agentId)
            if (String((fresh as { system_prompt?: unknown }).system_prompt ?? '') !== templateExpanded) return
            await writeSystemConfig(this.sdkRoot, { ...fresh, system_prompt: templateRaw }, this.agentId)
          })
        }
      } catch {
        /* 模板还原失败也只是留下展开后的值，不影响这一轮 */
      } finally {
        // 无论还原成败都要放锁，否则后面排队的建会话全卡死
        release()
      }
    }
  }

  private readonly skillSources: string[]
  /**
   * 首次初始化只做一次。
   *
   * 为什么必须串起来：设置页一次要读模型 / 技能 / MCP 三份，它们是并行的；
   * 而每份都会 loadAgentState({init:{}})，尚未初始化时三条并发初始化会抢着写同一批文件 ——
   * Windows 上表现为 rename EPERM（实测 `AGENTS.md` 撞车）。
   * 所以先 await 这一条，后续读一律不带 init（只读，不写）。
   */
  private initPromise?: Promise<void>

  /**
   * AGENTS.md 临时替换的**互斥锁**（一次只容一个「换 → 建会话 → 还原」走完）。
   *
   * 为什么必须有：`withSystemPrompt` 是「读旧值 → 写新值 → 建会话 → 还原旧值」，
   * 且**建会话在中间**（SDK 那时才读 AGENTS.md）。两个并发 createSession
   * （用户连点两次 / 两个画布同时开）会交错：A 读旧、B 读旧、A 写、B 写、A 还原、B 还原 ——
   * 最后谁写谁赢，可能把用户的系统提示词覆盖掉。
   * 锁要**一直握到还原**，所以不是简单的任务链，而是一个带排队的信号量。
   */
  private promptLock: Promise<void> = Promise.resolve()

  /**
   * 配置落盘（模型表 / MCP 表）的**互斥队列**。
   *
   * 为什么必须有：这两份配置的每次写都是「读整份 → 改 → 写回」。并发时各自读到同一份
   * 旧内容，后写的把先写的整条盖掉；Windows 上两次 rename 打同一个目标还会 EPERM。
   * 真出事的场景有两个：服务启动时 `ensureBuiltinCanvasMcp` 与 `ensureTestModel` 是并发
   * 发出的（server.ts 监听回调里两条 void），以及用户在设置页连点保存。
   *
   * 与 promptLock 分开：它们写的是不同文件（AGENTS.md / system_config.yaml / project_config.toml），
   * 互不相干；合成一把会让「建会话」把设置页的保存也堵住。
   */
  private configLock: Promise<void> = Promise.resolve()

  /** 排队取锁；返回释放函数 */
  private async acquirePromptLock(): Promise<() => void> {
    return acquireQueue(
      () => this.promptLock,
      (p) => (this.promptLock = p),
    )
  }

  /** 排队取配置写锁；返回释放函数 */
  private async acquireConfigLock(): Promise<() => void> {
    return acquireQueue(
      () => this.configLock,
      (p) => (this.configLock = p),
    )
  }

  /** 把一段「读 → 改 → 写」整体排进配置写队列 */
  protected async withConfigLock<T>(run: () => Promise<T>): Promise<T> {
    const release = await this.acquireConfigLock()
    try {
      return await run()
    } finally {
      release()
    }
  }

  /**
   * @param deps.kv 宿主注入的小数据 KV（与 /api/kv 同一份 settings.json）。
   *   必须注入，不给默认实现：默认一份内存 KV 会让「提示词改完重启就没了」这种坑
   *   在开发环境看不出来、上线才炸。
   */
  constructor(
    private readonly dataRoot: string,
    private readonly deps: { kv: AgentKvPort; skillSources?: string[] },
  ) {
    this.skillSources = deps.skillSources ?? agentSkillSources()
  }

  /**
   * 共享技能库端口（宿主注入；不注入 = 老行为）。
   *
   * 为什么要它：真实技能文件在宿主 `.plume/skills`，安装器也在宿主；
   * 这里只负责「按 key 查 / 挂到当前 Agent / 读说明书」。
   */
  private skillLibrary?: AgentSkillLibraryPort

  setSkillLibrary(lib: AgentSkillLibraryPort): void {
    this.skillLibrary = lib
  }

  /** 技能库（没注入时 undefined；调用方据此回落老路径） */
  protected get skillLib(): AgentSkillLibraryPort | undefined {
    return this.skillLibrary
  }

  /**
   * 提示词清单的落点：与设置 / 快捷键同一条 KV（`{dataRoot}/settings.json` 的 `config` 桶）。
   *
   * 用户口径：提示词存在后台，用已有的 storeAdapter（KV）保存 —— 于是换台机器也在，
   * 且与「设置」这条已验证的链路同源，不必再开新存储。
   */
  protected get promptKv(): AgentKvPort {
    return this.deps.kv
  }

  /**
   * 读提示词清单。**首次为空时落上两条内置**，之后永远以 KV 里的为准。
   *
   * 为什么首次要落盘（而不是「读不到就现返回默认」）：用户改了内置项的正文之后，
   * 「读不到就返回默认」会把他的修改一直盖掉 —— 只有真的存过一次，修改才留得住。
   */
  async prompts(): Promise<PromptPreset[]> {
    const stored = await this.promptKv.get<PromptPreset[]>(AGENT_PROMPTS_KV_TYPE, AGENT_PROMPTS_KEY)
    if (Array.isArray(stored) && stored.length) return this.withDefaults(normalizePrompts(stored))
    const seed = DEFAULT_PROMPTS.map((p) => ({ ...p }))
    await this.promptKv.set(AGENT_PROMPTS_KV_TYPE, AGENT_PROMPTS_KEY, seed)
    return this.withDefaults(seed)
  }

  /**
   * 给内置项补上「出厂默认」快照（界面恢复按钮要显示/确认恢复成什么）。
   *
   * 只附在**读出**的这一份上，不写回 KV：用户改过的正文仍以 KV 为准，
   * 换了版本 SDK 默认内容变了，恢复按钮自然跟着变。
   */
  private withDefaults(list: PromptPreset[]): PromptPreset[] {
    return list.map((p) => {
      const d = DEFAULT_PROMPTS.find((x) => x.id === p.id)
      if (!d) return p
      return {
        ...p,
        // 老数据 / 从没写过描述：回落到出厂描述，下拉里不会出现空白说明
        description: String(p.description ?? '').trim() || d.description || '',
        defaultName: d.name,
        defaultText: d.text,
        defaultDescription: d.description || '',
      }
    })
  }

  /**
   * 整包写回提示词清单。
   *
   * 校验两件事：
   * 1. **内置项不允许被删**：传来的清单里必须仍含两个内置 id，缺了就补回（以默认内容为底）；
   * 2. id 唯一、name 非空 —— 否则下拉里会出现两个同名项。
   */
  async savePrompts(list: unknown): Promise<PromptPreset[]> {
    const incoming = Array.isArray(list) ? (list as PromptPreset[]) : []
    const byId = new Map<string, PromptPreset>()
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object') continue
      const id = String((raw as PromptPreset).id ?? '').trim()
      const name = String((raw as PromptPreset).name ?? '').trim()
      const text = String((raw as PromptPreset).text ?? '')
      const description = String((raw as PromptPreset).description ?? '').trim()
      if (!id || !name) continue
      byId.set(id, {
        id,
        name,
        text,
        ...(description ? { description } : {}),
        ...(raw.builtin ? { builtin: true } : {}),
      })
    }
    // 内置项必须在：被删掉的补回来（正文用默认；用户改过的会以传入的为准）
    for (const d of DEFAULT_PROMPTS) {
      const cur = byId.get(d.id)
      if (!cur) byId.set(d.id, { ...d })
      else byId.set(d.id, { ...cur, builtin: true })
    }
    const next = normalizePrompts([...byId.values()])
    await this.promptKv.set(AGENT_PROMPTS_KV_TYPE, AGENT_PROMPTS_KEY, next)
    return this.withDefaults(next)
  }

  /**
   * 把**一条**模式提示词恢复成内置默认（用户口径 2026-11-11：编辑里要有恢复按钮，免得改坏）。
   *
   * 只动这一条：名字与正文都换回出厂内容；自建的模式没有出厂版，返回 undefined 让界面禁用按钮。
   */
  async restorePrompt(id: string): Promise<PromptPreset[] | undefined> {
    const preset = DEFAULT_PROMPTS.find((p) => p.id === id)
    if (!preset) return undefined
    const current = await this.prompts()
    const next = current.map((p) => (p.id === id ? { ...preset } : p))
    return this.savePrompts(next)
  }

  /** SDK 的数据根（全局配置住它下面） */
  protected get sdkRoot(): string {
    return agentRoot(this.dataRoot)
  }

  // ------------------------------------------------- 提示词模板体检与恢复

  /**
   * 提示词模板的体检结果。
   *
   * `missing` 里每一条都是「模板缺了什么」；空了就是健康。
   */
  async templateHealth(): Promise<{ ok: boolean; missing: string[]; template: string }> {
    await this.ensureInit()
    const cfg = await loadSystemConfig(this.sdkRoot, this.agentId)
    const template = String((cfg as { system_prompt?: unknown }).system_prompt ?? '')
    const missing = templateMissing(template)
    return { ok: missing.length === 0, missing, template }
  }

  /**
   * 把提示词模板恢复成 SDK 的出厂模板（**唯一会动到 system_prompt 的地方**）。
   *
   * ## 为什么必须留这个口子（根因）
   *
   * `system_prompt` 是 SDK **唯一**支持占位符替换的模板，而 {{AGENTS_MD}} 是它里面
   * 唯一把用户提示词送进模型的那根线。2026-10-06 的事故（AGENTS.md 被并发写截断）
   * 之后重建配置时，这份模板被写成了**纯文本**（只剩「你是 plume-canvas 画布助手。」），
   * 于是：
   *   - 设置页写的系统提示词（AGENTS.md）进不去模型；
   *   - 模式提示词（全能创作 / 剧本创编）进不去模型；
   *   - 引用标记说明、技能 / 记忆 / 密钥小节、Environment 那几行全都进不去。
   * 而模型端**不报任何错** —— 表现只是「它好像不太懂画布」，极难定位。
   * 真机证据：265 条会话里 259 条的系统提示词长度恒为 34 个字符。
   *
   * ## 为什么不自动修
   *
   * 出厂模板里有一大段 PenguinHarness 自己的角色设定（Role / Success criteria /
   * Tool use …），换回来会**明显改变这个 Agent 的性格**。这种改动必须让用户看见并
   * 自己点，不能在他没察觉时做（他就是被一次「不知不觉的自动重建」坑过的）。
   * 所以这里只提供动作，体检结果走 templateHealth() 给界面提示。
   */
  async restoreTemplate(): Promise<{ ok: boolean; missing: string[] }> {
    await this.ensureInit()
    await this.withConfigLock(async () => {
      const cfg = await loadSystemConfig(this.sdkRoot, this.agentId)
      const next = { ...cfg, system_prompt: defaultSystemConfig().system_prompt }
      await writeSystemConfig(this.sdkRoot, next, this.agentId)
    })
    return { ok: true, missing: [] }
  }

  /**
   * 写系统提示词模板（用户口径 2026-11-11：三种提示词用同一个编辑器，模板也能改）。
   *
   * 与 restoreTemplate 共用配置写锁。**必须保留 {{AGENTS_MD}}**：它是把 Agent 提示词 /
   * 模式提示词送进模型的唯一通道，删掉后界面里怎么改都不会生效 —— 这种保存直接拒绝，
   * 比让用户事后猜「为什么没反应」好。
   *
   * 模板里的本站变量**原样落盘**，建会话时再展开（见 withSystemPrompt），
   * 所以端口 / 目录变了，下一次会话自动跟着变。
   */
  async saveTemplate(text: string): Promise<{ ok: boolean; missing: string[] }> {
    await this.ensureInit()
    const next = String(text ?? '')
    const missing = templateMissing(next)
    if (missing.includes('{{AGENTS_MD}}')) {
      throw new Error('模板里必须有 {{AGENTS_MD}}，否则 Agent 提示词和模式提示词都进不去模型')
    }
    await this.withConfigLock(async () => {
      const cfg = await loadSystemConfig(this.sdkRoot, this.agentId)
      await writeSystemConfig(this.sdkRoot, { ...cfg, system_prompt: next }, this.agentId)
    })
    return { ok: missing.length === 0, missing }
  }

  /** 数据根（fork 写 Trace 种子要按它推 Trace 目录；只给服务内部用） */
  get dataDir(): string {
    return this.dataRoot
  }

  /**
   * 运行环境上下文（后台地址 + 目录）。宿主在**监听端口确定后**注入。
   *
   * 为什么由宿主注入而不是这里自己算：端口是运行期才知道的（port:0 由系统分配、
   * CLI 换端口兜底），算早了就会把一个错端口写进提示词 —— 那正是本次要修的毛病。
   */
  private context?: AgentRuntimeContext

  setRuntimeContext(ctx: AgentRuntimeContext): void {
    this.context = ctx
  }

  /** 当前上下文（没注入时用「地址还不知道 + 数据根」的兜底，保证目录照样能显示） */
  private contextOrDefault(): AgentRuntimeContext {
    return this.context ?? buildRuntimeContext({ baseUrl: '', dataRoot: this.dataRoot })
  }

  /** 界面要的上下文情报（地址 / 目录 / 可用占位符清单）。设置页的「插入占位符」用它 */
  contextInfo(): AgentContextInfo {
    return agentContextInfo(this.contextOrDefault())
  }

  /**
   * 后台还会自动往提示词里附加哪些内容（给设置页列出来）。
   *
   * 为什么由宿主注入而不是这里直接读注册场：config 是「Agent 的配置面」，不认识插件系统
   * （那是 serverFramework 的地盘）。跟 withSystemPrompt / promptSections 同一套注入风格。
   * 没注入 = 老宿主 / 单测 → 返回空数组（界面就不显示那一块）。
   */
  private sectionViews?: () => AgentPromptSectionView[]

  setPromptSectionViews(fn: () => AgentPromptSectionView[]): void {
    this.sectionViews = fn
  }

  promptSectionViews(): AgentPromptSectionView[] {
    try {
      return this.sectionViews?.() ?? []
    } catch {
      // 取小节视图失败不该让整条配置接口挂掉（界面少一块而已）
      return []
    }
  }

  /**
   * 把提示词正文里的自定义占位符（{{BACKEND_BASE_URL}} 等）展开成当前值。
   *
   * 只有一个调用点：`withSystemPrompt`（建会话前的临时替换）——**那一刻的值最新**，
   * 也正是 SDK 唯一会读 AGENTS.md 的时刻。落在磁盘上的正式 AGENTS.md 永不展开，
   * 所以记号一直保留着，端口变了下一句就对（见 systemPrompt 的说明）。
   */
  expandContext(text: string): string {
    return expandAgentContext(text, agentContextPlaceholders(this.contextOrDefault()))
  }

  /** 保证 Agent 已经初始化（幂等、串行），之后所有读都可以安全并行 */
  protected ensureInit(): Promise<void> {
    this.initPromise ??= ensureDataRootLayout(this.sdkRoot)
      .then(() =>
        loadAgentState({
          agentId: this.agentId,
          projectId: AGENT_PROJECT_ID,
          root: this.sdkRoot,
          init: {},
        }),
      )
      .then(async () => {
        // 旧版用 SKILL.md + link.json 指路；第一次打开新版本时自动换成真实目录联接。
        // 迁移失败不拦 Agent 初始化：旧指路仍可读，日志留给后续显式挂载时暴露原因。
        await this.migrateLegacySkillLinks(this.agentId).catch(() => undefined)
      })
      .catch((err) => {
        // 初始化失败不要把它钉死在这里：下次调用应当重试（用户可能刚修好权限）
        this.initPromise = undefined
        throw err
      })
    return this.initPromise
  }

  // ------------------------------------------------------------------- 技能

  async skills(): Promise<AgentSkillView[]> {
    await this.ensureInit()
    const dir = sdkSkillsDir(this.sdkRoot, AGENT_PROJECT_ID, this.agentId)
    const installed = await listInstalledSkills(this.sdkRoot, AGENT_PROJECT_ID, this.agentId)
    /**
     * SDK 的 listInstalledSkills 会跳过 junction / symlink。
     * 共享技能正是用目录链接挂载的，所以这里补扫链接项；真实目录仍交给 SDK。
     */
    const byName = new Map<string, { name: string; description?: string }>()
    for (const s of installed) byName.set(s.name, { name: s.name, description: s.description })
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith('.') || !entry.isSymbolicLink()) continue
      const abs = path.join(dir, entry.name)
      const st = await fs.stat(abs).catch(() => null)
      if (!st?.isDirectory()) continue
      const raw = await fs.readFile(path.join(abs, 'SKILL.md'), 'utf8').catch(() => '')
      if (!raw) continue
      const meta = parseSkillFrontmatter(raw)
      byName.set(entry.name, {
        name: entry.name,
        description: meta?.description ?? '',
      })
    }
    const out: AgentSkillView[] = []
    for (const s of [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      let size = 0
      let fileCount = 0
      const skillDir = path.join(dir, s.name)
      try {
        const files = await walk(skillDir)
        fileCount = files.length
        const md = files.find((f) => f.rel.toLowerCase() === 'skill.md')
        size = md ? (await fs.stat(md.abs)).size : 0
      } catch {
        /* 目录在列举与 stat 之间消失：按空处理 */
      }
      const st = await fs.lstat(skillDir).catch(() => null)
      let sharedName = s.name
      let shared = ''
      let linked = false
      if (st?.isSymbolicLink()) {
        const real = await fs.realpath(skillDir).catch(() => '')
        if (real) {
          sharedName = path.basename(real)
          shared = real
          linked = true
        }
      } else {
        // 兼容旧版指路目录，等待 ensureInit 迁移或用户下一次重新挂载。
        const link = await fs
          .readFile(path.join(skillDir, 'link.json'), 'utf8')
          .then((t) => JSON.parse(t) as { sharedName?: unknown; sharedDir?: unknown })
          .catch(() => undefined)
        if (typeof link?.sharedName === 'string') sharedName = link.sharedName
        if (typeof link?.sharedDir === 'string' && link.sharedDir) {
          shared = link.sharedDir
          linked = true
        }
      }
      out.push({
        name: sharedName,
        description: s.description ?? '',
        size,
        fileCount,
        dir: skillDir,
        ...(linked ? { sharedDir: shared } : {}),
      })
    }
    return out
  }

  async skillCandidates(): Promise<AgentSkillCandidate[]> {
    const installedNames = new Set((await this.skills()).map((s) => s.name))
    const found: AgentSkillCandidate[] = []
    for (const root of this.skillSources) {
      let entries
      try {
        entries = await fs.readdir(root, { withFileTypes: true })
      } catch {
        continue // 来源目录不存在不是错误
      }
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.')) continue
        const dir = path.join(root, e.name)
        let md: string
        try {
          md = await fs.readFile(path.join(dir, 'SKILL.md'), 'utf8')
        } catch {
          continue
        }
        const meta = parseSkillFrontmatter(md)
        const name = (meta?.name ?? e.name).trim()
        found.push({
          name,
          description: meta?.description ?? '',
          dir,
          source: root,
          installed: installedNames.has(name),
        })
      }
    }
    return found.sort((a, b) => a.name.localeCompare(b.name))
  }

  async importSkill(dir: string): Promise<string> {
    const resolved = path.resolve(dir)
    // 只允许来源目录下的目录：UI 不该能让我们读任意路径
    const allowed = this.skillSources.some((root) => {
      const rel = path.relative(path.resolve(root), resolved)
      return rel && !rel.startsWith('..') && !path.isAbsolute(rel)
    })
    if (!allowed) throw new Error('该目录不在已配置的技能来源中：' + dir)
    const files = await walk(resolved)
    const mdEntry = files.find((f) => f.rel.toLowerCase() === 'skill.md')
    if (!mdEntry) throw new Error('目录中没有 SKILL.md：' + dir)
    const content = await fs.readFile(mdEntry.abs, 'utf8')
    const meta = parseSkillFrontmatter(content)
    const name = (meta?.name ?? path.basename(resolved)).trim()
    const aux: Record<string, string> = {}
    for (const f of files) {
      if (f.rel.toLowerCase() === 'skill.md') continue
      aux[f.rel] = (await fs.readFile(f.abs)).toString('utf8')
    }
    await installSkill(this.sdkRoot, AGENT_PROJECT_ID, this.agentId, { name, content, files: aux })
    return name
  }

  async removeSkill(name: string): Promise<void> {
    // 只摘掉这个 Agent 的引用，不删共享库（别的 Agent 可能还在用；共享库由技能页单独管理）
    await removeSkill(this.sdkRoot, AGENT_PROJECT_ID, this.agentId, AgentConfigBase.linkIdOf(name))
  }

  /**
   * 把一个**共享库里的技能**挂到当前 Agent。
   *
   * 不复制真实内容：Windows 使用目录联接（junction，相当于 `mklink /J`），
   * 其它系统使用目录软链接。Agent 目录本身就是共享仓库的另一个入口。
   */
  async linkSharedSkill(name: string): Promise<AgentSkillView[]> {
    await this.ensureInit()
    await this.installSharedSkillLink(name, this.agentId)
    return this.skills()
  }

  /**
   * 把共享技能挂到**指定的** Agent，而不是设置页当前正在编辑的那个。
   *
   * MCP 请求来自哪个 Agent，由内置画布 MCP 的 `x-agent-id` 头带过来：
   * 不按请求身份挂载时，用户一边在设置页看 writer、一边让 canvas-agent 调工具，
   * 技能会被挂到 writer，当前干活的 Agent 反而看不到。
   */
  async linkSharedSkillForAgent(name: string, agentId: string): Promise<void> {
    if (!isSafeAgentId(agentId)) throw new Error('Agent 配置名不合法：' + agentId)
    if (agentId === this.agentId) await this.ensureInit()
    else {
      await loadAgentState({
        agentId,
        projectId: AGENT_PROJECT_ID,
        root: this.sdkRoot,
        init: {},
      })
    }
    await this.installSharedSkillLink(name, agentId)
  }

  private static samePath(a: string, b: string): boolean {
    const left = path.resolve(a)
    const right = path.resolve(b)
    return process.platform === 'win32'
      ? left.toLowerCase() === right.toLowerCase()
      : left === right
  }

  /**
   * 判断一个目录链接是否指向目标。
   *
   * 优先用 realpath：Windows junction 的 readlink 可能带 `\\?\` 前缀，直接字符串比较会认错。
   * 链接坏了时 realpath 会失败，再回退到 readlink，仍能安全识别「这条链接指向哪里」。
   */
  private static async directoryLinkPointsTo(linkPath: string, target: string): Promise<boolean> {
    const real = await fs.realpath(linkPath).catch(() => '')
    if (real) return AgentConfigBase.samePath(real, target)
    const raw = await fs.readlink(linkPath).catch(() => '')
    if (!raw) return false
    const withoutWindowsNamespace = raw.startsWith('\\\\?\\UNC\\')
      ? '\\\\' + raw.slice('\\\\?\\UNC\\'.length)
      : raw.startsWith('\\\\?\\')
        ? raw.slice('\\\\?\\'.length)
        : raw
    return AgentConfigBase.samePath(
      path.isAbsolute(withoutWindowsNamespace)
        ? withoutWindowsNamespace
        : path.join(path.dirname(linkPath), withoutWindowsNamespace),
      target,
    )
  }

  /**
   * 用真实目录链接替换旧指路目录。
   *
   * 删除前先确认：旧目录必须是本功能写的 `link.json`，或链接已经指向同一个共享目录。
   * 这样不会因为名字撞车而误删用户自己导入的真实技能。
   */
  private async replaceWithDirectoryLink(linkPath: string, target: string, sharedName: string): Promise<void> {
    await fs.mkdir(path.dirname(linkPath), { recursive: true })
    const wanted = await fs.realpath(target).catch(() => path.resolve(target))
    const st = await fs.lstat(linkPath).catch(() => null)
    if (st) {
      if (st.isSymbolicLink()) {
        if (!(await AgentConfigBase.directoryLinkPointsTo(linkPath, wanted))) {
          throw new Error('Agent 中已有同名链接且指向其他目录：' + path.basename(linkPath))
        }
        await fs.rm(linkPath, { recursive: true, force: true })
      } else if (st.isDirectory()) {
        const legacy = await fs
          .readFile(path.join(linkPath, 'link.json'), 'utf8')
          .then((t) => JSON.parse(t) as { sharedName?: unknown; sharedDir?: unknown })
          .catch(() => undefined)
        if (legacy?.sharedName !== sharedName) {
          throw new Error('Agent 中已有同名真实技能目录，未覆盖：' + path.basename(linkPath))
        }
        if (
          typeof legacy.sharedDir === 'string' &&
          legacy.sharedDir &&
          !AgentConfigBase.samePath(
            await fs.realpath(legacy.sharedDir).catch(() => path.resolve(legacy.sharedDir as string)),
            wanted,
          )
        ) {
          throw new Error('旧技能引用的共享目录与当前目标不一致：' + sharedName)
        }
        await fs.rm(linkPath, { recursive: true, force: true })
      } else {
        await fs.rm(linkPath, { force: true })
      }
    }
    await createDirectoryLink(target, linkPath)
  }

  /** 把旧版 SKILL.md + link.json 指路目录迁移成目录联接 */
  private async migrateLegacySkillLinks(agentId: string): Promise<void> {
    const dir = sdkSkillsDir(this.sdkRoot, AGENT_PROJECT_ID, agentId)
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue
      const linkPath = path.join(dir, entry.name)
      try {
        const legacy = await fs
          .readFile(path.join(linkPath, 'link.json'), 'utf8')
          .then((t) => JSON.parse(t) as { sharedName?: unknown })
          .catch(() => undefined)
        if (typeof legacy?.sharedName !== 'string') continue
        const target = sharedSkillPathOf(this.dataRoot, legacy.sharedName)
        const raw = await fs.readFile(path.join(target, 'SKILL.md'), 'utf8').catch(() => '')
        if (!raw) continue
        await this.replaceWithDirectoryLink(linkPath, target, legacy.sharedName)
      } catch {
        // 单条迁移失败保留旧指路，下一次打开配置或重新挂载会再试。
      }
    }
  }

  /**
   * SDK 的 listInstalledSkills 只收普通目录，junction / symlink 不会进 `{{SKILLS}}`。
   * 建会话前补一小节，让模型知道这些技能已经真实连接在 Agent 的 skills 目录里。
   */
  private async linkedSkillPromptSection(agentId: string): Promise<string> {
    const dir = sdkSkillsDir(this.sdkRoot, AGENT_PROJECT_ID, agentId)
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    const rows: string[] = []
    for (const entry of entries) {
      if (entry.name.startsWith('.') || !entry.isSymbolicLink()) continue
      const skillDir = path.join(dir, entry.name)
      const st = await fs.stat(skillDir).catch(() => null)
      if (!st?.isDirectory()) continue
      const raw = await fs.readFile(path.join(skillDir, 'SKILL.md'), 'utf8').catch(() => '')
      if (!raw) continue
      const meta = parseSkillFrontmatter(raw)
      const description = (meta?.description ?? '').trim()
      const entryFile = path.join(skillDir, 'SKILL.md').split(/[\\/]/).join('/')
      rows.push(
        '- `' +
          entry.name +
          '`' +
          (description ? ' — ' + description : '') +
          '；read_file: `' +
          entryFile +
          '`',
      )
    }
    if (!rows.length) return ''
    return [
      '## Linked skills',
      'These skills are directory links to the shared skill library. Read the linked SKILL.md before using one.',
      ...rows,
    ].join('\n')
  }

  private async installSharedSkillLink(name: string, agentId: string): Promise<void> {
    const sharedDir = path.resolve(sharedSkillPathOf(this.dataRoot, name))
    const st = await fs.stat(sharedDir).catch(() => null)
    if (!st?.isDirectory()) throw new Error('共享库里没有这个技能：' + name)
    const raw = await fs.readFile(path.join(sharedDir, 'SKILL.md'), 'utf8').catch(() => '')
    if (!raw) throw new Error('共享库里没有这个技能：' + name)
    const linkId = AgentConfigBase.linkIdOf(name)
    const linkPath = path.join(sdkSkillsDir(this.sdkRoot, AGENT_PROJECT_ID, agentId), linkId)
    await this.replaceWithDirectoryLink(linkPath, sharedDir, name)
  }

  /** 列出共享技能库（设置页「把技能挂给这个 Agent」的下拉） */
  async sharedSkills(): Promise<Array<{ name: string; description: string; dir: string }>> {
    // 宿主提供了技能库时以它为准：清单里装好的技能 + 用户手动放的都算「可挂载」
    if (this.skillLibrary) {
      const rows = await this.skillLibrary.list()
      return rows
        .filter((r) => r.state === 'ready' && r.dir)
        .map((r) => ({
          name: r.key,
          description: r.title || r.description || '',
          dir: r.dir as string,
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
    }
    const root = sharedSkillsDir(this.dataRoot)
    let entries: Array<import('node:fs').Dirent>
    try {
      entries = await fs.readdir(root, { withFileTypes: true })
    } catch {
      return []
    }
    const out: Array<{ name: string; description: string; dir: string }> = []
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      const dir = path.join(root, e.name)
      const raw = await fs.readFile(path.join(dir, 'SKILL.md'), 'utf8').catch(() => '')
      if (!raw) continue
      const meta = parseSkillFrontmatter(raw)
      // description 可能带引号（YAML 里 "..."）：去引号才给人看
      const desc = (meta?.description ?? '').trim()
      out.push({
        name: e.name,
        description: desc.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1'),
        dir,
      })
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  /**
   * 把共享库里的技能**从磁盘删掉**（设置页的「删除共享技能」）。
   *
   * 先摘掉所有 Agent 的目录链接，再删共享目录 —— 否则会留下指向空地址的死链接。
   * 删除链接只删入口，不碰共享库里唯一的一份真实文件。
   */
  async removeSharedSkill(name: string): Promise<void> {
    const shared = sharedSkillPathOf(this.dataRoot, name)
    const st = await fs.stat(shared).catch(() => null)
    if (!st?.isDirectory()) throw new Error('共享库里没有这个技能：' + name)
    const sharedReal = await fs.realpath(shared).catch(() => path.resolve(shared))

    // agent_state/skills/<linkId> 现在是指向共享目录的 junction / symlink；
    // 旧版本留下来的普通目录则靠 link.json 识别。两种都只删 Agent 里的入口。
    const agentsRoot = agentAgentsPath(this.dataRoot)
    const agents = await fs.readdir(agentsRoot, { withFileTypes: true }).catch(() => [])
    for (const a of agents) {
      if (!a.isDirectory()) continue
      const skillsRoot = path.join(agentsRoot, a.name, 'agent_state', 'skills')
      const links = await fs.readdir(skillsRoot, { withFileTypes: true }).catch(() => [])
      for (const l of links) {
        const linkPath = path.join(skillsRoot, l.name)
        if (l.isSymbolicLink()) {
          if (await AgentConfigBase.directoryLinkPointsTo(linkPath, sharedReal)) {
            await fs.rm(linkPath, { recursive: true, force: true })
          }
          continue
        }
        if (!l.isDirectory()) continue
        const raw = await fs.readFile(path.join(linkPath, 'link.json'), 'utf8').catch(() => '')
        if (!raw) continue
        let legacy: { sharedName?: unknown; sharedDir?: unknown }
        try {
          legacy = JSON.parse(raw) as { sharedName?: unknown; sharedDir?: unknown }
        } catch {
          continue
        }
        const sameName = legacy.sharedName === name
        let sameDir = false
        if (typeof legacy.sharedDir === 'string' && legacy.sharedDir) {
          const legacyDir = await fs
            .realpath(legacy.sharedDir)
            .catch(() => path.resolve(legacy.sharedDir as string))
          sameDir = AgentConfigBase.samePath(legacyDir, sharedReal)
        }
        if (!sameName && !sameDir) continue
        await fs.rm(linkPath, { recursive: true, force: true })
      }
    }
    await fs.rm(shared, { recursive: true, force: true })
  }

  /** 读某个技能的 SKILL.md 全文（界面选了技能时要塞进 [use_skills] 块） */
  async readSkillFile(name: string): Promise<string | undefined> {
    try {
      const dir = sdkSkillsDir(this.sdkRoot, AGENT_PROJECT_ID, this.agentId)
      return await fs.readFile(path.join(dir, AgentConfigBase.linkIdOf(name), 'SKILL.md'), 'utf8')
    } catch {
      return undefined
    }
  }

  /**
   * 临时把 MCP 清单收窄成指定的几个，返回还原函数。
   *
   * SDK 在**会话第一次 run 时**才读 system_config.yaml 去连 MCP，所以
   * 「建会话之前换成子集、建完立刻还原」正好卡在这个点中间 —— 界面按对话选 MCP 就靠它。
   */
  async subsetMcp(names: string[]): Promise<() => Promise<void>> {
    await this.ensureInit()
    // 记住**收窄前的整份配置**：还原时写回的就是它。这段在锁里取，避免取到别的写中间态。
    const cfg = await this.withConfigLock(async () => {
      const current = await loadSystemConfig(this.sdkRoot, this.agentId)
      const all = current.tools?.mcpServers ?? []
      const kept = all.filter((e) => names.includes(e.name))
      await writeSystemConfig(this.sdkRoot, { ...current, tools: { ...(current.tools ?? {}), mcpServers: kept } }, this.agentId)
      return current
    })
    return async () => {
      // 还原也走同一条队列：可能与另一次写同时落盘（否则 Windows 上又是一次 rename 撞车）
      await this.withConfigLock(() => writeSystemConfig(this.sdkRoot, cfg, this.agentId))
    }
  }

  /** 设置页要显示这层数据落在哪（诊断用） */
  systemConfigPath(): string {
    return systemConfigPath(this.sdkRoot, AGENT_PROJECT_ID, this.agentId)
  }

  stateDir(): string {
    return sdkAgentStateDir(this.sdkRoot, AGENT_PROJECT_ID, this.agentId)
  }
}

