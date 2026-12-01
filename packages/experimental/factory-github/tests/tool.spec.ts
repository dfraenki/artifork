import type { Context } from '@artifork/cordis'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME } from '@artifork/experimental-factory'
import { afterAll, describe, expect, it, vi } from 'vitest'
import * as factoryGithub from '../src/index.ts'
import type { CommandRunner } from '../src/publish.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

async function spawnedApp(root: string, name: string): Promise<string> {
  const app = join(root, name)
  await mkdir(app, { recursive: true })
  await writeFile(join(app, SPAWN_RECORD_NAME), `${JSON.stringify({ version: 1, sourceCommit: 's0', createdAt: '2026-01-01T00:00:00.000Z', goalSha256: 'g', homePath: '.mutation-home', port: 40003 }, null, 2)}\n`)
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await writeFile(join(app, 'ui.ts'), 'ui\n')
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Mutation: M2 Interface'])
  return app
}

type Outcome = { stdout?: string; stderr?: string; code?: number } | undefined

/** Standard gh scripting: owner octo-mother, repo exists per `viewExists`, origin wired per `remoteExists`. */
function ghScript(viewExists: boolean, remoteExists = false): (call: { command: string; args: readonly string[] }) => Outcome {
  return call => {
    if (call.command === 'gh' && call.args[0] === 'api') return { stdout: 'octo-mother\n' }
    if (call.command === 'gh' && call.args[0] === 'repo' && call.args[1] === 'view') {
      return viewExists ? { stdout: 'name\n' } : { code: 1, stderr: 'not found\n' }
    }
    if (call.command === 'git' && call.args[0] === 'rev-parse') return { stdout: 'main\n' }
    if (call.command === 'git' && call.args[0] === 'remote' && call.args[1] === 'get-url') {
      return remoteExists ? { stdout: 'https://github.com/octo-mother/x.git\n' } : { code: 2, stderr: 'error: No such remote\n' }
    }
    return undefined
  }
}

function fakeRunner(script: (call: { command: string; args: readonly string[] }) => Outcome): CommandRunner {
  return async (command, args) => {
    const outcome = script({ command, args: [...args] })
    return { stdout: '', stderr: '', code: 0, ...(outcome === undefined ? {} : outcome) }
  }
}

let workspace: string

afterAll(async () => {
  if (workspace !== undefined) await rm(workspace, { recursive: true, force: true })
})

function setup(config: factoryGithub.Config = {}, run?: CommandRunner): {
  section: ReturnType<typeof vi.fn>
  register: ReturnType<typeof vi.fn>
} {
  const section = vi.fn()
  const getSectionOrder = vi.fn((key: string) => (key === 'TOOL_FACTORY_GITHUB' ? 2684 : 0))
  const register = vi.fn()
  const ctx = {
    systemPrompt: { section, getSectionOrder },
    tools: { register },
    inject: vi.fn(),
  } as unknown as Context
  factoryGithub.apply(ctx, config, run)
  return { section, register }
}

function tool(config: factoryGithub.Config = {}, run?: CommandRunner): {
  execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>>
  render: (args: unknown, value: unknown) => unknown
} {
  const { register } = setup(config, run)
  const found = register.mock.calls
    .map(call => call[0] as { name: string })
    .find(registered => registered.name === 'factory_github_push')
  if (found === undefined) throw new Error('tool factory_github_push was not registered')
  const candidate = found as unknown as {
    execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>>
    output: { render: (args: unknown, value: unknown) => unknown }
  }
  return { execute: candidate.execute, render: candidate.output.render }
}

describe('resolveConfig', () => {
  it('defaults and refuses empties', () => {
    expect(factoryGithub.resolveConfig({})).toBe(process.cwd())
    expect(factoryGithub.resolveConfig({ repositoryPath: ' /x ' })).toBe('/x')
    expect(() => factoryGithub.resolveConfig({ repositoryPath: '  ' })).toThrow('repositoryPath must not be empty')
  })
})

describe('parsePushArgs', () => {
  it('validates appPath and the optional owner/repo', () => {
    expect(factoryGithub.parsePushArgs({ appPath: '/tmp/app' })).toEqual({ appPath: '/tmp/app' })
    expect(factoryGithub.parsePushArgs({ appPath: '/tmp/app', owner: 'octo' })).toEqual({ appPath: '/tmp/app', owner: 'octo' })
    expect(factoryGithub.parsePushArgs({ appPath: '/tmp/app', repo: 'custom' })).toEqual({ appPath: '/tmp/app', repo: 'custom' })
    expect(() => factoryGithub.parsePushArgs(null)).toThrow('must be an object')
    expect(() => factoryGithub.parsePushArgs('nope')).toThrow('must be an object')
    expect(() => factoryGithub.parsePushArgs({})).toThrow('non-empty appPath string')
    expect(() => factoryGithub.parsePushArgs({ appPath: 3 })).toThrow('non-empty appPath string')
    expect(() => factoryGithub.parsePushArgs({ appPath: '/a', owner: '' })).toThrow('owner must be a non-empty string')
    expect(() => factoryGithub.parsePushArgs({ appPath: '/a', repo: ' ' })).toThrow('repo must be a non-empty string')
  })
})

describe('renderPushReport', () => {
  it('renders created and existing pushes', () => {
    const created = factoryGithub.renderPushReport({ app: 'a', repo: 'octo/a', url: 'https://github.com/octo/a', branch: 'main', created: true })
    expect(String(created[0].text)).toContain('Pushed a to octo/a (branch main) (repository created): https://github.com/octo/a')
    const pushed = factoryGithub.renderPushReport({ app: 'a', repo: 'octo/a', url: 'https://github.com/octo/a', branch: 'main', created: false })
    expect(String(pushed[0].text)).toContain('Pushed a to octo/a (branch main): https://github.com/octo/a')
    expect(String(pushed[0].text)).not.toContain('repository created')
  })
})

describe('apply', () => {
  it('registers the policy and the tool in a factory checkout', () => {
    const { section, register } = setup({ repositoryPath: '/factory' })
    expect(section).toHaveBeenCalledWith(expect.objectContaining({ name: 'github:policy', order: 2684 }))
    expect(register).toHaveBeenCalledTimes(1)
    expect(tool({ repositoryPath: '/factory' }).execute).toBeTypeOf('function')
  })

  it('registers nothing inside a spawned clone', async () => {
    const clone = join('/tmp', `factory-github-clone-${Date.now()}`)
    await mkdir(clone, { recursive: true })
    await writeFile(join(clone, 'MUTATION_SPAWN.json'), '{}\n')
    const { section, register } = setup({ repositoryPath: clone })
    expect(section).not.toHaveBeenCalled()
    expect(register).not.toHaveBeenCalled()
  })

  it('rejects malformed arguments before pushing', async () => {
    const subject = tool({ repositoryPath: '/tmp' })
    await expect(subject.execute(null, { signal: new AbortController().signal })).rejects.toThrow()
    await expect(subject.execute({}, { signal: new AbortController().signal })).rejects.toThrow('missing required property')
  })
})

describe('tool execution', () => {
  it('pushes with the injected runner, detecting owner and repo when omitted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-factory-github-tool-'))
    workspace = root
    const app = await spawnedApp(root, 'tool-app')
    const subject = tool({ repositoryPath: root }, fakeRunner(ghScript(true, true)))
    const value = await subject.execute({ appPath: app }, { signal: new AbortController().signal })
    expect(value).toEqual({ app: 'tool-app', repo: 'octo-mother/tool-app', url: 'https://github.com/octo-mother/tool-app', branch: 'main', created: false })
    const text = String((subject.render({}, value) as { text: string }[])[0].text)
    expect(text).toContain('Pushed tool-app to octo-mother/tool-app (branch main): https://github.com/octo-mother/tool-app')
  })

  it('creates the repository when overrides name a missing one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-factory-github-tool-'))
    workspace = root
    const app = await spawnedApp(root, 'override-app')
    const subject = tool({ repositoryPath: root }, fakeRunner(ghScript(false)))
    const value = await subject.execute({ appPath: app, owner: 'acme', repo: 'custom' }, { signal: new AbortController().signal })
    expect(value.created).toBe(true)
    expect(value.repo).toBe('acme/custom')
  })

  it('refuses a non-app through the tool path without touching any command', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-factory-github-tool-'))
    workspace = root
    const plain = join(root, 'plain')
    await mkdir(plain)
    const subject = tool({ repositoryPath: root })
    await expect(subject.execute({ appPath: plain }, { signal: new AbortController().signal })).rejects.toThrow('not a spawned factory app')
  })
})
