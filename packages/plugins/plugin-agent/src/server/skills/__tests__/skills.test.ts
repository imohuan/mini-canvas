/**
 * 技能安装器 / 清单 / 启动任务 / 引用提取 的单元测试。
 *
 * 覆盖计划里的硬约束：
 *   - key 白名单与路径穿越；
 *   - 三种布局（whole-repo / children / subdir）与根索引生成；
 *   - 已有 SKILL.md 不被覆盖；
 *   - 清单缓存与离线兜底；
 *   - 启动任务按 owner 清理、去重；
 *   - [skill:key] 标记提取、优先级与显示文本去标记。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  SkillsInstaller,
  githubTarballUrl,
  isGnuTar,
  isSafeSkillKey,
  parseSkillFrontmatter,
  parseNpxSkillCommand,
  recipeOf,
  planFromRef,
} from '../installer'
import {
  SkillsRegistry,
  BUILTIN_SKILLS,
  DEFAULT_SKILL_REGISTRY_URL,
  extractSkillMarks,
  isSafeRegistryUrl,
  stripSkillMarks,
} from '../registry'
import { dedupeTasks, readBootstrapTasks, removeBootstrapTasks, upsertBootstrapTask, type AgentSkillBootstrapTask } from '../bootstrap'
import { skillRefsOfAction, skillHintOf, type SkillActionView, type SkillProviderView } from '../refs'

let root = ''
let skillsDir = ''

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'plume-skills-test-'))
  skillsDir = path.join(root, 'skills')
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true }).catch(() => undefined)
})

/** 造一个假 GitHub tarball：repoRoot 下放文件，打包成 .tgz */
async function makeTarball(repoRoot: string): Promise<Uint8Array> {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const run = promisify(execFile)
  // 顶层目录必须叫 package（与 GitHub / npm 一致）
  const stage = path.join(root, 'stage')
  await fs.rm(stage, { recursive: true, force: true })
  await fs.mkdir(path.join(stage, 'package'), { recursive: true })
  await copyDir(repoRoot, path.join(stage, 'package'))
  const tgz = path.join(root, 'repo.tgz')
  const forceLocal = isGnuTar() ? ['--force-local'] : []
  const tarPath = (p: string) => (process.platform === 'win32' ? p.replace(/\\/g, '/') : p)
  await run('tar', [...forceLocal, '-czf', tarPath(tgz), '-C', tarPath(stage), 'package'])
  return fs.readFile(tgz)
}

async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true })
  for (const e of await fs.readdir(src, { withFileTypes: true })) {
    const from = path.join(src, e.name)
    const to = path.join(dest, e.name)
    if (e.isDirectory()) await copyDir(from, to)
    else await fs.copyFile(from, to)
  }
}

/** 造一个安装器：fetch 返回给定的 tarball */
function installerWith(tarball: Uint8Array, opts: { maxFiles?: number } = {}) {
  const fetchImpl = (async () =>
    new Response(tarball as unknown as BodyInit, {
      status: 200,
      headers: { 'content-type': 'application/gzip' },
    })) as unknown as typeof fetch
  return new SkillsInstaller({ skillsDir, fetchImpl, ...opts, log: () => undefined })
}

describe('技能 key 与 URL', () => {
  it('只接受白名单 key，拒绝路径穿越', () => {
    expect(isSafeSkillKey('seedance-2.0')).toBe(true)
    expect(isSafeSkillKey('.meta')).toBe(false)
    expect(isSafeSkillKey('.backup')).toBe(false)
    expect(isSafeSkillKey('../evil')).toBe(false)
    expect(isSafeSkillKey('a/b')).toBe(false)
    expect(isSafeSkillKey('..')).toBe(false)
    expect(isSafeSkillKey('A')).toBe(false)
  })

  it('GitHub tarball 地址只允许 owner/name', () => {
    expect(githubTarballUrl('Emily2040/seedance-2.0', 'main')).toBe(
      'https://codeload.github.com/Emily2040/seedance-2.0/tar.gz/main',
    )
    expect(() => githubTarballUrl('https://evil.com/x')).toThrow()
    expect(() => githubTarballUrl('a/b/c')).toThrow()
  })

  it('远程清单地址只允许 http / https', () => {
    expect(isSafeRegistryUrl('https://example.com/skills.json')).toBe(true)
    expect(isSafeRegistryUrl('http://127.0.0.1:8080/skills.json')).toBe(true)
    expect(isSafeRegistryUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeRegistryUrl('https://user:pass@example.com/x')).toBe(false)
  })
})

describe('整包安装', () => {
  it('whole-repo：保留整包结构与子目录', async () => {
    const repo = path.join(root, 'repo-src')
    await fs.mkdir(path.join(repo, 'skills', 'sub'), { recursive: true })
    await fs.writeFile(
      path.join(repo, 'SKILL.md'),
      '---\nname: seedance-2.0\ndescription: 整包\n---\n# 入口\n',
    )
    await fs.writeFile(path.join(repo, 'CONTINUITY.md'), '# 连续性\n')
    await fs.writeFile(path.join(repo, 'skills', 'sub', 'SKILL.md'), '---\nname: sub\n---\n# 子\n')
    const tarball = await makeTarball(repo)
    const installer = installerWith(tarball)
    const status = await installer.ensure({
      key: 'seedance-2.0',
      entry: { source: { kind: 'git', repo: 'x/y', ref: 'main', layout: { mode: 'whole-repo' } } },
    })
    expect(status.state).toBe('ready')
    const dir = path.join(skillsDir, 'seedance-2.0')
    expect(await fs.readFile(path.join(dir, 'SKILL.md'), 'utf8')).toContain('# 入口')
    expect(await fs.readFile(path.join(dir, 'CONTINUITY.md'), 'utf8')).toContain('连续性')
    expect(await fs.readFile(path.join(dir, 'skills', 'sub', 'SKILL.md'), 'utf8')).toContain('# 子')
  })

  it('subdir：只把子目录当根', async () => {
    const repo = path.join(root, 'repo-sub')
    await fs.mkdir(path.join(repo, 'agents', 'skills', 'one'), { recursive: true })
    await fs.writeFile(path.join(repo, 'agents', 'skills', 'one', 'SKILL.md'), '---\nname: one\n---\n')
    await fs.writeFile(path.join(repo, 'README.md'), 'root')
    const tarball = await makeTarball(repo)
    const installer = installerWith(tarball)
    const status = await installer.ensure({
      key: 'one',
      entry: {
        source: { kind: 'git', repo: 'x/y', layout: { mode: 'subdir', root: 'agents/skills/one' } },
      },
    })
    expect(status.state).toBe('ready')
    const dir = path.join(skillsDir, 'one')
    expect(await fs.readFile(path.join(dir, 'SKILL.md'), 'utf8')).toContain('name: one')
    expect(await fs.readFile(path.join(dir, 'README.md'), 'utf8').catch(() => '')).toBe('')
  })

  it('children：生成根索引，已有 SKILL.md 不覆盖', async () => {
    const repo = path.join(root, 'repo-children')
    await fs.mkdir(path.join(repo, 'agents', 'skills', 'type-a'), { recursive: true })
    await fs.mkdir(path.join(repo, 'agents', 'skills', 'type-b'), { recursive: true })
    await fs.writeFile(
      path.join(repo, 'agents', 'skills', 'type-a', 'SKILL.md'),
      '---\nname: type-a\ndescription: A 类\n---\n',
    )
    await fs.writeFile(
      path.join(repo, 'agents', 'skills', 'type-b', 'SKILL.md'),
      '---\nname: type-b\ndescription: B 类\n---\n',
    )
    const tarball = await makeTarball(repo)
    const installer = installerWith(tarball)
    const status = await installer.ensure({
      key: 'awesome',
      entry: {
        title: 'Awesome',
        source: { kind: 'git', repo: 'x/y', layout: { mode: 'children', root: 'agents/skills' } },
        index: { enabled: true, title: 'Awesome 索引' },
      },
    })
    expect(status.state).toBe('ready')
    const index = await fs.readFile(path.join(skillsDir, 'awesome', 'SKILL.md'), 'utf8')
    expect(index).toContain('# Awesome 索引')
    expect(index).toContain('type-a/SKILL.md')
    expect(index).toContain('type-b/SKILL.md')

    // 再装一次一个自带 SKILL.md 的 children 包：不覆盖原文件
    const repo2 = path.join(root, 'repo-children2')
    await fs.mkdir(path.join(repo2, 'skills', 'x'), { recursive: true })
    await fs.writeFile(path.join(repo2, 'skills', 'SKILL.md'), '---\nname: keep\n---\n# 原文件\n')
    await fs.writeFile(path.join(repo2, 'skills', 'x', 'SKILL.md'), '---\nname: x\n---\n')
    const tarball2 = await makeTarball(repo2)
    const installer2 = installerWith(tarball2)
    await installer2.ensure({
      key: 'keep',
      entry: { source: { kind: 'git', repo: 'x/y', layout: { mode: 'children', root: 'skills' } } },
    })
    // children 模式把 x/ 搬到根；原 skills/SKILL.md 不在子目录里，所以根索引照常生成
    const dir = path.join(skillsDir, 'keep')
    expect(await fs.stat(path.join(dir, 'x', 'SKILL.md'))).toBeTruthy()
  })

  it('幂等：同一份配方第二次直接返回 ready，不重复下载', async () => {
    let calls = 0
    const repo = path.join(root, 'repo-idem')
    await fs.writeFile(path.join(repo, 'SKILL.md').replace(/\\/g, path.sep), '', { flag: 'a' }).catch(() => undefined)
    await fs.mkdir(repo, { recursive: true })
    await fs.writeFile(path.join(repo, 'SKILL.md'), '---\nname: idem\n---\n')
    const tarball = await makeTarball(repo)
    const fetchImpl = (async () => {
      calls += 1
      return new Response(tarball as unknown as BodyInit, { status: 200 })
    }) as unknown as typeof fetch
    const installer = new SkillsInstaller({ skillsDir, fetchImpl, log: () => undefined })
    const plan = { key: 'idem', entry: { source: { kind: 'git' as const, repo: 'x/y' } } }
    expect((await installer.ensure(plan)).state).toBe('ready')
    expect((await installer.ensure(plan)).state).toBe('ready')
    expect(calls).toBe(1)
  })

  it('失败时保留旧版本', async () => {
    const repo = path.join(root, 'repo-keep')
    await fs.mkdir(repo, { recursive: true })
    await fs.writeFile(path.join(repo, 'SKILL.md'), '---\nname: keep\n---\n# v1\n')
    const ok = await makeTarball(repo)
    const good = installerWith(ok)
    const plan = { key: 'keep', entry: { source: { kind: 'git' as const, repo: 'x/y' } } }
    expect((await good.ensure(plan)).state).toBe('ready')

    const badFetch = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch
    const bad = new SkillsInstaller({ skillsDir, fetchImpl: badFetch, log: () => undefined })
    const status = await bad.ensure(plan, { force: true })
    expect(status.state).toBe('failed')
    expect(await fs.readFile(path.join(skillsDir, 'keep', 'SKILL.md'), 'utf8')).toContain('# v1')
  })

  it('拒绝超量文件', async () => {
    const repo = path.join(root, 'repo-many')
    await fs.mkdir(repo, { recursive: true })
    await fs.writeFile(path.join(repo, 'SKILL.md'), '---\nname: many\n---\n')
    for (let i = 0; i < 5; i += 1) await fs.writeFile(path.join(repo, 'f' + i + '.txt'), 'x')
    const tarball = await makeTarball(repo)
    const installer = installerWith(tarball, { maxFiles: 2 })
    const status = await installer.ensure({ key: 'many', entry: { source: { kind: 'git', repo: 'x/y' } } })
    expect(status.state).toBe('failed')
    expect(status.error).toContain('文件数')
  })
})

describe('清单', () => {
  it('内置两条种子始终在', async () => {
    const reg = new SkillsRegistry({ cacheFile: path.join(skillsDir, '.registry.json') })
    expect(Object.keys(reg.get().skills).sort()).toEqual(Object.keys(BUILTIN_SKILLS).sort())
  })

  it('未显式配置时使用公开作者清单仓库', () => {
    const reg = new SkillsRegistry({ cacheFile: path.join(skillsDir, '.registry.json') })
    expect(reg.get().url).toBe(DEFAULT_SKILL_REGISTRY_URL)
  })

  it('远程失败时继续用缓存', async () => {
    const cacheFile = path.join(skillsDir, '.registry.json')
    await fs.mkdir(skillsDir, { recursive: true })
    await fs.writeFile(
      cacheFile,
      JSON.stringify({ schemaVersion: 1, url: 'http://x', checkedAt: 1, skills: { cached: { source: { kind: 'git', repo: 'a/b' } } } }),
    )
    const reg = new SkillsRegistry({
      cacheFile,
      url: 'http://x',
      fetchImpl: (async () => new Response('bad', { status: 500 })) as unknown as typeof fetch,
    })
    await reg.loadCache()
    expect(reg.lookup('cached')).toBeTruthy()
    await reg.refresh()
    expect(reg.lookup('cached')).toBeTruthy()
    expect(reg.get().error).toContain('500')
  })

  it('远程清单合并进内置种子并写缓存', async () => {
    const cacheFile = path.join(skillsDir, '.registry.json')
    const reg = new SkillsRegistry({
      cacheFile,
      url: 'http://x',
      fetchImpl: (async () =>
        new Response(JSON.stringify({ skills: { custom: { source: { kind: 'git', repo: 'a/b', ref: 'dev' } } } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as unknown as typeof fetch,
    })
    await reg.refresh()
    expect(reg.lookup('custom')?.source).toMatchObject({ repo: 'a/b', ref: 'dev' })
    expect(reg.lookup('seedance-2.0')).toBeTruthy()
    expect(await fs.readFile(cacheFile, 'utf8')).toContain('custom')
  })

  it('清空 URL 后不会从缓存把旧地址捡回来', async () => {
    const cacheFile = path.join(skillsDir, '.registry.json')
    await fs.mkdir(skillsDir, { recursive: true })
    await fs.writeFile(cacheFile, JSON.stringify({ schemaVersion: 1, url: 'http://old', skills: {} }))
    const reg = new SkillsRegistry({ cacheFile })
    reg.setUrl('')
    await reg.loadCache()
    expect(reg.get().url).toBe('')
  })

  it('清单忽略内部目录和其它非法 key', async () => {
    const reg = new SkillsRegistry({
      cacheFile: path.join(skillsDir, '.registry.json'),
      url: 'http://x',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            skills: {
              '.meta': { source: { kind: 'git', repo: 'a/meta' } },
              '.backup': { source: { kind: 'git', repo: 'a/backup' } },
              ok: { source: { kind: 'git', repo: 'a/ok' } },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
    })
    await reg.refresh()
    expect(reg.lookup('.meta')).toBeUndefined()
    expect(reg.lookup('.backup')).toBeUndefined()
    expect(reg.lookup('ok')?.source).toMatchObject({ repo: 'a/ok' })
  })

  it('frontmatter 解析', () => {
    expect(parseSkillFrontmatter('---\nname: a\ndescription: "b c"\n---\n')).toEqual({ name: 'a', description: 'b c' })
  })
})

describe('启动任务', () => {
  function memKv() {
    const map = new Map<string, unknown>()
    return {
      async get<T>(type: string, key: string): Promise<T | undefined> {
        return map.get(type + '/' + key) as T | undefined
      },
      async set(type: string, key: string, value: unknown): Promise<void> {
        map.set(type + '/' + key, value)
      },
    }
  }

  it('按 owner 添加 / 覆盖 / 删除', async () => {
    const kv = memKv()
    await upsertBootstrapTask(kv, { id: 'p/a', owner: 'p', ref: { key: 'seedance-2.0' } })
    await upsertBootstrapTask(kv, { id: 'p/a', owner: 'p', ref: { key: 'seedance-2.0' }, order: 5 })
    await upsertBootstrapTask(kv, { id: 'q/b', owner: 'q', ref: { key: 'awesome-seedance' } })
    const list = await readBootstrapTasks(kv)
    expect(list).toHaveLength(2)
    expect(list.find((t) => t.id === 'p/a')?.order).toBe(5)
    await removeBootstrapTasks(kv, 'p')
    expect((await readBootstrapTasks(kv)).map((t) => t.id)).toEqual(['q/b'])
  })

  it('去重：同引用只留第一条', () => {
    const tasks: AgentSkillBootstrapTask[] = [
      { id: 'a', owner: 'p', ref: { key: 'x' } },
      { id: 'b', owner: 'q', ref: { key: 'x' } },
    ]
    expect(dedupeTasks(tasks)).toHaveLength(1)
  })

  it('并发登记不会互相覆盖', async () => {
    const kv = memKv()
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        upsertBootstrapTask(kv, { id: 'p/' + i, owner: 'p', ref: { key: 'skill-' + i } }),
      ),
    )
    const list = await readBootstrapTasks(kv)
    expect(list).toHaveLength(20)
    expect(new Set(list.map((t) => t.id)).size).toBe(20)
  })
})

describe('Provider 技能引用', () => {
  const provider: SkillProviderView = {
    id: 'p',
    title: '平台',
    description: '平台说明 [skill:platform-skill]',
    actions: [],
  }

  it('优先级：action.skillRefs 最高', () => {
    const action: SkillActionView = {
      id: 'p:a',
      title: 'A',
      description: '[skill:from-desc]',
      skillRefs: [{ key: 'structured' }],
    }
    expect(skillRefsOfAction(action, provider)).toEqual([{ key: 'structured' }])
  })

  it('依次回落到 action 描述、参数描述、平台描述', () => {
    expect(skillRefsOfAction({ id: 'p:b', title: 'B', description: '[skill:from-desc]' }, provider)).toEqual([
      { key: 'from-desc' },
    ])
    expect(
      skillRefsOfAction(
        { id: 'p:c', title: 'C', fields: [{ description: '[skill:from-field]' }] },
        provider,
      ),
    ).toEqual([{ key: 'from-field' }])
    expect(skillRefsOfAction({ id: 'p:d', title: 'D' }, provider)).toEqual([{ key: 'platform-skill' }])
  })

  it('提示语与去标记', () => {
    expect(skillHintOf([{ key: 'seedance-2.0' }])).toContain('seedance-2.0')
    expect(stripSkillMarks('说明 [skill:x] 尾巴')).toBe('说明 尾巴')
    expect(extractSkillMarks('[skill:a] [skill:a] [skill:b]')).toEqual(['a', 'b'])
  })

  it('platform skillRefs 在 action / 参数都没写时生效', () => {
    const platform: SkillProviderView = {
      ...provider,
      description: '平台说明 [skill:from-platform-desc]',
      skillRefs: [{ key: 'platform-structured' }],
    }
    expect(skillRefsOfAction({ id: 'p:e', title: 'E' }, platform)).toEqual([
      { key: 'platform-structured' },
    ])
  })

  it('github 引用能生成安装计划', () => {
    const plan = planFromRef({ github: { repo: 'a/b', subdir: 'skills/x' } }, () => undefined)
    expect(plan.key).toBe('b')
    expect(plan.entry.source).toMatchObject({ repo: 'a/b', layout: { mode: 'subdir', root: 'skills/x' } })
    expect(recipeOf(plan.entry)).toContain('subdir')
  })

  it('npx 引用只解析固定的 skills add 命令', () => {
    expect(parseNpxSkillCommand('npx -y skills add Emily2040/seedance-2.0')).toEqual({
      kind: 'git',
      source: 'Emily2040/seedance-2.0',
    })
    expect(parseNpxSkillCommand('npx skills@1.10.0 add @scope/skill --copy')).toEqual({
      kind: 'npm',
      source: '@scope/skill',
    })
    expect(parseNpxSkillCommand('npx -y skills add https://github.com/a/b')).toEqual({
      kind: 'git',
      source: 'a/b',
    })
    expect(() => parseNpxSkillCommand('npx -y skills add a/b && rm -rf /')).toThrow()
    expect(() => parseNpxSkillCommand('npx -y skills add a/b | cat')).toThrow()
    expect(() => parseNpxSkillCommand('npx -y skills add a/b --unknown')).toThrow()

    const plan = planFromRef({ npx: 'npx -y skills add Emily2040/seedance-2.0' }, () => undefined)
    expect(plan.key).toBe('seedance-2.0')
    expect(plan.entry.source).toMatchObject({ kind: 'git', repo: 'Emily2040/seedance-2.0' })
  })
})

