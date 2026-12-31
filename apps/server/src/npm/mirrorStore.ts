/**
 * mirrorStore —— NPM 下载镜像配置（增删改查 + 当前选中）的持久化与校验。
 *
 * 为什么要做镜像：不少网络环境直连 registry.npmjs.org 很慢，换国内/公共镜像能明显加速
 * 插件搜索、安装、更新与启动初始化。配置落在 `<数据目录>/npm-mirrors.json`，所有
 * NPM 访问（路由 / 更新检查 / 启动初始化）都通过 `activeUrl()` 取当前镜像。
 *
 * 写文件用 atomicWriteText：切换镜像与安装请求可能并发，不能读到半截 JSON。
 * 读改写走同一条 Promise 队列，避免两个并发管理操作互相覆盖。
 */
import { promises as fs } from 'node:fs'
import { atomicWriteJson } from '../store/atomicWrite.js'

export interface NpmMirror {
  id: string
  name: string
  url: string
}

export interface NpmMirrorConfig {
  mirrors: NpmMirror[]
  activeId: string
}

/** 用户可读的镜像操作错误（路由层转 400 / 404） */
export class NpmMirrorError extends Error {
  constructor(message: string, readonly status: 400 | 404 = 400) {
    super(message)
    this.name = 'NpmMirrorError'
  }
}

export const OFFICIAL_NPM_REGISTRY = 'https://registry.npmjs.org'

/** 默认镜像清单（首次使用 / 恢复默认）；只放实测提供标准 npm registry 协议的公网源 */
export const DEFAULT_NPM_MIRRORS: readonly NpmMirror[] = [
  { id: 'npmjs', name: 'npm 官方', url: OFFICIAL_NPM_REGISTRY },
  { id: 'npmmirror', name: '淘宝 npmmirror', url: 'https://registry.npmmirror.com' },
  { id: 'tencent', name: '腾讯云', url: 'https://mirrors.cloud.tencent.com/npm' },
  { id: 'huawei', name: '华为云', url: 'https://repo.huaweicloud.com/repository/npm' },
  { id: 'nju', name: '南京大学', url: 'https://repo.nju.edu.cn/npm' },
  { id: 'ctyun', name: '天翼云', url: 'https://mirrors.ctyun.cn/npm' },
  { id: 'npmjs-cloudflare', name: 'npm 官方（Cloudflare）', url: 'https://registry.npmjs.com' },
  { id: 'yarnpkg', name: 'Yarn（Cloudflare）', url: 'https://registry.yarnpkg.com' },
  { id: 'gitverse', name: 'GitVerse 镜像', url: 'https://npm-mirror.gitverse.ru' },
  { id: 'runflare', name: 'Runflare 镜像', url: 'https://mirror-npm.runflare.com' },
]

export const DEFAULT_ACTIVE_MIRROR_ID = 'npmjs'

/** 规范化镜像地址：只收 http/https，去掉末尾斜杠与查询/锚点 */
export function normalizeMirrorUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new NpmMirrorError('请填写镜像地址')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new NpmMirrorError('镜像地址不是合法 URL：' + trimmed)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new NpmMirrorError('镜像地址只支持 http:// 或 https://')
  }
  parsed.hash = ''
  parsed.search = ''
  return parsed.toString().replace(/\/+$/, '')
}

function hostOf(url: string): string {
  try { return new URL(url).host } catch { return url }
}

function cloneConfig(cfg: NpmMirrorConfig): NpmMirrorConfig {
  return { mirrors: cfg.mirrors.map((m) => ({ ...m })), activeId: cfg.activeId }
}

function defaults(): NpmMirrorConfig {
  return cloneConfig({
    mirrors: DEFAULT_NPM_MIRRORS.map((m) => ({ ...m })),
    activeId: DEFAULT_ACTIVE_MIRROR_ID,
  })
}

/** 把落盘内容洗成合法配置；完全不可用时返回 undefined */
function sanitize(raw: unknown): NpmMirrorConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as { mirrors?: unknown; activeId?: unknown }
  if (!Array.isArray(obj.mirrors)) return undefined
  const seenIds = new Set<string>()
  const seenUrls = new Set<string>()
  const mirrors: NpmMirror[] = []
  for (const item of obj.mirrors) {
    if (!item || typeof item !== 'object') continue
    const m = item as { id?: unknown; name?: unknown; url?: unknown }
    if (typeof m.id !== 'string' || !m.id.trim() || seenIds.has(m.id)) continue
    if (typeof m.url !== 'string') continue
    let url: string
    try { url = normalizeMirrorUrl(m.url) } catch { continue }
    if (seenUrls.has(url)) continue
    const id = m.id.trim()
    const name = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : hostOf(url)
    seenIds.add(id)
    seenUrls.add(url)
    mirrors.push({ id, name, url })
  }
  if (mirrors.length === 0) return undefined
  const activeId = typeof obj.activeId === 'string' && mirrors.some((m) => m.id === obj.activeId)
    ? obj.activeId
    : mirrors[0].id
  return { mirrors, activeId }
}

export interface NpmMirrorStore {
  readonly file: string
  /** 读当前配置（文件不存在 / 损坏时回落到默认镜像，返回副本） */
  read(): Promise<NpmMirrorConfig>
  /** 当前生效的镜像基址（末尾无斜杠） */
  activeUrl(): Promise<string>
  add(input: { name?: string; url: string }): Promise<NpmMirror>
  update(id: string, patch: { name?: string; url?: string }): Promise<NpmMirror>
  remove(id: string): Promise<void>
  select(id: string): Promise<NpmMirror>
  /** 恢复默认镜像清单，并选中默认镜像 */
  reset(): Promise<NpmMirrorConfig>
}

export function createNpmMirrorStore(file: string): NpmMirrorStore {
  let queue: Promise<unknown> = Promise.resolve()

  async function load(): Promise<NpmMirrorConfig> {
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as unknown
      return sanitize(parsed) ?? defaults()
    } catch {
      return defaults()
    }
  }

  async function save(cfg: NpmMirrorConfig): Promise<void> {
    await atomicWriteJson(file, cfg)
  }

  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const task = queue.then(fn)
    // 前一项失败不能卡死后面的队列
    queue = task.then(() => undefined, () => undefined)
    return task
  }

  async function read(): Promise<NpmMirrorConfig> {
    return cloneConfig(await load())
  }

  async function activeUrl(): Promise<string> {
    const cfg = await load()
    const active = cfg.mirrors.find((m) => m.id === cfg.activeId) ?? cfg.mirrors[0]
    return active?.url ?? OFFICIAL_NPM_REGISTRY
  }

  function add(input: { name?: string; url: string }): Promise<NpmMirror> {
    return exclusive(async () => {
      const cfg = await load()
      const url = normalizeMirrorUrl('' + (input.url ?? ''))
      if (cfg.mirrors.some((m) => m.url === url)) {
        throw new NpmMirrorError('这个镜像地址已经在列表里了')
      }
      const name = (input.name ?? '').trim() || hostOf(url)
      const mirror: NpmMirror = {
        id: 'mirror-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
        name,
        url,
      }
      cfg.mirrors.push(mirror)
      await save(cfg)
      return { ...mirror }
    })
  }

  function update(id: string, patch: { name?: string; url?: string }): Promise<NpmMirror> {
    return exclusive(async () => {
      const cfg = await load()
      const mirror = cfg.mirrors.find((m) => m.id === id)
      if (!mirror) throw new NpmMirrorError('镜像不存在', 404)
      if (patch.url !== undefined) {
        const url = normalizeMirrorUrl(patch.url)
        if (cfg.mirrors.some((m) => m.id !== id && m.url === url)) {
          throw new NpmMirrorError('这个镜像地址已经在列表里了')
        }
        mirror.url = url
      }
      if (patch.name !== undefined) mirror.name = patch.name.trim() || mirror.name
      await save(cfg)
      return { ...mirror }
    })
  }

  function remove(id: string): Promise<void> {
    return exclusive(async () => {
      const cfg = await load()
      if (!cfg.mirrors.some((m) => m.id === id)) throw new NpmMirrorError('镜像不存在', 404)
      if (cfg.mirrors.length <= 1) throw new NpmMirrorError('至少保留一个镜像；需要初始清单可点「恢复默认」')
      cfg.mirrors = cfg.mirrors.filter((m) => m.id !== id)
      if (cfg.activeId === id) cfg.activeId = cfg.mirrors[0].id
      await save(cfg)
    })
  }

  function select(id: string): Promise<NpmMirror> {
    return exclusive(async () => {
      const cfg = await load()
      const mirror = cfg.mirrors.find((m) => m.id === id)
      if (!mirror) throw new NpmMirrorError('镜像不存在', 404)
      cfg.activeId = id
      await save(cfg)
      return { ...mirror }
    })
  }

  function reset(): Promise<NpmMirrorConfig> {
    return exclusive(async () => {
      const cfg = defaults()
      await save(cfg)
      return cloneConfig(cfg)
    })
  }

  return { file, read, activeUrl, add, update, remove, select, reset }
}
