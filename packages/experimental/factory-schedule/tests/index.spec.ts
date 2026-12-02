import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@artifork/cordis'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME, drainMotherMessages } from '@artifork/experimental-factory'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as plugin from '../src/index.ts'

const run = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

const GOAL = '## Milestones\n\n- M1: Engine\n\n## Acceptance criteria\n\n- M1: `echo engine > engine.ts` engine builds\n'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-schedule-index-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function appFixture(root: string, name: string): Promise<string> {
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
  return app
}

function fakeContext(repositoryPath: string): { ctx: Context; dispose: () => void; sections: Array<{ name: string; text: string }> } {
  const sections: Array<{ name: string; text: string }> = []
  const disposers: Array<() => void> = []
  const ctx = {
    systemPrompt: {
      section: (section: { name: string; text: string }) => {
        sections.push(section)
      },
      getSectionOrder: () => 2660,
    },
    on: (_event: string, callback: () => void) => {
      disposers.push(callback)
      return () => undefined
    },
    get: () => undefined,
  } as unknown as Context
  return { ctx, sections, dispose: () => { for (const dispose of disposers) dispose() } }
}

describe('plugin metadata', () => {
  it('names itself and injects the system prompt', () => {
    expect(plugin.name).toBe('factory-schedule')
    expect(plugin.inject).toEqual(['systemPrompt'])
  })
})

describe('resolveConfig', () => {
  it('defaults to the working directory, the apps subdirectory, and no interval', () => {
    expect(plugin.resolveConfig({})).toEqual({
      repositoryPath: process.cwd(),
      appsDir: join(process.cwd(), 'apps'),
      intervalMinutes: 0,
      triggers: false,
      triggersDir: join(process.cwd(), '.factory', 'triggers'),
    })
    expect(plugin.resolveConfig({ repositoryPath: '/srv/factory', appsDir: 'tools', intervalMinutes: 30, triggers: true })).toEqual({
      repositoryPath: '/srv/factory',
      appsDir: '/srv/factory/tools',
      intervalMinutes: 30,
      triggers: true,
      triggersDir: '/srv/factory/.factory/triggers',
    })
  })

  it('refuses empty keys', () => {
    expect(() => plugin.resolveConfig({ repositoryPath: '  ' })).toThrow('repositoryPath')
    expect(() => plugin.resolveConfig({ appsDir: '  ' })).toThrow('appsDir')
  })
})

describe('apply', () => {
  it('contributes the model-facing cadence section without starting a scheduler when off', async () => {
    const root = join(workspace, 'off-root')
    await mkdir(root, { recursive: true })
    const { ctx, sections } = fakeContext(root)
    const dispose = plugin.apply(ctx, { repositoryPath: root })
    expect(sections.length).toBe(1)
    expect(sections[0]?.name).toBe('factory:schedule')
    expect(sections[0]?.text).toContain('scheduled mutation tick')
    expect(sections[0]?.text).toContain('event-trigger tick')
    dispose()
  })

  it('ticks every in-progress tool through the real relay when the interval is set', async () => {
    const root = join(workspace, 'ticking-root')
    await mkdir(join(root, 'apps'), { recursive: true })
    const app = await appFixture(root, 'apps/ticked')
    const { ctx } = fakeContext(root)
    const dispose = plugin.apply(ctx, { repositoryPath: root, intervalMinutes: 30 })
    let drained: Awaited<ReturnType<typeof drainMotherMessages>> = []
    await vi.waitFor(async () => {
      drained = await drainMotherMessages(app)
      expect(drained.length).toBe(1)
    }, { timeout: 5_000 })
    expect(drained[0]?.text).toContain('SCHEDULED MUTATION TICK for ticked')
    dispose()
    const afterDispose = await drainMotherMessages(app)
    expect(afterDispose).toEqual([])
  })

  it('wakes one named tool through the real relay when triggers are on', async () => {
    const root = join(workspace, 'triggering-root')
    await mkdir(join(root, 'apps'), { recursive: true })
    const app = await appFixture(root, 'apps/awakened')
    const { ctx } = fakeContext(root)
    const dispose = plugin.apply(ctx, { repositoryPath: root, triggers: true })
    await new Promise(resolve => setTimeout(resolve, 150))
    await writeFile(join(root, '.factory', 'triggers', 'awakened.trigger'), 'CI went red on main')
    let drained: Awaited<ReturnType<typeof drainMotherMessages>> = []
    await vi.waitFor(async () => {
      drained = await drainMotherMessages(app)
      expect(drained.length).toBe(1)
    }, { timeout: 5_000 })
    expect(drained[0]?.text).toContain('EVENT TRIGGER TICK for awakened')
    expect(drained[0]?.text).toContain('Trigger reason: CI went red on main')
    dispose()
    const afterDispose = await drainMotherMessages(app)
    expect(afterDispose).toEqual([])
  })
})
