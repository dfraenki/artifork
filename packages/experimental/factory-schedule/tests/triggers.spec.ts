import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME } from '@artifork/experimental-factory'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseTriggerRequest, processTriggerFile, startTriggerWatcher, sweepTriggers, triggerMessage, TRIGGERS_DIR, TRIGGER_SUFFIX } from '../src/triggers.ts'

const run = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo engine > engine.ts` engine builds\n\n- M2: `echo ui > ui.ts` ui passes\n'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-schedule-triggers-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function appFixture(root: string, name: string, paused = false): Promise<string> {
  const app = join(root, name)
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

async function triggersRoot(prefix: string): Promise<{ root: string; triggers: string; apps: string }> {
  const root = join(workspace, prefix)
  const triggers = join(root, TRIGGERS_DIR)
  const apps = join(root, 'apps')
  await mkdir(triggers, { recursive: true })
  await mkdir(apps, { recursive: true })
  return { root, triggers, apps }
}

describe('parseTriggerRequest', () => {
  it('parses the stem as the tool name and the content as the reason', () => {
    expect(parseTriggerRequest('widget.trigger', ' CI went red on main \n')).toEqual({ name: 'widget', reason: 'CI went red on main' })
    expect(parseTriggerRequest('widget.trigger', '')).toEqual({ name: 'widget', reason: '' })
  })

  it('ignores files without the trigger suffix and unsafe stems', () => {
    expect(parseTriggerRequest('note.txt', 'hello')).toBeUndefined()
    expect(parseTriggerRequest('.trigger', 'hello')).toBeUndefined()
    expect(parseTriggerRequest('../escape.trigger', 'hello')).toBeUndefined()
    expect(parseTriggerRequest('a/b.trigger', 'hello')).toBeUndefined()
    expect(parseTriggerRequest('.hidden.trigger', 'hello')).toBeUndefined()
  })

  it('marks the suffix constant', () => {
    expect(TRIGGER_SUFFIX).toBe('.trigger')
  })
})

describe('triggerMessage', () => {
  it('names the tool, its position, the reason, and the continuation', () => {
    const message = triggerMessage('widget', 2, 5, 'CI failure on main')
    expect(message).toContain('EVENT TRIGGER TICK for widget')
    expect(message).toContain('M2/5')
    expect(message).toContain('Trigger reason: CI failure on main')
    expect(message).toContain('mutation_run')
  })

  it('omits the reason line when the trigger carries none', () => {
    expect(triggerMessage('widget', 1, 2, '')).not.toContain('Trigger reason:')
  })
})

describe('processTriggerFile', () => {
  it('delivers the wake to the named in-progress tool and consumes the file', async () => {
    const { triggers, apps } = await triggersRoot('process-delivered')
    const app = await appFixture(apps, 'widget')
    await writeFile(join(triggers, 'widget.trigger'), 'CI went red\n')
    const sends: Array<{ clone: string; text: string }> = []
    const outcome = await processTriggerFile(triggers, 'widget.trigger', apps, async (clonePath, text) => {
      sends.push({ clone: clonePath, text })
    })
    expect(outcome).toBe('delivered')
    expect(sends.length).toBe(1)
    expect(sends[0]?.clone).toBe(app)
    expect(sends[0]?.text).toContain('EVENT TRIGGER TICK for widget')
    expect(sends[0]?.text).toContain('Trigger reason: CI went red')
    await expect(readFile(join(triggers, 'widget.trigger'))).rejects.toThrow()
  })

  it('skips unknown tools and consumes the file', async () => {
    const { triggers, apps } = await triggersRoot('process-unknown')
    await appFixture(apps, 'known')
    await writeFile(join(triggers, 'ghost.trigger'), '')
    const sends: string[] = []
    const outcome = await processTriggerFile(triggers, 'ghost.trigger', apps, async clonePath => {
      sends.push(clonePath)
    })
    expect(outcome).toBe('skipped')
    expect(sends).toEqual([])
    await expect(readFile(join(triggers, 'ghost.trigger'))).rejects.toThrow()
  })

  it('skips tools that are not in-progress and consumes the file', async () => {
    const { triggers, apps } = await triggersRoot('process-paused')
    await appFixture(apps, 'sleeping', true)
    await writeFile(join(triggers, 'sleeping.trigger'), '')
    const sends: string[] = []
    const outcome = await processTriggerFile(triggers, 'sleeping.trigger', apps, async clonePath => {
      sends.push(clonePath)
    })
    expect(outcome).toBe('skipped')
    expect(sends).toEqual([])
    await expect(readFile(join(triggers, 'sleeping.trigger'))).rejects.toThrow()
  })

  it('consumes the file even when the send fails', async () => {
    const { triggers, apps } = await triggersRoot('process-broken')
    await appFixture(apps, 'widget')
    await writeFile(join(triggers, 'widget.trigger'), '')
    const outcome = await processTriggerFile(triggers, 'widget.trigger', apps, async () => {
      throw new Error('relay broken')
    })
    expect(outcome).toBe('delivered')
    await expect(readFile(join(triggers, 'widget.trigger'))).rejects.toThrow()
  })

  it('consumes malformed stems and vanished files as invalid', async () => {
    const { triggers, apps } = await triggersRoot('process-invalid')
    await appFixture(apps, 'widget')
    await writeFile(join(triggers, '../escape.trigger'), '')
    expect(await processTriggerFile(triggers, '../escape.trigger', apps, async () => undefined)).toBe('invalid')
    expect(await processTriggerFile(triggers, 'vanished.trigger', apps, async () => undefined)).toBe('invalid')
  })
})

describe('sweepTriggers', () => {
  it('processes every drop file and reports each outcome', async () => {
    const { triggers, apps } = await triggersRoot('sweep-mixed')
    await appFixture(apps, 'widget')
    await appFixture(apps, 'sleeping', true)
    await writeFile(join(triggers, 'widget.trigger'), 'fresh eyes')
    await writeFile(join(triggers, 'sleeping.trigger'), '')
    await writeFile(join(triggers, 'ghost.trigger'), '')
    await writeFile(join(triggers, 'notes.txt'), 'not a trigger')
    const sends: string[] = []
    const outcomes = await sweepTriggers(triggers, apps, async clonePath => {
      sends.push(clonePath)
    })
    expect(outcomes.sort()).toEqual(['delivered', 'skipped', 'skipped'])
    expect(sends.length).toBe(1)
    expect(await readdir(triggers)).toEqual(['notes.txt'])
  })

  it('returns an empty list for a missing drop directory', async () => {
    const { apps } = await triggersRoot('sweep-missing')
    expect(await sweepTriggers(join(workspace, 'sweep-missing', 'none'), apps, async () => undefined)).toEqual([])
  })
})

describe('startTriggerWatcher', () => {
  it('sweeps immediately and stops on dispose', async () => {
    const { triggers, apps } = await triggersRoot('watch-immediate')
    await appFixture(apps, 'widget')
    await writeFile(join(triggers, 'widget.trigger'), 'dropped while down')
    const sends: string[] = []
    const handle = startTriggerWatcher({
      triggersDir: triggers,
      appsDir: apps,
      send: async clonePath => {
        sends.push(clonePath)
      },
    })
    await vi.waitFor(() => {
      expect(sends.length).toBe(1)
    }, { timeout: 5_000 })
    handle.stop()
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(sends.length).toBe(1)
  })

  it('wakes the named tool when a trigger file is dropped live', async () => {
    const { triggers, apps } = await triggersRoot('watch-live')
    await appFixture(apps, 'widget')
    const sends: string[] = []
    const handle = startTriggerWatcher({
      triggersDir: triggers,
      appsDir: apps,
      send: async clonePath => {
        sends.push(clonePath)
      },
    })
    await new Promise(resolve => setTimeout(resolve, 120))
    await writeFile(join(triggers, 'widget.trigger'), 'live drop')
    await vi.waitFor(() => {
      expect(sends.length).toBe(1)
    }, { timeout: 5_000 })
    handle.stop()
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(sends.length).toBe(1)
  })
})
