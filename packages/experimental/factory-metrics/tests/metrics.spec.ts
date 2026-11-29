import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, LOOP_STATE_NAME, SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ageDays, aggregate, completedMilestones, deriveAppMetrics, lastGreenAt, scanMetrics } from '../src/metrics.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

async function writeApp(root: string, name: string, options: { spawnAt: string; attempts?: number; mutationSubjects?: string[] } = { spawnAt: '2026-01-01T00:00:00.000Z' }): Promise<string> {
  const app = join(root, name)
  await mkdir(join(app, 'apps', 'web'), { recursive: true })
  await writeFile(join(app, SPAWN_RECORD_NAME), `${JSON.stringify({ version: 1, sourceCommit: 's0', createdAt: options.spawnAt, goalSha256: 'g', homePath: '.mutation-home', port: 4001 }, null, 2)}\n`)
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  if (options.attempts !== undefined) {
    await mkdir(join(app, '.mutation-home'), { recursive: true })
    await writeFile(join(app, LOOP_STATE_NAME), `${JSON.stringify({ version: 1, currentMilestone: 2, attempts: options.attempts, lastGreenCommit: 'abc' }, null, 2)}\n`)
  }
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await writeFile(join(app, 'ui.ts'), 'ui\n')
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Mutation: M2 Interface'])
  return app
}

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-metrics-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('ageDays', () => {
  it('floors whole days and refuses unparseable input', () => {
    expect(ageDays('2026-01-01T00:00:00.000Z', '2026-01-03T12:00:00.000Z')).toBe(2)
    expect(ageDays('2026-01-03T00:00:00.000Z', '2026-01-01T00:00:00.000Z')).toBe(0)
    expect(ageDays('not-a-date', '2026-01-03T00:00:00.000Z')).toBe(0)
  })
})

describe('completedMilestones and lastGreenAt', () => {
  it('derives milestone numbers and the newest Mutation commit date from history', async () => {
    const app = await writeApp(workspace, 'history-app', { spawnAt: '2026-01-01T00:00:00.000Z' })
    expect(await completedMilestones(app)).toEqual([2])
    const stamp = await lastGreenAt(app)
    expect(stamp).not.toBeUndefined()
    expect(Number.isNaN(Date.parse(stamp!))).toBe(false)
    await writeFile(join(app, 'core.ts'), 'core\n')
    await git(app, ['add', '-A'])
    await git(app, ['commit', '-m', 'Mutation: M1 Engine'])
    expect(await completedMilestones(app)).toEqual([1, 2])
    const bare = join(workspace, 'bare-history')
    await mkdir(bare, { recursive: true })
    await git(bare, ['init'])
    expect(await lastGreenAt(bare)).toBeUndefined()
  })

  it('rethrows git failures that are not an unborn branch', async () => {
    const plain = join(workspace, 'not-a-repo')
    await mkdir(plain, { recursive: true })
    await expect(lastGreenAt(plain)).rejects.toThrow('git log')
  })
})

describe('deriveAppMetrics', () => {
  it('derives progress, streak, commits, age, and time-to-green', async () => {
    const app = await writeApp(workspace, 'derived-app', {
      spawnAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      attempts: 2,
    })
    const metrics = await deriveAppMetrics(app)
    expect(metrics.name).toBe('derived-app')
    expect(metrics.status).toBe('complete')
    expect(metrics.milestonesCompleted).toBe(1)
    expect(metrics.milestonesTotal).toBe(2)
    expect(metrics.attemptStreak).toBe(2)
    expect(metrics.commits).toBeGreaterThanOrEqual(1)
    expect(metrics.ageDays).toBe(3)
    expect(metrics.timeToGreenMs).toBeGreaterThan(0)
    expect(metrics.lastGreenAt).not.toBeUndefined()
  })

  it('defaults the streak and leaves green fields out when state is missing', async () => {
    const appBare = join(workspace, 'stateless-bare')
    await mkdir(appBare, { recursive: true })
    await writeFile(join(appBare, SPAWN_RECORD_NAME), `${JSON.stringify({ version: 1, sourceCommit: 's0', createdAt: '2026-01-01T00:00:00.000Z', goalSha256: 'g', homePath: '.mutation-home', port: 4002 }, null, 2)}\n`)
    await writeFile(join(appBare, GOAL_FILE_NAME), GOAL)
    await git(appBare, ['init'])
    await git(appBare, ['config', 'user.name', 'Fixture'])
    await git(appBare, ['config', 'user.email', 'fixture@example.test'])
    await writeFile(join(appBare, 'init.ts'), 'init\n')
    await git(appBare, ['add', '-A'])
    await git(appBare, ['commit', '-m', 'Init'])
    const metrics = await deriveAppMetrics(appBare)
    expect(metrics.attemptStreak).toBe(0)
    expect(metrics.timeToGreenMs).toBeUndefined()
    expect(metrics.lastGreenAt).toBeUndefined()
    expect(metrics.milestonesCompleted).toBe(0)
  })

  it('refuses checkouts that are not factory apps', async () => {
    const bare = join(workspace, 'no-record')
    await mkdir(bare, { recursive: true })
    await expect(deriveAppMetrics(bare)).rejects.toThrow('not a spawned factory app')
  })
})

describe('aggregate and scanMetrics', () => {
  it('counts statuses and averages time-to-green across entries', () => {
    const now = new Date().toISOString()
    const base = { commits: 1, spawnedAt: '2026-01-01T00:00:00.000Z', ageDays: 1 }
    const entries = [
      { ...base, name: 'a', appPath: '/a', status: 'complete' as const, milestonesCompleted: 2, milestonesTotal: 2, attemptStreak: 0, timeToGreenMs: 1000 },
      { ...base, name: 'b', appPath: '/b', status: 'in-progress' as const, milestonesCompleted: 1, milestonesTotal: 2, attemptStreak: 1, timeToGreenMs: 3000 },
      { ...base, name: 'c', appPath: '/c', status: 'paused' as const, milestonesCompleted: 0, milestonesTotal: 2, attemptStreak: 0 },
    ]
    expect(aggregate(entries)).toEqual({ apps: 3, complete: 1, inProgress: 1, paused: 1, avgTimeToGreenMs: 2000 })
    expect(aggregate([])).toEqual({ apps: 0, complete: 0, inProgress: 0, paused: 0 })
    void now
  })

  it('scans the apps root, skipping unreadable directories', async () => {
    const root = join(workspace, 'scan-root')
    await writeApp(root, 'scan-app', { spawnAt: '2026-01-01T00:00:00.000Z' })
    await mkdir(join(root, 'not-an-app'), { recursive: true })
    const report = await scanMetrics(root)
    expect(report.entries.map(entry => entry.name)).toEqual(['scan-app'])
    expect(report.skipped).toHaveLength(1)
    expect(report.skipped[0].name).toBe('not-an-app')
  })

  it('returns an empty report when the apps root does not exist', async () => {
    const report = await scanMetrics(join(workspace, 'missing-root'))
    expect(report.entries).toEqual([])
    expect(report.skipped).toEqual([])
  })
})
