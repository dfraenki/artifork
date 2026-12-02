import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, LOOP_STATE_NAME, MUTATION_HOME_NAME, SPAWN_RECORD_NAME, isPaused } from '@artifork/experimental-factory'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  COMMITS_MAX,
  DIFF_MAX_LINES,
  buildBudgetState,
  buildMission,
  capDiff,
  clearHumanPause,
  diffSinceGreen,
  parseCommitLog,
  readPauseState,
  setHumanPause,
} from '../src/mission.ts'

const run = promisify(execFile)

const GOAL = [
  '## Milestones',
  '',
  '- M1: Engine',
  '- M2: Tests',
  '- M3: Ship',
  '',
  '## Acceptance criteria',
  '',
  '- M1: `echo core > core.ts` builds',
  '',
].join('\n')

let workspace: string
let tool: string
let head: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-projects-mission-'))
  tool = await toolFixture(join(workspace, 'apps'), 'mission-tool')
  head = await git(tool, ['rev-parse', 'HEAD'])
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

async function toolFixture(root: string, name: string): Promise<string> {
  const app = join(root, name)
  await mkdir(join(app, MUTATION_HOME_NAME), { recursive: true })
  const record = {
    version: 1,
    sourceCommit: 'a'.repeat(40),
    createdAt: '2026-01-01T00:00:00.000Z',
    goalSha256: 'b'.repeat(64),
    homePath: '.mutation-home',
    port: 34567,
  }
  await writeFile(join(app, SPAWN_RECORD_NAME), `${JSON.stringify(record, null, 2)}\n`)
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await writeFile(join(app, 'hello.txt'), 'hello world')
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Spawn mutation baseline'])
  return app
}

describe('parseCommitLog', () => {
  it('parses unit-separated log lines and skips malformed ones', () => {
    const raw = ['a\u001fb\u001fc', 'zz', 'x\u001fy\u001fz', ''].join('\n')
    expect(parseCommitLog(raw)).toEqual([
      { sha: 'a', subject: 'b', at: 'c' },
      { sha: 'x', subject: 'y', at: 'z' },
    ])
  })
})

describe('capDiff', () => {
  it('keeps a patch under the budget whole', () => {
    expect(capDiff('one\ntwo')).toEqual({ patch: 'one\ntwo', truncated: false })
  })

  it('truncates a patch that exceeds the line budget', () => {
    const patch = Array.from({ length: DIFF_MAX_LINES + 1 }, (_, index) => `line ${String(index)}`).join('\n')
    const capped = capDiff(patch)
    expect(capped.truncated).toBe(true)
    expect(capped.patch.split('\n')).toHaveLength(DIFF_MAX_LINES)
  })
})

describe('readPauseState / setHumanPause / clearHumanPause', () => {
  it('reports not-paused when the flag is absent', async () => {
    expect(await readPauseState(tool)).toEqual({ paused: false })
  })

  it('writes, reads, and clears the flag with its reason', async () => {
    const stated = await setHumanPause(tool, '  need human eyes  ')
    expect(stated).toBe('need human eyes')
    expect(await readFile(join(tool, '.coaches', 'PAUSE'), 'utf8')).toBe('need human eyes\n')
    expect(await readPauseState(tool)).toEqual({ paused: true, reason: 'need human eyes' })
    expect(await isPaused(tool)).toBe(true)
    await clearHumanPause(tool)
    expect(await readPauseState(tool)).toEqual({ paused: false })
    await clearHumanPause(tool)
  })

  it('refuses an empty pause reason', async () => {
    await expect(setHumanPause(tool, '   ')).rejects.toThrow('a pause must state its reason')
  })

  it('rethrows non-ENOENT read failures for the pause flag', async () => {
    await mkdir(join(tool, '.coaches', 'PAUSE'), { recursive: true })
    await expect(readPauseState(tool)).rejects.toThrow()
    await rm(join(tool, '.coaches', 'PAUSE'), { recursive: true, force: true })
  })
})

describe('buildMission', () => {
  it('positions every milestone against the loop state', async () => {
    await mkdir(join(tool, MUTATION_HOME_NAME), { recursive: true })
    await writeFile(join(tool, LOOP_STATE_NAME), `${JSON.stringify({ version: 1, currentMilestone: 2, attempts: 1, lastGreenCommit: head }, null, 2)}\n`)
    const mission = await buildMission(tool)
    expect(mission.milestonesTotal).toBe(3)
    expect(mission.milestone).toBe(2)
    expect(mission.attempts).toBe(1)
    expect(mission.lastGreenCommit).toBe(head)
    expect(mission.paused).toBe(false)
    expect(mission.milestones).toEqual([
      { id: 1, title: 'Engine', status: 'done' },
      { id: 2, title: 'Tests', status: 'current' },
      { id: 3, title: 'Ship', status: 'pending' },
    ])
    expect(mission.commits.length).toBeGreaterThan(0)
    expect(mission.commits.length).toBeLessThanOrEqual(COMMITS_MAX)
    expect(mission.commits[0]?.subject).toBe('Spawn mutation baseline')
  })

  it('initializes from HEAD when the loop never started', async () => {
    await rm(join(tool, LOOP_STATE_NAME), { force: true })
    const mission = await buildMission(tool)
    expect(mission.milestone).toBe(1)
    expect(mission.lastGreenCommit).toBe(head)
    expect(mission.milestones[0]?.status).toBe('current')
  })

  it('carries the pause flag and its reason', async () => {
    await setHumanPause(tool, 'waiting for the human')
    const mission = await buildMission(tool)
    expect(mission.paused).toBe(true)
    expect(mission.pauseReason).toBe('waiting for the human')
    await clearHumanPause(tool)
    const resumed = await buildMission(tool)
    expect(resumed.paused).toBe(false)
    expect(resumed.pauseReason).toBeUndefined()
  })

  it('carries the birth budget from the clone\'s BUDGET file', async () => {
    await writeFile(join(tool, MUTATION_HOME_NAME, 'BUDGET.json'), `${JSON.stringify({ maxAttempts: 7 })}\n`)
    const mission = await buildMission(tool)
    expect(mission.budget).toMatchObject({ maxAttempts: 7 })
    await rm(join(tool, MUTATION_HOME_NAME, 'BUDGET.json'), { force: true })
    expect((await buildMission(tool)).budget).toBeUndefined()
  })

  it('rethrows unexpected BUDGET read failures', async () => {
    await mkdir(join(tool, MUTATION_HOME_NAME, 'BUDGET.json'))
    await expect(buildMission(tool)).rejects.toMatchObject({ code: 'EISDIR' })
    await rm(join(tool, MUTATION_HOME_NAME, 'BUDGET.json'), { recursive: true, force: true })
  })
})

describe('buildBudgetState', () => {
  const now = new Date('2026-01-01T02:00:00.000Z')

  it('answers no budget when the file is absent or malformed', () => {
    expect(buildBudgetState(null, 3, undefined, now)).toBeUndefined()
    expect(buildBudgetState('not json', 3, undefined, now)).toBeUndefined()
  })

  it('answers no budget when neither limit is a positive integer', () => {
    expect(buildBudgetState('{}', 3, undefined, now)).toBeUndefined()
    expect(buildBudgetState('{"maxAttempts": 0}', 3, undefined, now)).toBeUndefined()
    expect(buildBudgetState('{"maxMinutes": 1.5}', 3, undefined, now)).toBeUndefined()
  })

  it('derives minutes from the birth commit and flags exceeded attempts', () => {
    expect(buildBudgetState('{"maxAttempts": 3}', 3, '2026-01-01T01:30:00.000Z', now)).toEqual({
      maxAttempts: 3,
      attempts: 3,
      minutes: 30,
      exceeded: true,
    })
  })

  it('flags exceeded minutes without an attempts ceiling', () => {
    expect(buildBudgetState('{"maxMinutes": 10}', 1, '2026-01-01T01:00:00.000Z', now)).toEqual({
      maxMinutes: 10,
      attempts: 1,
      minutes: 60,
      exceeded: true,
    })
  })

  it('stays under an unspent budget and tolerates missing or unparseable birth commits', () => {
    expect(buildBudgetState('{"maxAttempts": 5, "maxMinutes": 90}', 2, 'not-a-date', now)).toEqual({
      maxAttempts: 5,
      maxMinutes: 90,
      attempts: 2,
      minutes: 0,
      exceeded: false,
    })
    expect(buildBudgetState('{"maxAttempts": 5}', 2, undefined, now)).toEqual({
      maxAttempts: 5,
      attempts: 2,
      minutes: 0,
      exceeded: false,
    })
  })

  it('clamps negative wall time to zero minutes', () => {
    expect(buildBudgetState('{"maxMinutes": 10}', 1, '2026-01-01T03:00:00.000Z', now)).toEqual({
      maxMinutes: 10,
      attempts: 1,
      minutes: 0,
      exceeded: false,
    })
  })
})

describe('diffSinceGreen', () => {
  it('diffs the working tree against the last green commit', async () => {
    await mkdir(join(tool, MUTATION_HOME_NAME), { recursive: true })
    await writeFile(join(tool, LOOP_STATE_NAME), `${JSON.stringify({ version: 1, currentMilestone: 1, attempts: 0, lastGreenCommit: head }, null, 2)}\n`)
    await writeFile(join(tool, 'hello.txt'), 'hello v2')
    const diff = await diffSinceGreen(tool)
    expect(diff.from).toBe(head)
    expect(diff.patch).toContain('-hello world')
    expect(diff.patch).toContain('+hello v2')
    expect(diff.truncated).toBe(false)
    await git(tool, ['checkout', '--', 'hello.txt'])
    await rm(join(tool, LOOP_STATE_NAME), { force: true })
  })

  it('falls back to HEAD when the loop state is missing or bare', async () => {
    await rm(join(tool, LOOP_STATE_NAME), { force: true })
    const missing = await diffSinceGreen(tool)
    expect(missing.from).toBe(head)
    await writeFile(join(tool, LOOP_STATE_NAME), '{}\n')
    const bare = await diffSinceGreen(tool)
    expect(bare.from).toBe(head)
    await rm(join(tool, LOOP_STATE_NAME), { force: true })
  })

  it('rethrows non-ENOENT read failures for the loop state', async () => {
    await mkdir(join(tool, LOOP_STATE_NAME), { recursive: true })
    await expect(diffSinceGreen(tool)).rejects.toThrow()
    await rm(join(tool, LOOP_STATE_NAME), { recursive: true, force: true })
  })

  it('truncates a diff that exceeds the line budget', async () => {
    const big = Array.from({ length: DIFF_MAX_LINES }, (_, index) => `line ${String(index)}`).join('\n')
    await writeFile(join(tool, 'big.txt'), `${big}\n`)
    await git(tool, ['add', '-A'])
    await git(tool, ['commit', '-m', 'big file'])
    await writeFile(join(tool, 'big.txt'), `${big.split('\n').map(line => `x${line}`).join('\n')}\n`)
    const diff = await diffSinceGreen(tool)
    expect(diff.truncated).toBe(true)
    expect(diff.patch.split('\n')).toHaveLength(DIFF_MAX_LINES)
    await git(tool, ['checkout', '--', 'big.txt'])
  })
})
