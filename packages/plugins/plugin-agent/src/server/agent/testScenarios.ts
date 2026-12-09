/**
 * test 模型的**场景表**（纯逻辑，零框架，可单测）。
 *
 * 用户口径（2026-12-01）：
 *   1. 多模型测试：模型列表里必须有多个模拟模型，**模型名就是它测的内容**
 *      （例如「多个工具持续执行」，选中就复现那种界面）；
 *   2. 通用路由模型：保留一个能按文本解析的模型，在对话里一句话就能调用任意场景。
 *   两套入口必须共用**同一份场景实现**，否则改一处、另一处不跟着变。
 *
 * 本文件只负责三件事：场景清单、模型名 ↔ 场景 key 的对应、路由文本里认场景。
 * 真正吐流（工具调用序列、节奏）由 testModel.ts 的视频脚本按这里的 key 播放。
 */

/** 一个场景：key 是稳定的内部标识，name 是**模型列表里显示的名字** */
export interface TestScenario {
  key: string
  name: string
  /** 一句话说明它测什么（设置页 / 调试页可展示；不参与请求） */
  description: string
  /** 路由模型里认这些别名（中文、英文、key 都认） */
  aliases: string[]
}

/**
 * 场景清单。
 *
 * 名字直接写「测什么」：用户在模型下拉里看到「测试 · 多工具连续执行」，
 * 不需要记指令、也不需要读文档就知道选它会看到什么。
 */
export const TEST_SCENARIOS: TestScenario[] = [
  {
    key: 'multi-tool',
    name: '测试 · 多工具连续执行',
    description: '连续发起多个工具调用，组内逐条出结果：调试工具组外层图标与展开后的行间距。',
    aliases: ['多工具', '连续工具', '多个工具', '多工具连续执行', 'multi-tool', 'multitool', 'tools'],
  },
  {
    key: 'image-read',
    name: '测试 · 读取图片',
    description: '调用 read_file 读一张图片：调试文件卡片的缩略图与点击预览。',
    aliases: ['图片', '读图片', '读取图片', '图片缩略图', 'image-read', 'image', 'readimage'],
  },
  {
    key: 'tool-failure',
    name: '测试 · 工具失败',
    description: '一条命令以非零退出码结束：调试失败图标、错误色与 Stack Trace。',
    aliases: ['失败', '工具失败', '报错', '错误', 'tool-failure', 'failure', 'fail', 'error'],
  },
  {
    key: 'stream-cut',
    name: '测试 · 断流',
    description: '首帧之后直接断开：调试网络中断时的提示与恢复。',
    aliases: ['断流', '中断', 'stream-cut', 'disconnect', 'cut'],
  },
  {
    key: 'ask-ui',
    name: '测试 · 通用询问卡',
    description: '调用 ask 弹出一张带选项的确认卡：调试 A2UI 询问、确认值回传与取消。',
    aliases: ['ask', '询问', '确认卡', '通用询问', 'ask-ui'],
  },
  {
    key: 'render-ui',
    name: '测试 · HTML 观察卡',
    description: '调用 render_ui 渲染一张 HTML 卡：调试不阻塞的观察卡、外网图片与第三方样式。',
    aliases: ['render', '渲染', 'html卡片', '观察卡', 'render-ui'],
  },
  {
    key: 'generation-approval',
    name: '测试 · 生成审批卡',
    description: '调用 generation_create 弹出生成确认卡：调试动作字段、价格和模型切换。',
    aliases: ['生成审批', '生成确认', 'generation', 'generation-approval'],
  },
]

/**
 * 通用路由模型的 id：保留它，作为「按文本解析场景」的入口。
 *
 * 用户口径（2026-12-01）：名字不要叫 test，改成「路由」—— 它干的就是按文本把请求
 * 分派到某个场景上。旧 id 仍认（见 LEGACY_ROUTER_MODEL_IDS），避免老配置里的会话失效。
 */
export const ROUTER_MODEL_ID = '路由'

/**
 * 测试模型所在的渠道名（配置里的 provider）。
 *
 * 放这里而不是 testModel.ts：运行时（runtime）要判断「这条会话是不是测试模型」，
 * 它不该 import 假端点模块（那个模块会拉 Hono 进来）。
 */
export const TEST_PROVIDER_ID = 'test'

/** 旧的路由模型 id：启动时从配置里清掉，界面上只留新名字 */
export const LEGACY_ROUTER_MODEL_IDS = ['test模型']

/** 所有「由本插件维护」的模型 id（新名字 + 旧名字），供配置清理用 */
export function managedTestModelIds(): string[] {
  return [ROUTER_MODEL_ID, ...LEGACY_ROUTER_MODEL_IDS]
}

/** 按模型 id 找场景（独立模型入口）；找不到返回 undefined */
export function scenarioOfModelId(modelId: string): TestScenario | undefined {
  const id = String(modelId ?? '').trim()
  if (!id) return undefined
  return TEST_SCENARIOS.find((s) => s.key === id || s.name === id)
}

/**
 * 从**路由模型的输入文本**里认出场景。
 *
 * 规则：每条 user 文本里找「别名 / key / 模型名」的最长命中（越长越具体）；
 * 都没命中返回 undefined（调用方回退到原来的 `::test …::` 指令解析）。
 */
export function scenarioOfText(text: string): TestScenario | undefined {
  const t = String(text ?? '').toLowerCase()
  if (!t.trim()) return undefined
  let best: { scenario: TestScenario; len: number } | undefined
  for (const s of TEST_SCENARIOS) {
    const words = [s.key, s.name, ...s.aliases].map((w) => w.toLowerCase())
    for (const w of words) {
      if (!w) continue
      if (t.includes(w) && (!best || w.length > best.len)) best = { scenario: s, len: w.length }
    }
  }
  return best?.scenario
}

/** 模型清单（启动时按它登记；路由模型排第一，下面才是各场景模型） */
export function testModelIds(): string[] {
  return [ROUTER_MODEL_ID, ...TEST_SCENARIOS.map((s) => s.name)]
}
