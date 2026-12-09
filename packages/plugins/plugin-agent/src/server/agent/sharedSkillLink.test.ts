/**
 * 共享技能「挂载」：真实文件只存一份，每个 Agent 用目录链接复用。
 *
 * 用户口径（2026-12-04）：多个 Agent 目录不能各复制一份整包技能；
 * Windows 用 junction（等同 `mklink /J`），其它系统用目录软链接。
 * SDK 的 listInstalledSkills 会跳过链接，所以本服务另外补扫并注入提示词索引。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentConfigService } from './config.js'
import type { AgentKvPort } from '../ports.js'

function memoryKv(): AgentKvPort {
  const data = new Map<string, unknown>()
  return {
    async get<T>(type: string, key: string) {
      return data.get(type + '/' + key) as T | undefined
    },
    async set(type: string, key: string, value: unknown) {
      data.set(type + '/' + key, value)
    },
  }
}

let dir: string
let svc: AgentConfigService

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-shared-skill-'))
  svc = new AgentConfigService(dir, { kv: memoryKv() })
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

/** 在共享库里放一个整包技能（真的带子目录，模拟 seedance / awesome-seedance） */
async function seedShared(name: string): Promise<string> {
  const root = path.join(dir, 'skills', name)
  await fs.mkdir(path.join(root, 'skills', 'sub-a'), { recursive: true })
  await fs.writeFile(
    path.join(root, 'SKILL.md'),
    ['---', 'name: ' + name, 'description: "提示词写法: 带冒号也要能解析"', '---', '', '# 包', '', '- skills/sub-a'].join('\n'),
    'utf8',
  )
  await fs.writeFile(path.join(root, 'skills', 'sub-a', 'SKILL.md'), '---\nname: sub-a\ndescription: 子技能\n---\n', 'utf8')
  await fs.writeFile(path.join(root, 'CONTINUITY.md'), 'keep me', 'utf8')
  return root
}

function skillDirOf(agentId: string, name: string): string {
  return path.join(
    dir,
    'agent',
    'projects',
    'plume-canvas',
    'agents',
    agentId,
    'agent_state',
    'skills',
    name.replace(/[^A-Za-z0-9_-]/g, '_'),
  )
}

describe('共享技能挂载', () => {
  it('创建真正的目录链接：能透过链接读到整包，共享库仍是唯一真实副本', async () => {
    const shared = await seedShared('seedance-2.0')
    const list = await svc.linkSharedSkill('seedance-2.0')
    const row = list.find((s) => s.name === 'seedance-2.0')
    const sharedReal = path.resolve(await fs.realpath(shared))
    expect(path.resolve(row?.sharedDir ?? '')).toBe(sharedReal)

    const skillDir = skillDirOf('canvas-agent', 'seedance-2.0')
    expect((await fs.lstat(skillDir)).isSymbolicLink()).toBe(true)
    expect(path.resolve(await fs.realpath(skillDir))).toBe(sharedReal)

    // 访问者看到的就是整包，不是只有一份指路说明书。
    expect(await fs.readFile(path.join(skillDir, 'CONTINUITY.md'), 'utf8')).toBe('keep me')
    await expect(fs.access(path.join(skillDir, 'skills', 'sub-a', 'SKILL.md'))).resolves.toBeUndefined()
    expect((await fs.readdir(skillDir)).sort()).toEqual(['CONTINUITY.md', 'SKILL.md', 'skills'])
    await expect(fs.access(path.join(skillDir, 'link.json'))).rejects.toThrow()
  })

  it('挂载后仍能读出说明（SDK 的 frontmatter 解析必须认识它）', async () => {
    await seedShared('awesome-seedance')
    const list = await svc.linkSharedSkill('awesome-seedance')
    expect(list.find((s) => s.name === 'awesome-seedance')?.description.length).toBeGreaterThan(0)
  })

  it('共享库里没有的 / 非法名字，明确报错（不建半截目录）', async () => {
    await expect(svc.linkSharedSkill('nope')).rejects.toThrow(/共享库里没有/)
    await expect(svc.linkSharedSkill('../evil')).rejects.toThrow(/不合法/)
    await expect(svc.linkSharedSkill('.')).rejects.toThrow(/不合法/)
    await expect(svc.linkSharedSkill('..')).rejects.toThrow(/不合法/)
  })

  /**
   * ★ 删除共享技能不能越界。
   *
   * 旧正则放过 `.` / `..`：`removeSharedSkill('..')` 会从数据根递归删除。
   * 这里放一份哨兵文件，确认所有非法名字都被挡住、磁盘一个字节都没动。
   */
  it('★ 删除共享技能拒绝 . / .. / 分隔符 / 绝对路径，磁盘不变', async () => {
    const sentinel = path.join(dir, 'SENTINEL.txt')
    await fs.writeFile(sentinel, 'keep me', 'utf8')
    const before = (await fs.readdir(dir)).sort()

    for (const bad of ['.', '..', '../evil', 'a/b', 'a\\b', path.resolve(dir, 'outside'), '.hidden', 'con']) {
      await expect(svc.removeSharedSkill(bad), bad).rejects.toThrow(/不合法/)
    }

    expect(await fs.readFile(sentinel, 'utf8')).toBe('keep me')
    expect((await fs.readdir(dir)).sort()).toEqual(before)
  })

  it('按请求身份挂到指定 Agent：不跟设置页当前配置走', async () => {
    await seedShared('seedance-2.0')
    // 当前编辑面是 canvas-agent；请求来自 writer
    await svc.linkSharedSkillForAgent('seedance-2.0', 'writer')

    await expect(fs.access(skillDirOf('writer', 'seedance-2.0'))).resolves.toBeUndefined()
    await expect(fs.access(skillDirOf('canvas-agent', 'seedance-2.0'))).rejects.toThrow()
    await expect(svc.linkSharedSkillForAgent('seedance-2.0', '../evil')).rejects.toThrow(/Agent 配置名不合法/)
  })

  it('不同 Agent 各有一条目录链接，互不影响；卸一个不动共享库', async () => {
    const shared = await seedShared('seedance-2.0')
    await svc.linkSharedSkill('seedance-2.0')
    const aDir = svc.stateDir()
    const aSkillDir = skillDirOf('canvas-agent', 'seedance-2.0')
    svc.setAgentId('writer')
    await svc.linkSharedSkill('seedance-2.0')
    const bDir = svc.stateDir()
    const bSkillDir = skillDirOf('writer', 'seedance-2.0')
    expect(aDir).not.toBe(bDir)
    expect((await fs.lstat(aSkillDir)).isSymbolicLink()).toBe(true)
    expect((await fs.lstat(bSkillDir)).isSymbolicLink()).toBe(true)
    expect((await svc.skills()).length).toBe(1)

    svc.setAgentId('canvas-agent')
    await svc.removeSkill('seedance-2.0')
    await expect(fs.access(aSkillDir)).rejects.toThrow()
    expect((await svc.skills()).length).toBe(0)
    // 另一个 Agent 的引用还在，共享库原封不动
    svc.setAgentId('writer')
    expect((await svc.skills()).length).toBe(1)
    expect(await fs.readFile(path.join(shared, 'CONTINUITY.md'), 'utf8')).toBe('keep me')
  })

  it('旧版 SKILL.md + link.json 指路目录会自动迁移成目录链接', async () => {
    const shared = await seedShared('seedance-2.0')
    await svc.skills()
    const skillDir = skillDirOf('canvas-agent', 'seedance-2.0')
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: seedance-2.0\ndescription: 旧版指路\n---\n\n去 ' + shared,
      'utf8',
    )
    await fs.writeFile(
      path.join(skillDir, 'link.json'),
      JSON.stringify({ sharedName: 'seedance-2.0', sharedDir: shared }),
      'utf8',
    )

    // 切走再切回来会重置初始化状态，下一次读技能时执行旧数据迁移。
    svc.setAgentId('writer')
    svc.setAgentId('canvas-agent')
    const list = await svc.skills()

    expect(path.resolve(list.find((s) => s.name === 'seedance-2.0')?.sharedDir ?? '')).toBe(
      path.resolve(await fs.realpath(shared)),
    )
    expect((await fs.lstat(skillDir)).isSymbolicLink()).toBe(true)
    expect(path.resolve(await fs.realpath(skillDir))).toBe(path.resolve(await fs.realpath(shared)))
    await expect(fs.access(path.join(skillDir, 'link.json'))).rejects.toThrow()
  })

  it('建会话前把链接技能补进临时 AGENTS.md，还原后原文不变', async () => {
    await seedShared('seedance-2.0')
    await svc.linkSharedSkill('seedance-2.0')
    const agentsMd = path.join(svc.stateDir(), 'AGENTS.md')
    const before = await fs.readFile(agentsMd, 'utf8').catch(() => '')

    const restore = await svc.withSystemPrompt('临时模式提示词')
    try {
      const during = await fs.readFile(agentsMd, 'utf8')
      expect(during).toContain('临时模式提示词')
      expect(during).toContain('## Linked skills')
      expect(during).toContain('seedance-2_0')
    } finally {
      await restore()
    }
    expect(await fs.readFile(agentsMd, 'utf8').catch(() => '')).toBe(before)
  })

  it('删除共享技能时先摘掉所有 Agent 链接，只删入口不伤其它技能', async () => {
    await seedShared('seedance-2.0')
    await seedShared('keep-me')
    await svc.linkSharedSkill('seedance-2.0')
    await svc.linkSharedSkill('keep-me')
    svc.setAgentId('writer')
    await svc.linkSharedSkill('seedance-2.0')

    const canvasLink = skillDirOf('canvas-agent', 'seedance-2.0')
    const writerLink = skillDirOf('writer', 'seedance-2.0')
    await svc.removeSharedSkill('seedance-2.0')

    await expect(fs.access(canvasLink)).rejects.toThrow()
    await expect(fs.access(writerLink)).rejects.toThrow()
    await expect(fs.access(path.join(dir, 'skills', 'seedance-2.0'))).rejects.toThrow()
    expect(await fs.readFile(path.join(dir, 'skills', 'keep-me', 'SKILL.md'), 'utf8')).toContain('name: keep-me')
    svc.setAgentId('canvas-agent')
    expect((await svc.skills()).map((s) => s.name)).toEqual(['keep-me'])
  })
})
