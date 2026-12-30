/**
 * 系统 tar 调用的兼容层。
 *
 * 为什么需要：Windows 上常见的 tar 有两种：
 * - Git Bash / MSYS 带的 GNU tar：看到 `C:\...` 或 `D:/...` 会当成「远程主机:路径」，
 *   报 `Cannot connect to C: resolve failed`；必须加 `--force-local` 并把反斜杠归一成正斜杠；
 * - Windows 自带的 bsdtar：原生认 Windows 路径，但不接受 `--force-local`（会直接报未知选项）。
 *
 * 所以先探测 tar 实现，再决定是否加 `--force-local`，并统一把盘符路径转成 `/`。
 * 生产解包（npmClient.extractTarball）与测试打包共用这一份，避免两边行为不一致。
 */
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

let gnuTarCache: boolean | undefined

/** 当前 PATH 上的 tar 是不是 GNU tar（只探测一次） */
export function isGnuTar(): boolean {
  if (gnuTarCache !== undefined) return gnuTarCache
  try {
    const out = execFileSync('tar', ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })
    gnuTarCache = /GNU tar/i.test(out)
  } catch {
    gnuTarCache = false
  }
  return gnuTarCache
}

/** Windows 盘符路径 / UNC 路径转正斜杠：GNU tar 不认带反斜杠的 `-C` 路径 */
function normalizeTarArg(arg: string): string {
  if (/^[A-Za-z]:\\/.test(arg) || arg.startsWith('\\\\')) return arg.replace(/\\/g, '/')
  return arg
}

/** 补齐兼容参数后的 tar argv（GNU tar 需要 `--force-local`） */
export function tarArgv(args: string[]): string[] {
  const normalized = args.map(normalizeTarArg)
  return isGnuTar() ? ['--force-local', ...normalized] : normalized
}

/** 调系统 tar（自动处理 GNU tar / bsdtar 的路径与选项差异） */
export async function runTar(
  args: string[],
  opts: { cwd?: string } = {},
): Promise<{ stdout: string; stderr: string }> {
  const result = (await execFileAsync('tar', tarArgv(args), {
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  })) as { stdout?: string; stderr?: string }
  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}
