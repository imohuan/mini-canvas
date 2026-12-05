/**
 * 共享技能「挂载」：真实文件只存一份，每个 Agent 只有指路文件。
 *
 * 用户口径（2026-12-04）：多个 Agent 目录不能各复制一份整包技能；
 * 但 SDK 的技能目录必须是**真实目录**（快捷方式会被 isDirectory() 跳过），
 * 所以用一份小 SKILL.md 指路。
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

describe('共享技能挂载', () => {
  it('只写一个指路 SKILL.md：共享目录和入口文件写清楚', async () => {
    const shared = await seedShared('seedance-2.0')
    const list = await svc.linkSharedSkill('seedance-2.0')
    const row = list.find((s) => s.name === 'seedance-2.0')
    expect(row?.sharedDir).toBe(shared)

    // SDK 的技能目录名只允许字母 / 数字 / _ / -：点会被换成下划线，原名记在 link.json 里
    const skillDir = path.join(dir, 'agent', 'plume-canvas', 'agents', 'canvas-agent', 'agent_state', 'skills', 'seedance-2_0')
    const text = await fs.readFile(path.join(skillDir, 'SKILL.md'), 'utf8')
    expect(text).toContain(shared.replace(/\\/g, '/'))
    // 只有「说明书 + 指路信息」两个文件：整包的子目录一个都没有
    expect((await fs.readdir(skillDir)).sort()).toEqual(['SKILL.md', 'link.json'])
    const link = JSON.parse(await fs.readFile(path.join(skillDir, 'link.json'), 'utf8'))
    expect(link).toMatchObject({ sharedName: 'seedance-2.0' })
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

    const skillDir = (agentId: string) =>
      path.join(dir, 'agent', 'plume-canvas', 'agents', agentId, 'agent_state', 'skills', 'seedance-2_0')
    await expect(fs.access(skillDir('writer'))).resolves.toBeUndefined()
    await expect(fs.access(skillDir('canvas-agent'))).rejects.toThrow()
    await expect(svc.linkSharedSkillForAgent('seedance-2.0', '../evil')).rejects.toThrow(/Agent 配置名不合法/)
  })

  it('不同 Agent 各自挂一份指路文件，互不影响；卸一个不动共享库', async () => {
    const shared = await seedShared('seedance-2.0')
    await svc.linkSharedSkill('seedance-2.0')
    const aDir = svc.stateDir()
    svc.setAgentId('writer')
    await svc.linkSharedSkill('seedance-2.0')
    const bDir = svc.stateDir()
    expect(aDir).not.toBe(bDir)
    expect((await svc.skills()).length).toBe(1)

    svc.setAgentId('canvas-agent')
    await svc.removeSkill('seedance-2.0')
    expect((await svc.skills()).length).toBe(0)
    // 另一个 Agent 的引用还在，共享库原封不动
    svc.setAgentId('writer')
    expect((await svc.skills()).length).toBe(1)
    expect(await fs.readFile(path.join(shared, 'CONTINUITY.md'), 'utf8')).toBe('keep me')
  })
})
