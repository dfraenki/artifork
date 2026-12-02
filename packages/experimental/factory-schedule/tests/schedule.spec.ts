import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME, drainMotherMessages, sendMotherMessage } from '@artifork/experimental-factory'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { sweep, startScheduler } from '../src/scheduler.ts'
import { tickMessage, tickTargets } from '../src/tick.ts'

const run = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo engine > engine.ts` engine builds\n\n- M2: `echo ui > ui.ts` ui passes\n'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-schedule-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function appFixture(name: string, paused = false): Promise<string> {
  const app = join(workspace, name)
  await mkdir(join(app, '.mutation-home'), { recursive: true })
  const record = {
    version: 1,
    sourceCommit: 'a'.repeat(40),
    createdAt: '2026-01-01T00:00:00.000Z',
    goalSha256: 'b'.repeat(64),
    homePath: '.mutation-home',
  }
  await writeFile(join(app, SPAWN_RECORD_NAME), `${JSON.stringify(record)}\n`)
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Spawn mutation baseline'])
  if (paused) {
    await mkdir(join(app, '.coaches'), { recursive: true })
    await writeFile(join(app, '.coaches', 'PAUSE'), 'paused\n')
  }
  return app
}

describe('tickTargets', () => {
  it('returns only the tools the catalog reports as in-progress', async () => {
    const apps = join(workspace, 'tick-apps')
    await mkdir(apps, { recursive: true })
    await appFixture('tick-apps/active')
    await appFixture('tick-apps/paused', true)
    const targets = await tickTargets(apps)
    expect(targets.map(target => target.name)).toEqual(['active'])
    expect(targets[0]?.milestone).toBe(1)
    expect(targets[0]?.milestonesTotal).toBe(2)
  })

  it('returns an empty list for a missing apps directory', async () => {
    expect(await tickTargets(join(workspace, 'missing-apps'))).toEqual([])
  })
})

describe('tickMessage', () => {
  it('names the tool, its position, and the cadence', () => {
    const message = tickMessage({ name: 'widget', appPath: '/tmp/widget', milestone: 1, milestonesTotal: 3 })
    expect(message).toContain('SCHEDULED MUTATION TICK for widget')
    expect(message).toContain('M1/3')
    expect(message).toContain('mutation_run')
  })
})

describe('sweep', () => {
  it('ticks every in-progress tool through the injected sender', async () => {
    const apps = join(workspace, 'sweep-apps')
    await mkdir(apps, { recursive: true })
    await appFixture('sweep-apps/one')
    await appFixture('sweep-apps/two')
    const sends: Array<{ clone: string; text: string }> = []
    const targets = await sweep({
      appsDir: apps,
      send: async (clonePath, text) => {
        sends.push({ clone: basename(clonePath), text })
      },
    })
    expect(targets.length).toBe(2)
    expect(sends.map(send => send.clone).sort()).toEqual(['one', 'two'])
    expect(sends[0]?.text).toContain('SCHEDULED MUTATION TICK')
  })

  it('keeps sweeping when one send fails', async () => {
    const apps = join(workspace, 'sweep-fail-apps')
    await mkdir(apps, { recursive: true })
    await appFixture('sweep-fail-apps/one')
    await appFixture('sweep-fail-apps/two')
    const sends: string[] = []
    const targets = await sweep({
      appsDir: apps,
      send: async clonePath => {
        if (basename(clonePath) === 'one') throw new Error('relay broken')
        sends.push(basename(clonePath))
      },
    })
    expect(targets.length).toBe(2)
    expect(sends).toEqual(['two'])
  })

  it('lands the tick in the clone\'s inbox as an ordinary mother message', async () => {
    const apps = join(workspace, 'relay-apps')
    await mkdir(apps, { recursive: true })
    const app = await appFixture('relay-apps/relayed')
    expect(await drainMotherMessages(app)).toEqual([])
    await sweep({ appsDir: apps, send: sendMotherMessage })
    const drained = await drainMotherMessages(app)
    expect(drained.length).toBe(1)
    expect(drained[0]?.text).toContain('SCHEDULED MUTATION TICK for relayed')
    expect(drained[0]?.from).toBe('mother')
  })
})

describe('startScheduler', () => {
  it('sweeps immediately and stops on dispose', async () => {
    const apps = join(workspace, 'interval-apps')
    await mkdir(apps, { recursive: true })
    await appFixture('interval-apps/one')
    const sends: string[] = []
    const handle = startScheduler({
      appsDir: apps,
      intervalMs: 60_000,
      send: async clonePath => {
        sends.push(basename(clonePath))
      },
    })
    await vi.waitFor(() => {
      expect(sends.length).toBe(1)
    }, { timeout: 5_000 })
    handle.stop()
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(sends.length).toBe(1)
  })

  it('keeps ticking on the interval until stopped', async () => {
    const apps = join(workspace, 'recurring-apps')
    await mkdir(apps, { recursive: true })
    await appFixture('recurring-apps/one')
    const sends: string[] = []
    const handle = startScheduler({
      appsDir: apps,
      intervalMs: 50,
      send: async clonePath => {
        sends.push(basename(clonePath))
      },
    })
    await vi.waitFor(() => {
      expect(sends.length).toBeGreaterThanOrEqual(2)
    }, { timeout: 5_000 })
    handle.stop()
    await new Promise(resolve => setTimeout(resolve, 200))
    const afterStop = sends.length
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(sends.length).toBe(afterStop)
  })
})
