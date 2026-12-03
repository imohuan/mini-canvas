#!/usr/bin/env node
/**
 * provider 静态检查 + 示例回归。
 *
 * 用法：
 *   node .codex/skills/write-provider/scripts/check-provider.mjs <你的 provider.js> [更多文件...]
 *   node .codex/skills/write-provider/scripts/check-provider.mjs
 *
 * 不传文件时只检查技能自带的两个示例，并真的调一遍它们的 submit / poll。
 *
 * 检查的是「能静态看出来」的问题：语法、必填字段、参数声明、图标名、旧字段。
 * 真接口、真产物、真界面仍要在画布里跑一遍。
 */
import { access, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SKILL_ROOT = path.resolve(HERE, '..')

/** 图标名清单（与 /api/agent/icons 同源；离线时用这份） */
const ICON_KEYS = new Set([
  'deepseek', 'openai', 'claude', 'gemini', 'doubao', 'qwen', 'zhipu', 'kimi',
  'grok', 'minimax', 'hunyuan', 'wenxin', 'stepfun', 'yi', 'mistral', 'kling',
  'hailuo', 'runway', 'pika', 'sora', 'vidu', 'pixverse', 'luma', 'jimeng',
  'seedance', 'veo', 'dola', 'volcengine', 'moonshot', 'midjourney', 'custom',
])

const ICON_ALIASES = [
  [/火山引擎|火山|volcengine/i, 'volcengine'],
  [/豆包|doubao/i, 'doubao'],
  [/可灵|kling/i, 'kling'],
  [/海螺|hailuo/i, 'hailuo'],
  [/即梦|jimeng/i, 'jimeng'],
  [/通义|千问|qwen/i, 'qwen'],
  [/智谱|zhipu/i, 'zhipu'],
  [/混元|hunyuan/i, 'hunyuan'],
  [/文心|wenxin/i, 'wenxin'],
  [/阶跃|stepfun/i, 'stepfun'],
  [/零一|yi/i, 'yi'],
  [/月之暗面|moonshot|kimi/i, 'kimi'],
  [/自建网关|custom/i, 'custom'],
]

const FIELD_TYPES = new Set(['select', 'grid', 'string', 'text', 'number', 'boolean'])
const NODE_TYPES = new Set(['image', 'video', 'audio', 'text'])
const OLD_KINDS = new Set([
  'quality', 'resolution', 'background', 'count', 'camera', 'duration',
  'model', 'style', 'speaker', 'format', 'speed',
])
const ICON_MIME = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,/i

const problems = []
const notes = []

function fail(file, where, message) {
  problems.push({ file, where, message })
}

function note(file, where, message) {
  notes.push({ file, where, message })
}

/** 图标能不能认出来；返回原因或空串 */
function iconProblem(icon) {
  if (icon === undefined || icon === null) return ''
  if (typeof icon !== 'string') return 'icon 必须是字符串'
  const s = icon.trim()
  if (s === '') return 'icon 是空串，等于没写'
  if (s.startsWith('<svg')) {
    if (!/\bviewBox\s*=/.test(s) && !/\bwidth\s*=/.test(s)) return 'SVG 缺 viewBox（会按原始像素画）'
    if (/<script|foreignObject|javascript:|\son[a-z]+\s*=/i.test(s)) return 'SVG 含不安全内容，会被拒绝'
    return ''
  }
  if (s.startsWith('data:')) return ICON_MIME.test(s) ? '' : 'Base64 只认 png/jpeg/webp/gif/svg+xml'
  const key = s.toLowerCase()
  if (ICON_KEYS.has(key)) return ''
  for (const [re, k] of ICON_ALIASES) if (re.test(s)) return ''
  return '图标名认不出（用 GET /api/agent/icons/<写法> 确认），会退回按标题猜'
}

function checkSource(file, source) {
  const lines = source.split(/\r?\n/)
  let inBlock = false
  lines.forEach((line, i) => {
    const where = '第 ' + (i + 1) + ' 行'
    // 注释里提到字段名是正常的（文档就在旁边），只查真正会执行的代码
    let code = line
    if (inBlock) {
      const end = code.indexOf('*/')
      if (end === -1) return
      code = code.slice(end + 2)
      inBlock = false
    }
    // 单行块注释 / 跨行块注释都去掉
    code = code.replace(/\/\*[\s\S]*?\*\//g, (m) => '')
    const open = code.indexOf('/*')
    if (open !== -1) {
      inBlock = true
      code = code.slice(0, open)
    }
    code = code.replace(/\/\/.*$/, '')
    if (/\binput\.prompt\b(?!s)/.test(code)) {
      fail(file, where, 'input.prompt 不存在，请遍历 input.prompts 拼提示词')
    }
    if (/\bkind\s*:\s*['"]style['"]/.test(code)) {
      fail(file, where, "kind:'style' 会被底栏整条过滤，改用 type:'grid' 或 'select'")
    }
    const old = /\bkind\s*:\s*['"]([a-z]+)['"]/.exec(code)
    if (old && OLD_KINDS.has(old[1]) && old[1] !== 'style') {
      note(file, where, "kind:'" + old[1] + "' 已废弃，控件只看 type（不报错，但不起作用）")
    }
    if (/^\s*import\s+[^'"]*from\s+['"](?!node:)/.test(code)) {
      fail(file, where, '只允许 import Node 内置模块（以 node: 开头），相对路径和第三方包都会加载失败')
    }
  })
}

function checkProvider(file, p) {
  if (!p || typeof p !== 'object') return fail(file, '顶层', '没有导出对象')
  if (typeof p.id !== 'string' || p.id.trim() === '') fail(file, 'id', '必须是非空字符串')
  if (!Array.isArray(p.actions)) return fail(file, 'actions', '必须是数组')
  if (typeof p.submit !== 'function') fail(file, 'submit', '必须是函数')

  if (!p.title) note(file, 'provider', '没写 title，平台管理页会显示 id')
  if (!p.description) note(file, 'provider', '没写 description，平台卡片会空一行')
  const pIcon = iconProblem(p.icon)
  if (pIcon) fail(file, 'provider.icon', pIcon)

  const ids = new Set()
  const actionIds = new Set()
  for (const [i, a] of p.actions.entries()) {
    const where = 'actions[' + i + ']'
    if (!a || typeof a !== 'object') {
      fail(file, where, '不是对象')
      continue
    }
    if (typeof a.id !== 'string' || a.id === '') fail(file, where + '.id', '必须是非空字符串')
    else if (actionIds.has(a.id)) fail(file, where + '.id', '动作 id 重复：' + a.id)
    else actionIds.add(a.id)

    if (typeof a.title !== 'string' || a.title.trim() === '') {
      fail(file, where + '.title', '没写标题，下拉里会是空白（装载器不校验它）')
    } else if ([...a.title].length > 16) {
      note(file, where + '.title', '标题偏长，底栏可能截断：' + a.title)
    }

    const aIcon = iconProblem(a.icon)
    if (aIcon) fail(file, where + '.icon', aIcon)

    if (a.nodeTypes !== undefined) {
      if (!Array.isArray(a.nodeTypes) || a.nodeTypes.length === 0) {
        fail(file, where + '.nodeTypes', '要么不写（都适用），要么给非空数组')
      } else {
        for (const t of a.nodeTypes) {
          if (!NODE_TYPES.has(t)) fail(file, where + '.nodeTypes', '未知节点类型：' + t)
        }
      }
    }

    if (a.needsPrompt !== undefined && typeof a.needsPrompt !== 'boolean') {
      fail(file, where + '.needsPrompt', '必须是布尔值')
    }
    if (a.promptBinding !== undefined && !['none', 'text'].includes(a.promptBinding)) {
      fail(file, where + '.promptBinding', "只能是 'none' 或 'text'")
    }
    if (a.pollIntervalMs !== undefined && !(a.pollIntervalMs > 0)) {
      fail(file, where + '.pollIntervalMs', '必须是正数（毫秒）')
    }
    if (a.pollTimeoutMs !== undefined && !(a.pollTimeoutMs > 1000)) {
      note(file, where + '.pollTimeoutMs', '小于 1 秒，任务几乎一定会超时')
    }
    // 动作上可以直接挂 submit / poll / cancel（推荐），装载校验只要求平台级 submit 存在

    const fields = a.fields
    if (fields !== undefined && !Array.isArray(fields)) {
      fail(file, where + '.fields', '必须是数组')
    }
    const fieldKeys = new Set()
    for (const [j, f] of (fields || []).entries()) {
      const fw = where + '.fields[' + j + ']'
      if (!f || typeof f !== 'object') {
        fail(file, fw, '不是对象')
        continue
      }
      if (typeof f.key !== 'string' || f.key === '') fail(file, fw + '.key', '必须是非空字符串')
      else if (fieldKeys.has(f.key)) fail(file, fw + '.key', '参数 key 重复：' + f.key)
      else fieldKeys.add(f.key)
      if (f.label === undefined) note(file, fw + '.label', '没写 label，参数区会显示 key')
      if (!FIELD_TYPES.has(f.type)) {
        fail(file, fw + '.type', 'type 只能是 select / grid / string / text / number / boolean')
      }
      if (f.kind !== undefined && f.kind !== 'ratio') {
        note(file, fw + '.kind', "kind:'" + f.kind + "' 不生效，控件只看 type（ratio 除外）")
      }
      if ((f.type === 'select' || f.type === 'grid') && (!Array.isArray(f.options) || f.options.length === 0)) {
        fail(file, fw + '.options', f.type + ' 必须给 options')
      }
      if (f.type === 'number' && Array.isArray(f.options) && f.options.length === 0) {
        fail(file, fw + '.options', 'options 是空数组，会画成空网格')
      }
      if (
        f.default !== undefined &&
        Array.isArray(f.options) &&
        f.options.length > 0 &&
        (f.type === 'select' || f.type === 'grid' || f.type === 'number')
      ) {
        const vals = f.options.map((o) => o && o.value)
        // 数字档位常写成 '5' / 10 这种混用，字符串与数字按同值算
        const same = (a, b) => a === b || (a != null && b != null && String(a) === String(b))
        if (!vals.some((v) => same(v, f.default))) {
          note(file, fw + '.default', 'default 不在 options 的 value 里，选中态会空着')
        }
      }
      if (f.type === 'number' && f.min !== undefined && f.max !== undefined && f.min > f.max) {
        fail(file, fw, 'min 大于 max')
      }
    }

    for (const [j, t] of (a.templates || []).entries()) {
      const tw = where + '.templates[' + j + ']'
      if (!t || typeof t !== 'object') {
        fail(file, tw, '不是对象')
        continue
      }
      if (typeof t.id !== 'string' || t.id === '') fail(file, tw + '.id', '必须是非空字符串')
      if (!t.name) fail(file, tw + '.name', '预设需要名字')
      if (!t.prompt && !t.values) note(file, tw, '既没有 prompt 也没有 values，点它不会有变化')
      for (const k of Object.keys(t.values || {})) {
        if (fieldKeys.size > 0 && !fieldKeys.has(k)) {
          fail(file, tw + '.values.' + k, '这个键在 fields 里不存在')
        }
      }
    }

    if (a.panelHtml !== undefined && typeof a.panelHtml !== 'string') {
      fail(file, where + '.panelHtml', '必须是字符串')
    }
  }
}

async function loadProvider(file) {
  const source = await readFile(file, 'utf8')
  checkSource(file, source)
  // 与装载器一致：注入配置常量后用 data: URL 导入，顺便验证「自包含」
  const injected = 'const __mcProviderConfig = { accounts: [], values: {}, byId: {}, defaultId: "" };\n' + source
  const mod = await import('data:text/javascript,' + encodeURIComponent(injected))
  const candidate = mod.default ?? mod
  checkProvider(file, candidate)
  return candidate
}

/** 真的调一遍示例的 submit / poll（不碰网络） */
async function smokeExamples(example, demo) {
  const base = { canvasId: 'c', nodeId: 'n' }
  const echo = example.actions.find((a) => a.id === 'skill:echo')
  const r1 = await example.submit(echo, {
    ...base,
    actionId: echo.id,
    prompts: [{ type: 'prompt', value: '你好' }],
    values: { ratio: '1:1', count: 2 },
  })
  if (!r1 || r1.done !== true) fail('example-provider.js', 'skill:echo', '同步动作没有返回 { done: true }')
  else if (!String(r1.text || '').includes('你好')) {
    fail('example-provider.js', 'skill:echo', '没有读到 prompts 里的文字')
  }

  const delay = example.actions.find((a) => a.id === 'skill:delay')
  const r2 = await example.submit(delay, { ...base, actionId: delay.id })
  if (!r2 || typeof r2.taskId !== 'string') {
    fail('example-provider.js', 'skill:delay', '异步动作没有返回 taskId')
  } else {
    let out
    for (let i = 0; i < 5; i += 1) {
      out = await example.poll(r2.taskId, delay)
      if (!out || !out.status) {
        fail('example-provider.js', 'skill:delay', 'poll 没有返回 status')
        break
      }
      if (out.status === 'done') break
    }
    if (!out || out.status !== 'done') fail('example-provider.js', 'skill:delay', 'poll 没有收敛成 done')
  }

  const failAction = demo.actions.find((a) => a.id === 'full:fail')
  const r3 = await demo.submit(failAction, { ...base, actionId: failAction.id })
  if (!r3 || typeof r3.error !== 'string') fail('demo-provider.js', 'full:fail', '失败分支没有返回 { error }')

  const asyncAction = demo.actions.find((a) => a.id === 'full:async')
  const r4 = await demo.submit(asyncAction, {
    ...base,
    actionId: asyncAction.id,
    prompts: [{ type: 'prompt', value: '一张海报' }],
    values: { ratio: '16:9', quality: 'hd' },
  })
  if (!r4 || typeof r4.taskId !== 'string') {
    fail('demo-provider.js', 'full:async', '异步动作没有返回 taskId')
  } else {
    let out
    let sawWaiting = false
    for (let i = 0; i < 10; i += 1) {
      out = await demo.poll(r4.taskId, asyncAction)
      if (out && out.waiting) sawWaiting = true
      if (out && out.status === 'done') break
    }
    if (!out || out.status !== 'done') fail('demo-provider.js', 'full:async', 'poll 没有收敛成 done')
    if (!sawWaiting) note('demo-provider.js', 'full:async', '没有出现 waiting 帧，检查示例是否被改动')
    if (out && out.status === 'done' && (!out.urls || out.urls.length === 0)) {
      fail('demo-provider.js', 'full:async', 'done 却没有 urls')
    }
  }

  const async2 = demo.actions.find((a) => a.id === 'full:async')
  const r5 = await demo.submit(async2, { ...base, actionId: async2.id, values: {} })
  if (r5 && r5.taskId) {
    await demo.cancel(r5.taskId, async2)
    const after = await demo.poll(r5.taskId, async2)
    if (!after || after.status !== 'error') {
      note('demo-provider.js', 'full:async', '取消后 poll 仍不是 error（示例里通常应报任务不存在）')
    }
  }
}

function report() {
  for (const { file, where, message } of problems) {
    console.log('✗ ' + file + ' · ' + where + '：' + message)
  }
  for (const { file, where, message } of notes) {
    console.log('· ' + file + ' · ' + where + '：' + message)
  }
  if (problems.length === 0) {
    console.log('\n通过：没有发现硬错误' + (notes.length ? '（' + notes.length + ' 条提醒）' : '') + '。')
    return 0
  }
  console.log('\n失败：' + problems.length + ' 个硬错误需要先修。')
  return 1
}

/**
 * 文档互链自检：SKILL.md 和 references 里写的 ./xxx.md 必须真的存在。
 * 用户 2026-12-03 的要求：技能要「规范、遵循流程」，文档断链就是流程断了。
 */
async function checkDocLinks() {
  const refDir = path.join(SKILL_ROOT, 'references')
  let names = []
  try {
    names = (await readdir(refDir)).filter((n) => n.endsWith('.md'))
  } catch {
    return
  }
  const docs = [path.join(SKILL_ROOT, 'SKILL.md'), ...names.map((n) => path.join(refDir, n))]
  const cache = new Map()
  const exists = async (p) => {
    if (!cache.has(p)) cache.set(p, await access(p).then(() => true, () => false))
    return cache.get(p)
  }
  for (const file of docs) {
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch {
      continue
    }
    const re = /\]\((\.{1,2}\/[^)#\s]+\.md)\)/g
    for (const m of text.matchAll(re)) {
      const target = path.resolve(path.dirname(file), m[1])
      if (!(await exists(target))) fail(path.basename(file), '链接', '指向不存在的文档：' + m[1])
    }
  }
}

async function main() {
  const args = process.argv.slice(2)
  await checkDocLinks()
  if (args.length === 0) {
    console.log('检查技能自带示例…')
    const example = await loadProvider(path.join(SKILL_ROOT, 'references', 'example-provider.js')).catch((err) => {
      fail('example-provider.js', '加载', err instanceof Error ? err.message : String(err))
      return undefined
    })
    const demo = await loadProvider(path.join(SKILL_ROOT, 'references', 'demo-provider.js')).catch((err) => {
      fail('demo-provider.js', '加载', err instanceof Error ? err.message : String(err))
      return undefined
    })
    if (example && demo) {
      await smokeExamples(example, demo).catch((err) => {
        fail('示例', '调用', err instanceof Error ? err.message : String(err))
      })
    }
  } else {
    for (const file of args) {
      const abs = path.resolve(process.cwd(), file)
      console.log('检查 ' + abs)
      await loadProvider(abs).catch((err) => {
        fail(path.basename(abs), '加载', err instanceof Error ? err.message : String(err))
      })
    }
  }
  process.exitCode = report()
}

main()
