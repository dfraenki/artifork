import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME } from '@artifork/experimental-factory'
import { afterAll, describe, expect, it } from 'vitest'
import { defaultRunner, githubPush, sanitizeRepoName, type CommandRunner } from '../src/publish.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

async function spawnedApp(root: string, name: string): Promise<string> {
  const app = join(root, name)
  await mkdir(app, { recursive: true })
  await writeFile(join(app, SPAWN_RECORD_NAME), `${JSON.stringify({ version: 1, sourceCommit: 's0', createdAt: '2026-01-01T00:00:00.000Z', goalSha256: 'g', homePath: '.mutation-home', port: 40001 }, null, 2)}\n`)
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await writeFile(join(app, 'ui.ts'), 'ui\n')
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Mutation: M2 Interface'])
  return app
}

interface RecordedCall {
  readonly command: string
  readonly args: readonly string[]
}

type Outcome = { stdout?: string; stderr?: string; code?: number } | undefined

function fakeRunner(script: (call: RecordedCall) => Outcome): { runner: CommandRunner; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const runner: CommandRunner = async (command, args) => {
    const outcome = script({ command, args: [...args] })
    calls.push({ command, args: [...args] })
    return { stdout: '', stderr: '', code: 0, ...(outcome === undefined ? {} : outcome) }
  }
  return { runner, calls }
}

/** Standard gh scripting: owner octo-mother, repo exists per `viewExists`, origin wired per `remoteExists`. */
function ghScript(viewExists: boolean, pushFails = false, remoteExists = false): (call: RecordedCall) => Outcome {
  return call => {
    if (call.command === 'gh' && call.args[0] === 'api') return { stdout: 'octo-mother\n' }
    if (call.command === 'gh' && call.args[0] === 'repo' && call.args[1] === 'view') {
      return viewExists ? { stdout: 'name\n' } : { code: 1, stderr: 'not found\n' }
    }
    if (call.command === 'git' && call.args[0] === 'rev-parse') return { stdout: 'main\n' }
    if (call.command === 'git' && call.args[0] === 'remote' && call.args[1] === 'get-url') {
      return remoteExists ? { stdout: 'https://github.com/octo-mother/x.git\n' } : { code: 2, stderr: 'error: No such remote\n' }
    }
    if (call.command === 'git' && call.args[0] === 'push') {
      return pushFails ? { code: 128, stderr: 'fatal: rejected\n' } : { stdout: 'pushed\n' }
    }
    return undefined
  }
}

let workspace: string

afterAll(async () => {
  if (workspace !== undefined) await rm(workspace, { recursive: true, force: true })
})

describe('sanitizeRepoName', () => {
  it('folds app names into repository slugs', () => {
    expect(sanitizeRepoName('My App_v2!!')).toBe('my-app-v2')
    expect(sanitizeRepoName('---')).toBe('artifork-app')
  })
})

describe('defaultRunner', () => {
  it('resolves successful commands, failing exit codes, and unresolvable ones', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-github-runner-'))
    try {
      const ok = await defaultRunner('node', ['-e', 'console.log("ok")'], workspace, {})
      expect(ok).toEqual({ stdout: 'ok\n', stderr: '', code: 0 })
      const failed = await defaultRunner('node', ['-e', 'process.exit(7)'], workspace, {})
      expect(failed.code).toBe(7)
      await expect(defaultRunner('definitely-not-a-command-xyz', [], workspace, {})).rejects.toThrow()
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })
})

describe('githubPush', () => {
  it('refuses a directory without a spawn record', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-factory-github-'))
    workspace = root
    const app = join(root, 'plain')
    await mkdir(app)
    const { runner } = fakeRunner(ghScript(true))
    await expect(githubPush({ appPath: app, owner: 'octo-mother', run: runner })).rejects.toThrow('not a spawned factory app')
  })

  it('falls back to the default runner before refusing a non-app', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-factory-github-'))
    workspace = root
    const app = join(root, 'plain-fallback')
    await mkdir(app)
    await expect(githubPush({ appPath: app, owner: 'octo-mother' })).rejects.toThrow('not a spawned factory app')
  })

  it('refuses a dirty checkout before touching any command', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-factory-github-'))
    workspace = root
    const app = await spawnedApp(root, 'dirty-app')
    await writeFile(join(app, 'uncommitted.ts'), 'dirty\n')
    const { runner, calls } = fakeRunner(ghScript(true))
    await expect(githubPush({ appPath: app, owner: 'octo-mother', run: runner })).rejects.toThrow('not a clean checkout')
    expect(calls).toEqual([])
  })

  it('creates the repository, wires the remote, and pushes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-factory-github-'))
    workspace = root
    const app = await spawnedApp(root, 'new-app')
    const { runner, calls } = fakeRunner(ghScript(false))
    const report = await githubPush({ appPath: app, owner: 'octo-mother', run: runner })
    expect(report).toEqual({ app: 'new-app', repo: 'octo-mother/new-app', url: 'https://github.com/octo-mother/new-app', branch: 'main', created: true })
    expect(calls.some(call => call.command === 'gh' && call.args[0] === 'repo' && call.args[1] === 'create' && call.args[2] === 'octo-mother/new-app' && call.args[3] === '--private')).toBe(true)
    expect(calls.some(call => call.command === 'git' && call.args[0] === 'remote' && call.args[1] === 'add' && call.args[2] === 'origin' && call.args[3] === 'https://github.com/octo-mother/new-app.git')).toBe(true)
    expect(calls[calls.length - 1].args).toEqual(['push', '-u', 'origin', 'HEAD'])
  })

  it('detects the owner from the gh CLI and pushes an existing repository without recreating', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-factory-github-'))
    workspace = root
    const app = await spawnedApp(root, 'existing_app')
    const { runner, calls } = fakeRunner(ghScript(true, false, true))
    const report = await githubPush({ appPath: app, run: runner })
    expect(report).toEqual({ app: 'existing_app', repo: 'octo-mother/existing-app', url: 'https://github.com/octo-mother/existing-app', branch: 'main', created: false })
    expect(calls.some(call => call.command === 'gh' && call.args[0] === 'api' && call.args[1] === 'user')).toBe(true)
    expect(calls.some(call => call.command === 'gh' && call.args[0] === 'repo' && call.args[1] === 'create')).toBe(false)
    expect(calls.some(call => call.command === 'git' && call.args[0] === 'remote' && call.args[1] === 'add')).toBe(false)
  })

  it('respects an explicit repository name override', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-factory-github-'))
    workspace = root
    const app = await spawnedApp(root, 'named-app')
    const { runner, calls } = fakeRunner(ghScript(false))
    const report = await githubPush({ appPath: app, owner: 'acme', repo: 'custom-name', run: runner })
    expect(report.repo).toBe('acme/custom-name')
    expect(calls.some(call => call.command === 'gh' && call.args[0] === 'repo' && call.args[1] === 'create' && call.args[2] === 'acme/custom-name')).toBe(true)
  })

  it('fails loud when the push is rejected', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-factory-github-'))
    workspace = root
    const app = await spawnedApp(root, 'rejected-app')
    const { runner } = fakeRunner(ghScript(true, true))
    await expect(githubPush({ appPath: app, owner: 'octo-mother', run: runner })).rejects.toThrow('pushing octo-mother/rejected-app failed')
  })

  it('fails loud when the gh CLI returns an empty login', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-factory-github-'))
    workspace = root
    const app = await spawnedApp(root, 'anonymous-app')
    const { runner } = fakeRunner(call => (call.command === 'gh' && call.args[0] === 'api' ? { stdout: '\n' } : undefined))
    await expect(githubPush({ appPath: app, run: runner })).rejects.toThrow('empty login')
  })
})
