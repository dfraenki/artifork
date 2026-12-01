import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@artifork/cordis'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME } from '@artifork/experimental-factory'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as cloudflare from '../src/index.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

function envelope(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

function apiConnection() {
  return async (url: RequestInfo | URL): Promise<Response> => {
    const target = String(url)
    if (target.endsWith('/user/tokens/verify')) return envelope({ success: true, errors: [], result: { status: 'active' } })
    if (target.includes('/accounts/acc-9')) return envelope({ success: true, errors: [], result: { id: 'acc-9', name: 'Artifork' } })
    throw new Error(`unexpected request: ${target}`)
  }
}

interface SetupResult {
  section: ReturnType<typeof vi.fn>
  getSectionOrder: ReturnType<typeof vi.fn>
  register: ReturnType<typeof vi.fn>
}

function setup(config: cloudflare.Config = {}): SetupResult {
  const section = vi.fn()
  const getSectionOrder = vi.fn((key: string) => (key === 'TOOL_FACTORY_CLOUDFLARE' ? 2690 : 0))
  const register = vi.fn()
  const inject = vi.fn()
  const ctx = {
    systemPrompt: { section, getSectionOrder },
    tools: { register },
    inject,
  } as unknown as Context
  cloudflare.apply(ctx, config)
  return { section, getSectionOrder, register }
}

type ToolName = 'cloudflare_connect' | 'cloudflare_deploy' | 'factory_remix'

function tool(name: ToolName, config: cloudflare.Config = {}): {
  execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>>
  render: (args: unknown, value: unknown) => unknown
} {
  const { register } = setup(config)
  const found = register.mock.calls
    .map(call => call[0] as { name: string })
    .find(registered => registered.name === name)
  if (found === undefined) throw new Error(`tool ${name} was not registered`)
  const candidate = found as unknown as {
    execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>>
    output: { render: (args: unknown, value: unknown) => unknown }
  }
  return { execute: candidate.execute, render: candidate.output.render }
}

function exec(): { signal: AbortSignal } {
  return { signal: new AbortController().signal } as never
}

let workspace: string
let home: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-cloudflare-tool-'))
  home = await mkdtemp(join(tmpdir(), 'artifork-factory-cloudflare-home-'))
})

afterAll(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await rm(workspace, { recursive: true, force: true })
  await rm(home, { recursive: true, force: true })
})

describe('resolveConfig', () => {
  it('defaults to the process working directory and the apps subdirectory', () => {
    expect(cloudflare.resolveConfig({})).toEqual({ repositoryPath: process.cwd(), appsDir: join(process.cwd(), 'apps') })
    expect(() => cloudflare.resolveConfig({ repositoryPath: '   ' })).toThrow('repositoryPath must not be empty')
    expect(() => cloudflare.resolveConfig({ appsDir: '   ' })).toThrow('appsDir must not be empty')
  })
})

describe('parseConnectArgs and parseAppPathArgs', () => {
  it('validates every argument shape', () => {
    expect(cloudflare.parseConnectArgs({ apiToken: 'tok', accountId: 'acc' })).toEqual({ apiToken: 'tok', accountId: 'acc' })
    expect(() => cloudflare.parseConnectArgs(null)).toThrow('must be an object')
    expect(() => cloudflare.parseConnectArgs('nope')).toThrow('must be an object')
    expect(() => cloudflare.parseConnectArgs({})).toThrow('non-empty apiToken string')
    expect(() => cloudflare.parseConnectArgs({ apiToken: ' ' })).toThrow('non-empty apiToken string')
    expect(() => cloudflare.parseConnectArgs({ apiToken: 'tok' })).toThrow('non-empty accountId string')
    expect(cloudflare.parseAppPathArgs({ appPath: '/tmp/app' }, 'factory_remix')).toEqual({ appPath: '/tmp/app' })
    expect(() => cloudflare.parseAppPathArgs(null, 'factory_remix')).toThrow('must be an object')
    expect(() => cloudflare.parseAppPathArgs({}, 'factory_remix')).toThrow('non-empty appPath string')
    expect(() => cloudflare.parseAppPathArgs({ appPath: 3 }, 'factory_remix')).toThrow('non-empty appPath string')
  })
})

describe('render helpers', () => {
  it('renders without ever echoing the token', () => {
    const connect = cloudflare.renderConnect('/home/secret', { id: 'acc-9', name: 'Artifork' })
    expect(String(connect[0].text)).toContain('harness home')
    expect(String(connect[0].text)).toContain('never inside a checkout')
    expect(String(connect[0].text)).not.toContain('tok-')
    const deploy = cloudflare.renderDeploy({ app: 'a', project: 'a', commit: 'abcdef123456', url: 'https://a.pages.dev' })
    expect(String(deploy[0].text)).toContain('https://a.pages.dev')
    const quiet = cloudflare.renderDeploy({ app: 'a', project: 'a', commit: 'abcdef123456' })
    expect(String(quiet[0].text)).not.toContain('undefined')
    const remix = cloudflare.renderRemix({ app: 'a', workerDir: '/w', entry: '/w/index.ts', commit: 'abcdef123456' })
    expect(String(remix[0].text)).toContain('serverless structure')
  })
})

describe('apply', () => {
  it('registers the cloudflare policy and all three tools in a factory checkout', () => {
    const { section, getSectionOrder, register } = setup({ repositoryPath: workspace })
    expect(getSectionOrder).toHaveBeenCalledWith('TOOL_FACTORY_CLOUDFLARE')
    expect(section).toHaveBeenCalledWith(expect.objectContaining({
      name: 'cloudflare:policy',
      order: 2690,
      text: expect.stringContaining('Never echo or commit the API token'),
    }))
    expect(register).toHaveBeenCalledTimes(3)
    expect(tool('cloudflare_connect', { repositoryPath: workspace }).execute).toBeTypeOf('function')
    expect(tool('cloudflare_deploy', { repositoryPath: workspace }).execute).toBeTypeOf('function')
    expect(tool('factory_remix', { repositoryPath: workspace }).execute).toBeTypeOf('function')
  })

  it('registers nothing inside a spawned clone', async () => {
    const clone = join(workspace, 'apply-clone')
    await mkdir(clone, { recursive: true })
    await writeFile(join(clone, SPAWN_RECORD_NAME), '{}\n')
    const { section, register } = setup({ repositoryPath: clone })
    expect(section).not.toHaveBeenCalled()
    expect(register).not.toHaveBeenCalled()
  })
})

describe('tool executions', () => {
  it('cloudflare_connect verifies and stores the connection in the harness home', async () => {
    vi.stubEnv('ARTIFORK_HOME', home)
    vi.stubGlobal('fetch', apiConnection())
    const connect = tool('cloudflare_connect', { repositoryPath: workspace })
    const value = await connect.execute({ apiToken: 'tok-9', accountId: 'acc-9' }, exec())
    expect(value).toEqual({ account: 'Artifork', accountId: 'acc-9', connectionPath: join(home, 'factory', 'cloudflare-connection.json') })
    const stored = JSON.parse(await readFile(join(home, 'factory', 'cloudflare-connection.json'), 'utf8'))
    expect(stored).toEqual({ accountId: 'acc-9', apiToken: 'tok-9' })
  })

  it('cloudflare_deploy refuses to run without a stored connection', async () => {
    vi.stubEnv('ARTIFORK_HOME', join(home, 'empty-home'))
    const deploy = tool('cloudflare_deploy', { repositoryPath: workspace })
    await expect(deploy.execute({ appPath: join(workspace, 'any-app') }, exec())).rejects.toThrow('call cloudflare_connect first')
  })

  it('cloudflare_deploy runs the pipeline through the injected runner', async () => {
    vi.stubEnv('ARTIFORK_HOME', home)
    vi.stubGlobal('fetch', apiConnection())
    const app = join(workspace, 'deploy-tool-app')
    await mkdir(join(app, 'apps', 'web'), { recursive: true })
    await writeFile(join(app, SPAWN_RECORD_NAME), '{}\n')
    await writeFile(join(app, GOAL_FILE_NAME), GOAL)
    await git(app, ['init'])
    await git(app, ['config', 'user.name', 'Fixture'])
    await git(app, ['config', 'user.email', 'fixture@example.test'])
    await writeFile(join(app, 'ui.ts'), 'ui\n')
    await git(app, ['add', '-A'])
    await git(app, ['commit', '-m', 'Mutation: M2 Interface'])
    const commit = await git(app, ['rev-parse', 'HEAD'])
    await writeFile(join(app, 'PUBLISH_RECORD.json'), `${JSON.stringify({ version: 1, app: 'deploy-tool-app', decision: 'manifest-ready', target: 'cloudflare', surface: 'web', commit, createdAt: '2026-01-01T00:00:00.000Z' }, null, 2)}\n`)
    await git(app, ['add', '-A'])
    await git(app, ['commit', '-m', 'Publish: cloudflare (manifest-ready)'])
    const calls: string[] = []
    const run = async (_command: string, args: readonly string[], cwd: string): Promise<{ stdout: string; stderr: string; code: number }> => {
      calls.push(args.join(' '))
      if (args[0] === '--filter') await mkdir(join(cwd, 'apps', 'web', 'dist'), { recursive: true })
      if (args[0] === 'wrangler') return { stdout: 'see https://deploy-tool-app.pages.dev', stderr: '', code: 0 }
      return { stdout: '', stderr: '', code: 0 }
    }
    const register = vi.fn()
    const ctx = {
      systemPrompt: { section: vi.fn(), getSectionOrder: vi.fn(() => 2690) },
      tools: { register },
      inject: vi.fn(),
    } as unknown as Context
    cloudflare.apply(ctx, { repositoryPath: workspace }, {}, run)
    const registered = register.mock.calls.map(call => call[0] as { name: string; output: { render: (args: unknown, value: unknown) => unknown }; execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>> })
    const deployTool = registered.find(entry => entry.name === 'cloudflare_deploy')!
    const value = await deployTool.execute({ appPath: app }, exec())
    expect(value).toEqual({ app: 'deploy-tool-app', project: 'deploy-tool-app', commit: expect.any(String), url: 'https://deploy-tool-app.pages.dev' })
    expect(String((deployTool.output.render({}, value) as { text: string }[])[0].text)).toContain('deploy-tool-app.pages.dev')
    const connectTool = registered.find(entry => entry.name === 'cloudflare_connect')!
    expect(String((connectTool.output.render({}, { account: 'Artifork', accountId: 'acc-9', connectionPath: '/h' }) as { text: string }[])[0].text)).toContain('harness home')
    expect(calls[0]).toContain('install')

    const quietApp = join(workspace, 'deploy-quiet-app')
    await mkdir(join(quietApp, 'apps', 'web'), { recursive: true })
    await writeFile(join(quietApp, SPAWN_RECORD_NAME), '{}\n')
    await writeFile(join(quietApp, GOAL_FILE_NAME), GOAL)
    await git(quietApp, ['init'])
    await git(quietApp, ['config', 'user.name', 'Fixture'])
    await git(quietApp, ['config', 'user.email', 'fixture@example.test'])
    await writeFile(join(quietApp, 'ui.ts'), 'ui\n')
    await git(quietApp, ['add', '-A'])
    await git(quietApp, ['commit', '-m', 'Mutation: M2 Interface'])
    const quietCommit = await git(quietApp, ['rev-parse', 'HEAD'])
    await writeFile(join(quietApp, 'PUBLISH_RECORD.json'), `${JSON.stringify({ version: 1, app: 'deploy-quiet-app', decision: 'manifest-ready', target: 'cloudflare', surface: 'web', commit: quietCommit, createdAt: '2026-01-01T00:00:00.000Z' }, null, 2)}\n`)
    await git(quietApp, ['add', '-A'])
    await git(quietApp, ['commit', '-m', 'Publish: cloudflare (manifest-ready)'])
    const quietRun = async (_command: string, args: readonly string[], cwd: string): Promise<{ stdout: string; stderr: string; code: number }> => {
      if (args[0] === '--filter') await mkdir(join(cwd, 'apps', 'web', 'dist'), { recursive: true })
      return { stdout: 'uploaded', stderr: '', code: 0 }
    }
    const quietRegister = vi.fn()
    const quietCtx = {
      systemPrompt: { section: vi.fn(), getSectionOrder: vi.fn(() => 2690) },
      tools: { register: quietRegister },
      inject: vi.fn(),
    } as unknown as Context
    cloudflare.apply(quietCtx, { repositoryPath: workspace }, {}, quietRun)
    const quietTool = (quietRegister.mock.calls.map(call => call[0] as { name: string; execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>> }).find(entry => entry.name === 'cloudflare_deploy'))!
    const quietValue = await quietTool.execute({ appPath: quietApp }, exec())
    expect(quietValue).toEqual({ app: 'deploy-quiet-app', project: 'deploy-quiet-app', commit: expect.any(String) })
    expect(quietValue.url).toBeUndefined()
  })

  it('cloudflare_deploy propagates verification failures without a runner override', async () => {
    vi.stubEnv('ARTIFORK_HOME', home)
    vi.stubGlobal('fetch', async (url: RequestInfo | URL): Promise<Response> => {
      if (String(url).endsWith('/user/tokens/verify')) return envelope({ success: true, errors: [], result: { status: 'disabled' } })
      throw new Error(`unexpected request: ${String(url)}`)
    })
    const register = vi.fn()
    const ctx = {
      systemPrompt: { section: vi.fn(), getSectionOrder: vi.fn(() => 2690) },
      tools: { register },
      inject: vi.fn(),
    } as unknown as Context
    cloudflare.apply(ctx, { repositoryPath: workspace })
    const registered = register.mock.calls.map(call => call[0] as { name: string; execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>> })
    const deployTool = registered.find(entry => entry.name === 'cloudflare_deploy')!
    const app = join(workspace, 'deploy-tool-app')
    await expect(deployTool.execute({ appPath: app }, exec())).rejects.toThrow('not active')
    vi.unstubAllGlobals()
  })

  it('factory_remix restructures a complete app', async () => {
    vi.stubEnv('ARTIFORK_HOME', home)
    const app = join(workspace, 'remix-tool-app')
    await mkdir(join(app, 'apps', 'web'), { recursive: true })
    await writeFile(join(app, SPAWN_RECORD_NAME), '{}\n')
    await writeFile(join(app, GOAL_FILE_NAME), GOAL)
    await git(app, ['init'])
    await git(app, ['config', 'user.name', 'Fixture'])
    await git(app, ['config', 'user.email', 'fixture@example.test'])
    await writeFile(join(app, 'ui.ts'), 'ui\n')
    await git(app, ['add', '-A'])
    await git(app, ['commit', '-m', 'Mutation: M2 Interface'])
    const remix = tool('factory_remix', { repositoryPath: workspace })
    const value = await remix.execute({ appPath: app }, exec())
    expect(value.commit).not.toBe('')
    expect(value.workerDir).toBe(join(app, 'worker'))
    expect(String((remix.render({}, value) as { text: string }[])[0].text)).toContain('serverless structure')
  })

  it('rejects malformed arguments before execute runs', async () => {
    const connect = tool('cloudflare_connect', { repositoryPath: workspace })
    await expect(connect.execute(null, exec())).rejects.toThrow()
    const deploy = tool('cloudflare_deploy', { repositoryPath: workspace })
    await expect(deploy.execute({}, exec())).rejects.toThrow('missing required property')
    const remix = tool('factory_remix', { repositoryPath: workspace })
    await expect(remix.execute('nope', exec())).rejects.toThrow()
  })
})
