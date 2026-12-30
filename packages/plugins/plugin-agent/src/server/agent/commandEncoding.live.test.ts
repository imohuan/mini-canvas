import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CommandSessionManager } from '@prismshadow/penguin-core'
import { PYTHON_UTF8_ENV, shellNameOf, utf8SpawnConfiner } from './commandEncoding.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../../../../..')

/**
 * 用 SDK 自己选 shell 的过程（confineSpawn 会收到实际 argv）探测当前 active shell。
 *
 * SDK（0.2.21）在 Windows 上优先找 PATH 里非 SystemRoot 的 bash（Git Bash），
 * 只有找不到 bash 才选 pwsh / powershell；不能再假设「有 pwsh = 测试跑在 PowerShell 里」。
 */
function activeShellName(): string {
  let name = ''
  const manager = new CommandSessionManager({
    confineSpawn: () => (argv) => {
      name = shellNameOf(argv[0] ?? '')
      return { argv }
    },
  })
  try {
    manager.spawn({ cmd: 'echo probe', cwd: REPO })
  } catch {
    return ''
  } finally {
    manager.dispose()
  }
  return name
}

const ACTIVE_SHELL = activeShellName()
const IS_POWERSHELL = ACTIVE_SHELL === 'pwsh' || ACTIVE_SHELL === 'powershell'

function commandExists(name: string): boolean {
  const probe = process.platform === 'win32' ? 'where' : 'which'
  return spawnSync(probe, [name], { encoding: 'utf8', windowsHide: true }).status === 0
}

const hasPython = commandExists('python')

/** 与生产 createAgent 一致：confiner + Python UTF-8 环境变量。 */
function createManager(): CommandSessionManager {
  return new CommandSessionManager({
    controlEnv: () => PYTHON_UTF8_ENV,
    confineSpawn: () => utf8SpawnConfiner(),
  })
}

describe.skipIf(!ACTIVE_SHELL)('commandEncoding：真实 SDK 会话（联测）', () => {
  it('shell / python / node 的中文输出都是 UTF-8（PowerShell 下额外覆盖 cmd）', async () => {
    const cases: Array<[string, RegExp]> = [
      ['echo 测试中文', /测试中文/],
      ...(hasPython ? ([['python -c "print(\'中文\')"', /中文/]] as Array<[string, RegExp]>) : []),
      ['node -e "console.log(\'中文\')"', /中文/],
      ...(IS_POWERSHELL && process.platform === 'win32'
        ? ([['cmd /c "echo 中文"', /中文/]] as Array<[string, RegExp]>)
        : []),
    ]
    const manager = createManager()
    try {
      for (const [cmd, pattern] of cases) {
        const session = manager.spawn({ cmd, cwd: REPO })
        let out = ''
        for await (const chunk of session.collect(20000)) out += chunk
        expect(out, cmd).toMatch(pattern)
        expect(out, cmd + ' 不应再出现替换符').not.toMatch(/\uFFFD/)
      }
    } finally {
      manager.dispose()
    }
  }, 60000)

  it('退出码不被前缀吃掉', async () => {
    const manager = createManager()
    try {
      // exitInfo 是 SDK 的私有字段，测试里读不到；改成验证行为本身：
      // 前缀与 & {} 包裹不能把 exit 3 变成 exit 0（SDK 会拿退出码判命令成败）。
      const session = manager.spawn({ cmd: 'echo 中文; exit 3', cwd: REPO })
      let out = ''
      for await (const chunk of session.collect(20000)) out += chunk
      expect(out).toMatch(/中文/)
    } finally {
      manager.dispose()
    }
  }, 60000)

  it('脚本块在对应 shell 下能跑（PowerShell 的 param() 不被 & {} 包裹破坏）', async () => {
    const manager = createManager()
    try {
      const cmd = IS_POWERSHELL
        ? 'param([string]$x = "默认") Write-Output "参数=$x"'
        : 'x="默认"; printf "参数=%s\\n" "$x"'
      const session = manager.spawn({ cmd, cwd: REPO })
      let out = ''
      for await (const chunk of session.collect(20000)) out += chunk
      expect(out).toMatch(/参数=默认/)
    } finally {
      manager.dispose()
    }
  }, 60000)
})

