# 用 npx skills 安装这份技能

本目录是一个标准 Agent Skill：一个文件夹 + 一个带 YAML 头的 `SKILL.md`，
外加 `references/` 和 `scripts/`。Vercel 的 `skills` CLI 能直接发现并安装它。

## 一、安装

默认装到**当前项目**，从仓库根目录执行：

```bash
# 先看仓库里有哪些技能
npx skills add imohuan/mini-canvas --list

# 只装这一份
npx skills add imohuan/mini-canvas --skill write-provider

# 选目标 agent（codex / claude-code / cursor / opencode…）
npx skills add imohuan/mini-canvas --skill write-provider -a codex

# 装成全局，所有项目都能用
npx skills add imohuan/mini-canvas --skill write-provider -g
```

本地改完想先试装，来源换成目录：

```bash
npx skills add ./.codex/skills/write-provider
```

需要 Node.js 22.20 以上。

## 二、为什么放这里就能被发现

`skills` CLI 会在仓库里这些容器目录下找 `SKILL.md`（最多三层）：
仓库根、`skills/`、`.agents/skills/`、`.claude/skills/`、`.codex/skills/`、
`.cursor/skills/` 等。

`.codex/skills/write-provider/SKILL.md` 正好在 `.codex/skills/` 下，不用额外配置。
实测 `npx skills add . --list` 能列出仓库里的三份技能。

如果以后把技能挪到别处，在仓库根放一个 `skills.sh.json` 指过去：

```json
{
  "paths": ["./tools/skills"]
}
```

## 三、安装后落在哪

| 范围 | 位置 |
| --- | --- |
| 项目 | `./.agents/skills/<name>`，再按 agent 建软链 |
| 全局 | 用户目录下的技能目录（`~/.codex/skills` 等） |
| Codex 链接 | `.codex/skills/<name>` |

默认用软链，改一处所有 agent 都更新。软链不被支持时加 `--copy` 复制一份。

## 四、常用命令

```bash
npx skills list                    # 看已经装了什么
npx skills check                   # 看有没有更新
npx skills update write-provider   # 更新
npx skills remove write-provider   # 卸载
npx skills use imohuan/mini-canvas@write-provider   # 不安装，只生成提示词
```

## 五、仓库里改了技能之后

1. 改 `.codex/skills/write-provider/` 下的文件。
2. 跑 `node .codex/skills/write-provider/scripts/check-provider.mjs` 检查示例。
3. 提交推送。
4. 别人执行 `npx skills update write-provider` 就能拿到新版本。

`skills list` 会比对内容哈希；本地改过没提交的技能会标成 `has local changes`。

## 六、常见问题

| 现象 | 原因 / 处理 |
| --- | --- |
| `No skills found` | 目录不在标准位置，或 `SKILL.md` 缺 YAML 头 |
| 列出的是旧描述 | `description` 改完要重新 `add` / `update` |
| 同名技能被覆盖 | 加 `--rename <新名字>` 改装成另一个名字 |
| 装完 agent 里没有 | 确认安装时选了对应 agent（`-a codex`），或看 `skills list` 的输出 |
| 需要 Node 22+ | 版本太低会直接报错，升级 Node 即可 |

## 七、这份技能的目录结构

```text
.codex/skills/write-provider/
├── SKILL.md                         主文档：六步流程、红线、合格清单
├── scripts/
│   └── check-provider.mjs           静态检查 + 示例回归
└── references/
    ├── example-provider.js          最小可跑示例（先抄这个）
    ├── demo-provider.js             全功能演示（参数 / 面板 / 异步 / 取消）
    ├── api-research.md              先调查接口：文档、模型目录、状态机、调用记录
    ├── pricing.md                   价格：按次 / 按秒 / 按 token、人民币、档位缺项
    ├── naming-and-icons.md          名字、描述、图标
    ├── fields.md                    参数控件、预设、columns、ratio
    ├── panel-html.md                panelHtml 面板
    ├── execution.md                 同步 / 异步 / 进度 / 取消
    ├── config-and-accounts.md       config、多账号、密钥
    ├── icon-names.md                图标名清单
    ├── icon-resolution.md           图标判定的实现细节
    └── install-with-skills-cli.md   本文件
```
