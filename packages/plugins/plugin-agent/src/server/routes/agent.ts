/**
 * agent 路由 —— Agent 的**全局配置**面（模型 / 技能 / MCP / 审批规则）。
 *
 * 与会话路由（agentSessions.ts）分开：这两类数据的归属不同 ——
 * 配置是全局一份，会话按画布分。放两个文件，路由表一眼看出这个区别。
 *
 * 错误处理：服务抛的都是「用户能改的输入问题」（名字不合法 / 地址不是 URL / 目录不在来源里），
 * 一律 400 并把原话回给界面；没料到的问题照抛（500）。
 */
import { Hono } from 'hono'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { AgentConfigService } from '../agent/config.js'
import { isSecretMask } from '../agent/config.js'
import type { AgentRuntime } from '../agent/runtime.js'
import { DEFAULT_POLICY } from '../agent/approval.js'
import { iconRoutes } from './icons.js'
import type { AgentProfilePort } from '../agent/profiles.js'
import { AGENT_PROJECT_ID, agentRoot } from '../agent/agentPaths.js'

export function agentRoutes(
  config: AgentConfigService,
  runtime: AgentRuntime,
  /** 多 Agent 配置（宿主注入；不注入 = 只有一个配置） */
  agentProfiles?: AgentProfilePort,
  /** 画布换绑后的回调（宿主刷新运行环境目录情报用） */
  onCanvasAgentChange?: (canvasId: string) => void,
): Hono {
  const app = new Hono()

  /**
   * 给某一套 Agent 补装 goal hook（幂等）。
   *
   * 为什么每次切配置都要调：hook 是**目录级**的（agent_state/hooks/goal），
   * 新建的配置里没有它 —— 不补的话那套配置完全不能用目标模式，而不报错。
   * 失败只记一笔：这是锦上添花，不该让「切配置」本身失败。
   */
  async function installGoalHookFor(agentId: string): Promise<void> {
    try {
      const { ensureGoalInstalled } = await import('../agent/goal.js')
      await ensureGoalInstalled(agentRoot(config.dataDir), AGENT_PROJECT_ID, agentId)
    } catch (err) {
      console.warn('[agent] 目标 hook 安装失败：' + String(err))
    }
  }

  /**
   * 工具卡片里的图片取字节（用户口径 2026-12-01）。
   *
   * 为什么需要这条：read_file 读到的图片常常落在**会话草稿目录**（Agent 自己截图 / 下载的），
   * 而浏览器能取的只有「资产文件」与「画布资源」两条路。
   * 草稿目录不在里面 → 卡片只能显示「image/png, 34.0 kB」这种文字，看不到缩略图。
   *
   * 边界（必须守住，否则就是任意本机文件读取）：
   *   1. 只放行 **Agent 数据根**（`<数据根>/agent`）之下的路径；
   *   2. 只放行图片扩展名；
   *   3. 先 resolve 再 relative 校验，符号链接 / `..` 绕不出去；
   *   4. 单文件大小上限 12MB（read_file 自己的图片上限是 5MB）。
   */
  const IMAGE_MIME: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
    '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.ico': 'image/x-icon',
  }
  const MAX_IMAGE_BYTES = 12 * 1024 * 1024

  app.get('/api/agent/file', async (c) => {
    const raw = c.req.query('path') ?? ''
    if (!raw) return c.json({ ok: false, error: '缺少 path' }, 400)
    // Windows 的扩展长度前缀 `\\?\` 只是绕过 MAX_PATH，不是路径本身的一部分
    const cleaned = raw.replace(/^\\\\\?\\/, '').replace(/\\/g, '/')
    const ext = path.extname(cleaned).toLowerCase()
    const mime = IMAGE_MIME[ext]
    if (!mime) return c.json({ ok: false, error: '只允许读取图片文件' }, 400)
    const rootPath = path.resolve(agentRoot(config.dataDir))
    const targetPath = path.resolve(cleaned)
    // 先做词法校验：词法越界（含不存在文件）统一 400，不泄露磁盘状态
    const lexicalRel = path.relative(rootPath, targetPath)
    if (!lexicalRel || lexicalRel.startsWith('..') || path.isAbsolute(lexicalRel)) {
      return c.json({ ok: false, error: '文件不在 Agent 数据目录内' }, 400)
    }
    // 再按真实路径校验：数据目录里的符号链接不能指向根外（否则就是任意图片读取）
    const root = await fs.realpath(rootPath).catch(() => null)
    const target = await fs.realpath(targetPath).catch(() => null)
    if (!root || !target) return c.json({ ok: false, error: '文件不存在' }, 404)
    const rel = path.relative(root, target)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return c.json({ ok: false, error: '文件不在 Agent 数据目录内' }, 400)
    }
    const stat = await fs.stat(target).catch(() => null)
    if (!stat?.isFile()) return c.json({ ok: false, error: '文件不存在' }, 404)
    if (stat.size > MAX_IMAGE_BYTES) return c.json({ ok: false, error: '图片过大' }, 413)
    const bytes = await fs.readFile(target).catch(() => null)
    if (!bytes) return c.json({ ok: false, error: '读取失败' }, 500)
    return c.body(bytes, 200, {
      'content-type': mime,
      // 草稿目录里的文件可能被同名覆盖 → 短缓存 + 必须回源校验
      'cache-control': 'private, max-age=60, must-revalidate',
      'x-content-type-options': 'nosniff',
    })
  })

  /** 把服务抛的错翻成 400（消息原样给用户看） */
  async function guard<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
    try {
      return { ok: true, value: await fn() }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  app.get('/api/agent/config', async (c) => {
    const r = await guard(async () => {
      const m = await config.models()
      const [skills, mcpServers, tools] = await Promise.all([
        config.skills(),
        config.mcpServers(),
        config.resolvedTools(),
      ])
      return {
        models: m.models,
        providers: m.providers,
        clientTypes: config.clientTypes(),
        systemPrompt: await config.systemPrompt(),
        ...(m.defaultRef ? { defaultRef: m.defaultRef } : {}),
        skills,
        mcpServers,
        tools,
        paths: { state: config.stateDir(), systemConfig: config.systemConfigPath() },
        // 运行环境上下文（后台地址 + 目录 + 可用占位符）：设置页的「插入占位符」直接列它。
        context: config.contextInfo(),
        // 提示词模板体检：模板坏了会让「设置里写的提示词」一个字都进不去模型（见 config.ts
        // 的 restoreTemplate 说明），而模型端不报错 —— 必须主动告诉用户。
        template: await config.templateHealth(),
        // 后台还会自动往提示词里附加哪些内容（运行环境、引用标记说明…）。
        // 给界面列出来：用户能看到「我的提示词里到底多了什么」，而不是靠猜。
        promptSections: config.promptSectionViews(),
      }
    })
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, ...r.value })
  })

  app.post('/api/agent/models', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const r = await guard(() =>
      config.upsertModel({
        provider: String(body.provider ?? ''),
        modelId: String(body.modelId ?? body.model_id ?? ''),
        // 界面会把「已存密钥的掩码」原样回传（它显示在输入框里）。掩码不是真密钥，
        // 存进去会让这个渠道直接失效（401）——所以这里把掩码当"没改"处理。
        ...(typeof body.apiKey === 'string' && !isSecretMask(body.apiKey) ? { apiKey: body.apiKey } : {}),
        ...(typeof body.baseUrl === 'string' ? { baseUrl: body.baseUrl } : {}),
        ...(typeof body.clientType === 'string' ? { clientType: body.clientType } : {}),
        ...(typeof body.contextWindow === 'number' ? { contextWindow: body.contextWindow } : {}),
        ...(typeof body.vision === 'boolean' ? { vision: body.vision } : {}),
        setDefault: body.setDefault === true,
      }),
    )
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    const m = await config.models()
    return c.json({ ok: true, models: m.models, providers: m.providers })
  })

  app.delete('/api/agent/models', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const provider = String(body.provider ?? '')
    const modelId = String(body.modelId ?? body.model_id ?? '')
    if (!provider || !modelId) return c.json({ ok: false, error: '需要 provider 与 modelId' }, 400)
    const r = await guard(() => config.deleteModel(provider, modelId))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, models: (await config.models()).models })
  })

  /**
   * 删除**整个渠道**（用户 2026-12-12：模型列表没有删除按钮，渠道实际删不掉）。
   *
   * 为什么单独开一个口：界面循环调 N 次 DELETE /api/agent/models 的话，
   * 一次删几十个模型就是几十次读改写配置，中途失败会留下半个渠道；
   * 而且默认模型可能仍指着这个渠道，Agent 会变成「没有可用模型」。
   * 后端一次持锁删完，并顺手把悬空的默认 / 视觉 / 标题模型引用救回来。
   */
  app.delete('/api/agent/models/provider', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const provider = String(body.provider ?? '').trim()
    if (!provider) return c.json({ ok: false, error: '需要 provider' }, 400)
    const r = await guard(() => config.deleteProvider(provider))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, removed: r.value?.removed ?? [], models: (await config.models()).models })
  })

  /**
   * 批量写一个渠道的模型（界面「编辑 Provider」的落点）。
   *
   * 与逐个 POST /api/agent/models 的区别见 AgentConfigService.upsertModels 的注释：
   * 一次请求里把「新增/更新」和「取消勾选的要删掉」一起做掉，不会留下半个渠道。
   */
  app.put('/api/agent/models/bulk', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const provider = String(body.provider ?? '')
    const modelIds = Array.isArray(body.modelIds) ? body.modelIds.map(String) : []
    if (!provider) return c.json({ ok: false, error: '需要 provider' }, 400)
    if (!modelIds.length) return c.json({ ok: false, error: '至少勾选一个模型' }, 400)
    const r = await guard(() =>
      config.upsertModels({
        provider,
        modelIds,
        // 掩码 = 界面回显的"已存密钥"，不是用户新输入的密钥 → 当没改（见 bulk 路由同款判断）
        ...(typeof body.apiKey === 'string' && !isSecretMask(body.apiKey) ? { apiKey: body.apiKey } : {}),
        ...(typeof body.baseUrl === 'string' ? { baseUrl: body.baseUrl } : {}),
        ...(typeof body.clientType === 'string' ? { clientType: body.clientType } : {}),
        ...(typeof body.vision === 'boolean' ? { vision: body.vision } : {}),
        ...(typeof body.makeDefault === 'string' && body.makeDefault ? { makeDefault: body.makeDefault } : {}),
        ...(body.removeMissing === true ? { removeMissing: true } : {}),
      }),
    )
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    const m = await config.models()
    return c.json({ ok: true, ...r.value, models: m.models, providers: m.providers })
  })

  /** 设默认 / 设看图共用一段（只是调不同方法） */
  function modelRefRoute(kind: 'default' | 'vision', run: (p: string, m: string) => Promise<void>): void {
    app.post('/api/agent/models/' + kind, async (c) => {
      const body = await safeJson(c)
      if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
      const provider = String(body.provider ?? '')
      const modelId = String(body.modelId ?? body.model_id ?? '')
      if (!provider || !modelId) return c.json({ ok: false, error: '需要 provider 与 modelId' }, 400)
      const r = await guard(() => run(provider, modelId))
      if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
      return c.json({ ok: true, models: (await config.models()).models })
    })
  }
  modelRefRoute('default', (p, m) => config.setDefaultModel(p, m))
  modelRefRoute('vision', (p, m) => config.setVisionModel(p, m))

  app.get('/api/agent/skills', async (c) => c.json({ ok: true, skills: await config.skills() }))

  /** 共享技能库里有哪些（给「挂给当前 Agent」下拉用） */
  app.get('/api/agent/skills/shared', async (c) => {
    const r = await guard(() => config.sharedSkills())
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, skills: r.value })
  })

  /** 当前选中的 Agent 配置（设置页顶部「配置」下拉 / 画布绑定都用它） */
  app.get('/api/agent/profiles', async (c) => {
    const r = await guard(async () => {
      const port = agentProfiles
      if (!port) {
        return {
          profiles: [{ id: config.getAgentId(), name: config.getAgentId(), initialized: true, builtin: true }],
          activeId: config.getAgentId(),
          canvasId: '',
          canvasBinding: '',
        }
      }
      const canvasId = String(c.req.query('canvasId') ?? '')
      return {
        profiles: await port.list(),
        // activeId = **当前编辑面**（config 切到谁就是谁）。
        // 为什么不用 port.activeId()：那是持久化的「全局默认」，open 切换不写盘 ——
        // 如果这里返回 KV 默认，前端 refresh() 一拉就会把用户刚点的配置盖回去
        //（用户实测：点 writer 后立刻弹回 canvas-agent）。
        activeId: config.getAgentId(),
        canvasId,
        canvasBinding: canvasId ? await port.bindingOf(canvasId) : '',
      }
    })
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, ...r.value })
  })

  /** 新建一个 Agent 配置（目录 + 最小 agent_state） */
  app.post('/api/agent/profiles', async (c) => {
    const body = await safeJson(c)
    if (!body || typeof body.agentId !== 'string' || !body.agentId.trim()) {
      return c.json({ ok: false, error: '需要 agentId' }, 400)
    }
    const agentId = body.agentId.trim()
    const r = await guard(async () => {
      if (!agentProfiles) throw new Error('这台服务只支持一个 Agent 配置')
      const created = await agentProfiles.create(agentId)
      await installGoalHookFor(agentId)
      return { profiles: await agentProfiles.list(), created }
    })
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, ...r.value })
  })

  /** 切到某一套配置（全局默认；设置页顶部下拉用） */
  app.put('/api/agent/profiles/active', async (c) => {
    const body = await safeJson(c)
    if (!body || typeof body.agentId !== 'string' || !body.agentId.trim()) {
      return c.json({ ok: false, error: '需要 agentId' }, 400)
    }
    const agentId = body.agentId.trim()
    const r = await guard(async () => {
      if (!agentProfiles) throw new Error('这台服务只支持一个 Agent 配置')
      await agentProfiles.setActive(agentId)
      // 服务组跟着切：全局默认 + 当前配置面都指到它
      config.setAgentId(agentId)
      await installGoalHookFor(agentId)
      return { activeId: config.getAgentId() }
    })
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, ...r.value })
  })

  /**
   * 兼容入口：与 /active 同语义（历史调用方可能还在用它）。真正的切换就是写盘，
   * 否则 refresh() 一拉就把选择盖回去 —— 用户实测过这条（点 writer 弹回 canvas-agent）。
   */
  app.put('/api/agent/profiles/open', async (c) => {
    const body = await safeJson(c)
    if (!body || typeof body.agentId !== 'string' || !body.agentId.trim()) {
      return c.json({ ok: false, error: '需要 agentId' }, 400)
    }
    const agentId = body.agentId.trim()
    const r = await guard(async () => {
      if (!agentProfiles) throw new Error('这台服务只支持一个 Agent 配置')
      await agentProfiles.setActive(agentId)
      config.setAgentId(agentId)
      await installGoalHookFor(agentId)
      return { activeId: config.getAgentId() }
    })
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, ...r.value })
  })

  /** 画布绑定（agentId 为空 = 跟随全局默认） */
  app.put('/api/agent/profiles/canvas', async (c) => {
    const body = await safeJson(c)
    if (!body || typeof body.canvasId !== 'string' || !body.canvasId.trim()) {
      return c.json({ ok: false, error: '需要 canvasId' }, 400)
    }
    const canvasId = body.canvasId.trim()
    const agentId = typeof body.agentId === 'string' && body.agentId.trim() ? body.agentId.trim() : null
    const r = await guard(async () => {
      if (!agentProfiles) throw new Error('这台服务只支持一个 Agent 配置')
      await agentProfiles.bindCanvas(canvasId, agentId)
      if (agentId) await installGoalHookFor(agentId)
      onCanvasAgentChange?.(canvasId)
      return { canvasId, canvasBinding: await agentProfiles.bindingOf(canvasId) }
    })
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, ...r.value })
  })

  /** 把「一个 Agent 配置里的技能」挂给当前配置（不复制真实文件，建立目录链接） */
  app.post('/api/agent/skills/link', async (c) => {
    const body = await safeJson(c)
    if (!body || typeof body.name !== 'string' || !body.name.trim()) {
      return c.json({ ok: false, error: '需要 name（共享库里的技能名）' }, 400)
    }
    const name = body.name.trim()
    const r = await guard(() => config.linkSharedSkill(name))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, skills: r.value })
  })

  /** 删除共享库里的一个技能（顺手摘掉所有 Agent 的目录链接） */
  app.delete('/api/agent/skills/shared/:name', async (c) => {
    const name = decodeURIComponent(c.req.param('name'))
    const r = await guard(() => config.removeSharedSkill(name))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, removed: name })
  })
  app.get('/api/agent/skills/sources', async (c) =>
    c.json({ ok: true, candidates: await config.skillCandidates() }),
  )

  app.post('/api/agent/skills/import', async (c) => {
    const body = await safeJson(c)
    if (!body || typeof body.dir !== 'string' || !body.dir.trim()) {
      return c.json({ ok: false, error: '需要提供 dir（技能目录的绝对路径）' }, 400)
    }
    const r = await guard(() => config.importSkill(body.dir as string))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, imported: r.value, skills: await config.skills() })
  })

  app.delete('/api/agent/skills/:name', async (c) => {
    const name = decodeURIComponent(c.req.param('name'))
    const r = await guard(() => config.removeSkill(name))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, removed: name, skills: await config.skills() })
  })

  app.post('/api/agent/mcp', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const kind = String(body.kind ?? 'http')
    if (kind !== 'stdio' && kind !== 'http' && kind !== 'sse') {
      return c.json({ ok: false, error: 'kind 只能是 stdio / http / sse' }, 400)
    }
    const permission = body.permission
    const r = await guard(() =>
      config.addMcpServer({
        name: String(body.name ?? ''),
        kind: kind as 'stdio' | 'http' | 'sse',
        ...(typeof body.command === 'string' ? { command: body.command } : {}),
        ...(Array.isArray(body.args) ? { args: body.args.map(String) } : {}),
        ...(typeof body.url === 'string' ? { url: body.url } : {}),
        ...(permission === 'auto' || permission === 'r' || permission === 'rw'
          ? { permission: permission as 'auto' | 'r' | 'rw' }
          : {}),
      }),
    )
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, mcpServers: r.value })
  })

  app.delete('/api/agent/mcp', async (c) => {
    const body = await safeJson(c)
    if (!body || typeof body.name !== 'string') return c.json({ ok: false, error: '需要 name' }, 400)
    const r = await guard(() => config.removeMcpServer(body.name as string))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 404)
    return c.json({ ok: true, mcpServers: r.value })
  })

  app.put('/api/agent/mcp', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const kind = String(body.kind ?? 'http')
    if (kind !== 'stdio' && kind !== 'http' && kind !== 'sse') {
      return c.json({ ok: false, error: 'kind 只能是 stdio / http / sse' }, 400)
    }
    const permission = body.permission
    const r = await guard(() =>
      config.updateMcpServer({
        name: String(body.name ?? ''),
        kind: kind as 'stdio' | 'http' | 'sse',
        ...(typeof body.originalName === 'string' && body.originalName.trim() ? { originalName: body.originalName } : {}),
        ...(typeof body.command === 'string' ? { command: body.command } : {}),
        ...(Array.isArray(body.args) ? { args: body.args.map(String) } : {}),
        ...(typeof body.url === 'string' ? { url: body.url } : {}),
        ...(permission === 'auto' || permission === 'r' || permission === 'rw'
          ? { permission: permission as 'auto' | 'r' | 'rw' }
          : {}),
      }),
    )
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, mcpServers: r.value })
  })

  app.get('/api/agent/tools', async (c) => c.json({ ok: true, ...(await config.resolvedTools()) }))

  /**
   * **主动**连一次 MCP 并列出可用工具（「检查连接」按钮）。
   *
   * 为什么值得单开一个口：SDK 的 MCP 是懒连接的，不主动探一次就只能靠「先发一句话」
   * 看那句「已连接 MCP：…」的提示 —— 用户想确认配得对不对，不该被迫先花一轮对话。
   */
  app.post('/api/agent/mcp/probe', async (c) => {
    const body = (await safeJson(c)) ?? {}
    const names = Array.isArray(body.names) ? body.names.map(String) : undefined
    const r = await guard(() => config.probeMcp(names))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: r.value.ok, servers: r.value.servers, tools: r.value.tools, warnings: r.value.warnings })
  })

  /** 探测**未保存**的 MCP 配置（添加页的检测）：当场告诉用户这份配置连不连得上 */
  app.post('/api/agent/mcp/probe-draft', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const kind = String(body.kind ?? 'http')
    if (kind !== 'stdio' && kind !== 'http' && kind !== 'sse') {
      return c.json({ ok: false, error: 'kind 只能是 stdio / http / sse' }, 400)
    }
    const r = await guard(() =>
      config.probeMcpDraft({
        name: String(body.name ?? 'draft'),
        kind: kind as 'stdio' | 'http' | 'sse',
        ...(typeof body.command === 'string' ? { command: body.command } : {}),
        ...(Array.isArray(body.args) ? { args: body.args.map(String) } : {}),
        ...(typeof body.url === 'string' ? { url: body.url } : {}),
      }),
    )
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: r.value.ok, servers: r.value.servers, tools: r.value.tools, warnings: r.value.warnings })
  })

  /** Agent 的系统提示词（agent_state/AGENTS.md） */
  app.put('/api/agent/system-prompt', async (c) => {
    const body = await safeJson(c)
    if (!body || typeof body.text !== 'string') {
      return c.json({ ok: false, error: 'body 需要 { text: string }' }, 400)
    }
    const r = await guard(() => config.setSystemPrompt(body.text as string))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, text: await config.systemPrompt() })
  })

  /**
   * 把提示词模板恢复成 SDK 出厂模板（**用户点按钮才做**）。
   *
   * 什么时候需要它：模板被别的东西覆盖成了纯文本（2026-10-06 的并发写事故就是这么留下
   * 后遗症的），此时 {{AGENTS_MD}} 没了 —— 用户在设置里写什么提示词都没反应，
   * 而模型端不报任何错。体检结果由 GET /api/agent/config 的 `template` 字段给出。
   *
   * 为什么不自动修：出厂模板带着一大段 PenguinHarness 自己的角色设定，换回来会明显
   * 改变这个 Agent 的性格 —— 这种改动要让用户自己点（详见 config.ts 的注释）。
   */
  app.post('/api/agent/template/restore', async (c) => {
    const r = await guard(() => config.restoreTemplate())
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, template: await config.templateHealth() })
  })

  /** 写系统提示词模板（三种提示词共用同一个编辑器；模板里必须有 {{AGENTS_MD}}） */
  app.put('/api/agent/template', async (c) => {
    const body = await safeJson(c)
    if (!body || typeof body.text !== 'string') {
      return c.json({ ok: false, error: 'body 需要 { text: string }' }, 400)
    }
    const r = await guard(() => config.saveTemplate(body.text as string))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, template: await config.templateHealth() })
  })

  /**
   * 模式提示词清单（全能创作 / 剧本创编 + 用户自建），住后台 KV。
   *
   * GET  -> { prompts: PromptPreset[] }
   * PUT  -> body { prompts: PromptPreset[] } 整包写回；内置项被删会自动补回。
   */
  app.get('/api/agent/prompts', async (c) => {
    const r = await guard(() => config.prompts())
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, prompts: r.value })
  })

  app.put('/api/agent/prompts', async (c) => {
    const body = await safeJson(c)
    if (!body || !Array.isArray((body as { prompts?: unknown }).prompts)) {
      return c.json({ ok: false, error: 'body 需要 { prompts: PromptPreset[] }' }, 400)
    }
    const r = await guard(() => config.savePrompts((body as { prompts: unknown }).prompts))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, prompts: r.value })
  })

  /** 把一条模式提示词恢复成内置默认（自建的没有出厂版 → 404，界面按钮禁用） */
  app.post('/api/agent/prompts/restore', async (c) => {
    const body = await safeJson(c)
    const id = typeof body?.id === 'string' ? body.id : ''
    if (!id) return c.json({ ok: false, error: '需要 id' }, 400)
    const r = await guard(() => config.restorePrompt(id))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    if (!r.value) return c.json({ ok: false, error: '这条提示词是自建的，没有默认内容可恢复' }, 404)
    return c.json({ ok: true, prompts: r.value })
  })

  /** 把系统提示词（AGENTS.md）恢复成空 = 出厂状态（没有额外常驻指令） */
  app.post('/api/agent/system-prompt/restore', async (c) => {
    const r = await guard(() => config.setSystemPrompt(''))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, text: await config.systemPrompt() })
  })

  /**
   * 会话标题模型（自动命名用哪个模型）。
   * GET  -> { provider?, modelId? }（空 = 用会话默认模型）
   * PUT  -> body { provider?, modelId? }；两个都空 = 清掉配置。
   */
  app.get('/api/agent/title-model', async (c) => {
    const r = await guard(() => config.titleModel())
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, ...r.value })
  })

  app.put('/api/agent/title-model', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const provider = typeof body.provider === 'string' ? body.provider : undefined
    const modelId = typeof body.modelId === 'string' ? body.modelId : undefined
    const r = await guard(() => config.setTitleModel(provider, modelId))
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ok: true, ...r.value })
  })

  /** 上游可用模型清单（界面下拉用） */
  app.post('/api/agent/models/available', async (c) => {
    const body = (await safeJson(c)) ?? {}
    const r = await config.upstreamModels(
      typeof body.provider === 'string' ? body.provider : undefined,
      typeof body.modelId === 'string' ? body.modelId : undefined,
      {
        ...(typeof body.baseUrl === 'string' ? { baseUrl: body.baseUrl } : {}),
        // 掩码不算密钥：用户直接点「拉取」时，界面回传的是掩码，
        // 这里必须放空让上游取"已存的那个密钥"，否则会拿掩码去认证 → 401。
        ...(typeof body.apiKey === 'string' && !isSecretMask(body.apiKey) ? { apiKey: body.apiKey } : {}),
      },
    )
    return c.json({ ok: r.ok, models: r.models, ...(r.error ? { error: r.error } : {}) })
  })

  /**
   * 真实请求测试（「检测 / 测试这个模型」按钮）。
   *
   * body: { provider?, modelId?, baseUrl?, apiKey?, clientType? }
   * clientType 传 `auto` 或空 = 依次试通用协议，第一个通的回来并告诉界面用了哪个。
   */
  app.post('/api/agent/models/probe', async (c) => {
    const body = (await safeJson(c)) ?? {}
    const r = await guard(() =>
      config.probeModel({
        ...(typeof body.provider === 'string' ? { provider: body.provider } : {}),
        ...(typeof body.modelId === 'string' ? { modelId: body.modelId } : {}),
        ...(typeof body.baseUrl === 'string' ? { baseUrl: body.baseUrl } : {}),
        ...(typeof body.apiKey === 'string' && !isSecretMask(body.apiKey) ? { apiKey: body.apiKey } : {}),
        ...(typeof body.clientType === 'string' ? { clientType: body.clientType } : {}),
      }),
    )
    if (!r.ok) return c.json({ ok: false, error: r.message }, 400)
    return c.json({ ...r.value })
  })

  // ------------------------------------------------------------ 审批规则列表
  app.get('/api/agent/policy', (c) => c.json({ ok: true, policy: runtime.getPolicy() }))

  app.put('/api/agent/policy', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const enabled = body.enabled !== false
    // 审核模式：三态之一；不传或传错时按 enabled 推（与 normalizePolicy 的老数据口径一致）
    const mode: 'rules' | 'a2ui' | 'off' =
      body.mode === 'rules' || body.mode === 'a2ui' || body.mode === 'off'
        ? body.mode
        : enabled
          ? 'rules'
          : 'off'
    const rawRules = Array.isArray(body.rules) ? body.rules : []
    const rules = rawRules
      .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
      .map((r, i) => ({
        id: typeof r.id === 'string' && r.id ? r.id : 'rule-' + i,
        pattern: String(r.pattern ?? ''),
        ask: r.ask !== false,
        ...(typeof r.label === 'string' && r.label ? { label: r.label } : {}),
        ...(r.alwaysAsk === true ? { alwaysAsk: true } : {}),
        ...(r.builtin === true ? { builtin: true } : {}),
        ...(r.source === 'a2ui' ? { source: 'a2ui' as const } : r.source === 'manual' ? { source: 'manual' as const } : {}),
      }))
      .filter((r) => r.pattern)
    runtime.setPolicy({ enabled, mode, rules })
    return c.json({ ok: true, policy: runtime.getPolicy() })
  })

  /** 审批规则恢复默认（只恢复规则清单与总开关） */
  app.post('/api/agent/policy/restore', (c) => {
    runtime.setPolicy(DEFAULT_POLICY)
    return c.json({ ok: true, policy: runtime.getPolicy() })
  })

  /*
   * 图标清单：provider 作者要知道 icon 能写哪些名字。
   *
   * 挂在这里而不是单开一个插件：它不依赖任何服务，本质上也是「Agent 的配置面」，
   * 与 /api/agent/config 同一组；宿主侧也只需 adopt 一个 app。
   */
  app.route('/', iconRoutes())

  return app
}

/** 读 JSON body；坏 JSON 返回 undefined（由调用方回 400） */
export async function safeJson(
  c: { req: { json: () => Promise<unknown> } },
): Promise<Record<string, unknown> | undefined> {
  try {
    const v = await c.req.json()
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}
