/**
 * A2UI 工具设置页的后台面。
 *
 * 保存的规格按当前 Agent 配置分开；生成 HTML 时才调用模型，运行时不会在线生成。
 */
import { Hono } from 'hono'
import type { AgentConfigService } from '../agent/config.js'
import type { A2UIStore } from '../agent/a2uiStore.js'
import {
  A2UI_RUNTIME_VERSION,
  buildComponentSpec,
  localizeComponentSpec,
  normalizeA2UIToolSpec,
  schemaHash,
  type A2UIToolSpec,
} from '../../model/a2ui.js'
import { createSdkChatRunner } from '../agent/chatSdk.js'
import { safeJson } from './agent.js'
import type { GenerationDefaultsStore } from '../agent/generationDefaultsStore.js'

type LoadSdk = () => Promise<typeof import('@prismshadow/penguin-core')>

function fenceText(text: string): string {
  return text
    .replace(/^```(?:html)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim()
}

/**
 * 「AI 本地化」的提示词：只翻译给人看的文字，不许碰工具契约。
 *
 * 为什么单独一份（用户口径 2026-12-10）：不勾「HTML 整页」时界面是从 MCP 的
 * inputSchema 直接生成的，那些 title / description / enum 是**给 AI 看的英文**，
 * 用户看到的就是一屏英文。所以加一条路：结构照样由 schema 生成（key、类型、取值
 * 都不会错），只让模型把这些文字改成中文。
 */
function localizePrompt(toolName: string, schema: unknown): string {
  return [
    '你是界面文案的翻译器。',
    '下面这个工具的界面文案是英文的（给 AI 看的），请把它们翻译成**简体中文**。',
    '',
    '只输出 JSON，不要解释，不要 Markdown 代码围栏。',
    '结构固定为：',
    '{',
    '  "title": "工具的中文标题",',
    '  "description": "一句中文说明（可选）",',
    '  "fields": [',
    '    { "key": "与输入完全一致", "label": "中文标题", "description": "中文说明（可选）",',
    '      "options": [ { "value": "与输入完全一致", "label": "中文选项名" } ] }',
    '  ]',
    '}',
    '',
    '硬性规矩：',
    '- `key` 与 `options[].value` 必须**逐字照抄**输入，一个字符都不能改、不能翻译。',
    '- 只能填 `label` / `description` / `title` 这三样给人看的文字。',
    '- 每一个输入里出现的字段都要出现在输出里，不要漏、不要自己加新字段。',
    '- 专有名词（模型名、平台名、API 名、代码标识符）保持原文，不要硬译。',
    '- 描述要短，一句话说清这个参数干什么。',
    '',
    '工具名：' + toolName,
    '工具 inputSchema：',
    JSON.stringify(schema ?? {}, null, 2),
  ].join('\n')
}

function generatePrompt(toolName: string, schema: unknown, instruction?: string): string {
  return [
    '你是 A2UI 界面生成器。',
    '为一个 MCP 工具生成一整块可运行的单页 HTML 审批界面。',
    '',
    '要求：',
    '- 只输出 HTML，不要解释，不要 Markdown 代码围栏。',
    '- 用户会在 sandbox iframe 中打开它；允许外网图片和第三方脚本。',
    '- 页面通过 window.api.onContext(fn) 读取 { values, params, title, theme }。',
    '- 用户改参数时调用 window.api.setValues({...})；点确认不需要自己提交，宿主负责。',
    '- 页面加载完成后调用 window.api.ready()，高度变化调用 window.api.resize(height)。',
    '- 不要访问父页面，不要使用 localStorage / cookie（opaque origin 可能不可用）。',
    '- 界面要紧凑、可读，适合 400px 宽的面板。',
    '',
    '【必须使用宿主组件库，禁止原生控件】',
    '页面已经内联了宿主的组件库。下面这些自定义元素**自动**读取/回写参数值，',
    '你只要写标签，不用自己管 setValues，也不用自己画控件：',
    '',
    '  <plume-select name="字段名" label="标题" options="显示名::值,显示名::值" value="默认值"></plume-select>',
    '  <plume-slider name="字段名" label="标题" min="1" max="50" step="1" value="10" unit="秒"></plume-slider>',
    '  <plume-switch name="字段名" label="标题" value="false"></plume-switch>',
    '  <plume-input name="字段名" label="标题" placeholder="提示" type="text"></plume-input>',
    '  <plume-button variant="outline">重置</plume-button>',
    '',
    '硬性规矩：',
    '- **禁止**写原生 <select>、<input type="range">、<input type="checkbox">、<button>；',
    '  宿主组件库已经把下拉 / 滑块 / 开关 / 输入 / 按钮都提供了，用上面的标签。',
    '- 控件的 name 必须等于 inputSchema 里的属性名，否则值回写不到宿主。',
    '- 标题 / 说明这类静态文字直接写普通 HTML 标签即可，但颜色一律用主题变量：',
    '  var(--ui-ink)（正文）、var(--ui-ink-dim)（次要）、var(--ui-line)（描边）、',
    // 主题色白名单: 给模型的提示词正文，#fff / #333 是"不要这样写"的反例
    '  var(--ui-panel)（卡片底）、var(--ui-accent)（强调）。不要写死 #fff / #333 这类色值。',
    '- 需要自己画容器时，用 var(--ui-line) 描边 + var(--ui-panel) 底 + 12px 圆角，和宿主卡片同款。',
    '- 页面整体已跟随宿主明暗主题（<html class="dark">），不要自己判断明暗。',
    '',
    '【参数区】',
    '如果这个工具的参数很多、只需要「一个入口改全部参数」，可以直接写：',
    '  <plume-tool-param-group></plume-tool-param-group>',
    '它是一个摘要按钮，点开后由**主页面**弹出参数面板（不会被卡片宽度裁剪）。',
    '参数少且需要分组展示时，优先用上面的 plume-select / plume-slider 等逐个铺开。',
    '',
    '工具名：' + toolName,
    '工具 inputSchema：',
    JSON.stringify(schema ?? {}, null, 2),
    ...(instruction?.trim() ? ['', '额外要求：', instruction.trim()] : []),
  ].join('\n')
}

export function a2uiRoutes(
  store: A2UIStore,
  config: AgentConfigService,
  loadSdk?: LoadSdk,
  generationDefaults?: GenerationDefaultsStore,
): Hono {
  const app = new Hono()

  app.get('/api/agent/a2ui', async (c) => {
    return c.json({ ok: true, specs: await store.list() })
  })

  app.put('/api/agent/a2ui', async (c) => {
    const body = await safeJson(c)
    const spec = normalizeA2UIToolSpec(body)
    if (!spec) return c.json({ ok: false, error: 'A2UI 规格不合法' }, 400)
    const specs = await store.save(spec)
    return c.json({ ok: true, specs })
  })

  app.delete('/api/agent/a2ui/:toolName', async (c) => {
    const toolName = decodeURIComponent(c.req.param('toolName'))
    const specs = await store.remove(toolName)
    return c.json({ ok: true, specs })
  })

  app.post('/api/agent/a2ui/generate', async (c) => {
    const body = await safeJson(c)
    if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
    const toolName = typeof body.toolName === 'string' ? body.toolName.trim() : ''
    const mode = body.mode === 'html' ? 'html' : 'component'
    const schema = body.schema && typeof body.schema === 'object' ? body.schema : {}
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (!toolName) return c.json({ ok: false, error: '需要 toolName' }, 400)
    /** 不勾「HTML 整页」时，是否仍然让 AI 把界面文案翻成中文 */
    const localize = body.localize === true
    if (mode === 'component') {
      const base = buildComponentSpec(toolName, schema, title || undefined)
      if (!localize) return c.json({ ok: true, spec: base })
      // 本地化同样需要模型：没装 SDK 就明确报错，不悄悄给一份英文界面
      if (!loadSdk) {
        return c.json({ ok: false, error: '这个部署没有装入 Agent SDK，不能用 AI 翻译界面文案' }, 503)
      }
      const localized = await createSdkChatRunner({ config, loadSdk }).run(
        {
          messages: [{ role: 'user', content: localizePrompt(toolName, schema) }],
          ...(typeof body.provider === 'string' && body.provider ? { provider: body.provider } : {}),
          ...(typeof body.modelId === 'string' && body.modelId ? { model: body.modelId } : {}),
          maxTokens: 4000,
        },
        {},
      )
      if (localized.status !== 'completed' || !localized.text.trim()) {
        return c.json({ ok: false, error: localized.errorMessage || '界面文案翻译失败' }, 502)
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(fenceText(localized.text))
      } catch {
        return c.json({ ok: false, error: '模型没有返回合法的 JSON 文案' }, 502)
      }
      const spec = localizeComponentSpec(base, parsed)
      if (!spec) {
        return c.json({ ok: false, error: '模型返回的文案对不上任何字段，请重试' }, 502)
      }
      return c.json({ ok: true, spec })
    }
    if (!loadSdk) return c.json({ ok: false, error: '这个部署没有装入 Agent SDK，不能在线生成 HTML' }, 503)
    const runner = createSdkChatRunner({ config, loadSdk }).run
    const result = await runner(
      {
        messages: [
          {
            role: 'user',
            content: generatePrompt(
              toolName,
              schema,
              typeof body.instruction === 'string' ? body.instruction : undefined,
            ),
          },
        ],
        ...(typeof body.provider === 'string' && body.provider ? { provider: body.provider } : {}),
        ...(typeof body.modelId === 'string' && body.modelId ? { model: body.modelId } : {}),
        maxTokens: 6000,
      },
      {},
    )
    if (result.status !== 'completed' || !result.text.trim()) {
      return c.json({ ok: false, error: result.errorMessage || 'UI 生成失败' }, 502)
    }
    const html = fenceText(result.text)
    if (!html || !/<[a-z!/]/i.test(html)) {
      return c.json({ ok: false, error: '模型没有返回可用的 HTML' }, 502)
    }
    const spec: A2UIToolSpec = {
      version: 1,
      toolName,
      kind: 'html',
      ...(title ? { title } : {}),
      html,
      schemaHash: schemaHash(schema),
      runtimeVersion: A2UI_RUNTIME_VERSION,
      updatedAt: Date.now(),
    }
    return c.json({ ok: true, spec })
  })

  if (generationDefaults) {
    app.get('/api/agent/generation-defaults', async (c) => {
      return c.json({ ok: true, defaults: await generationDefaults.get() })
    })
    app.put('/api/agent/generation-defaults', async (c) => {
      const body = await safeJson(c)
      if (!body) return c.json({ ok: false, error: 'body 不是合法 JSON' }, 400)
      const defaults = await generationDefaults.save(body)
      return c.json({ ok: true, defaults })
    })
  }

  return app
}
