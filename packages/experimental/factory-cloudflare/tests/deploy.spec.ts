import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import { PUBLISH_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory-catalog'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CloudflareConnection } from '../src/connect.ts'
import { DEFAULT_API_BASE } from '../src/connect.ts'
import { defaultRunner, deployToCloudflare, detectDeployUrl, sanitizeProjectName, type CommandRunner } from '../src/deploy.ts'

const run = promisify(execFile)
const CONNECTION: CloudflareConnection = { accountId: 'acc-1', apiToken: 'tok-1' }

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

function envelope(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

const fetchImpl = async (url: RequestInfo | URL): Promise<Response> => {
  const target = String(url)
  if (target.endsWith('/user/tokens/verify')) return envelope({ success: true, errors: [], result: { status: 'active' } })
  if (target.includes('/accounts/acc-1')) return envelope({ success: true, errors: [], result: { id: 'acc-1', name: 'Artifork' } })
  throw new Error(`unexpected request: ${target}`)
}

/** Create a completed spawned app with an optional committed publish record. */
async function completedApp(root: string, name: string, options: { withWeb?: boolean; publishTarget?: string } = {}): Promise<string> {
  const app = join(root, name)
  await mkdir(options.withWeb === false ? app : join(app, 'apps', 'web'), { recursive: true })
  await writeFile(join(app, SPAWN_RECORD_NAME), '{}\n')
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await writeFile(join(app, 'ui.ts'), 'ui\n')
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Mutation: M2 Interface'])
  if (options.publishTarget !== undefined) {
    const commit = await git(app, ['rev-parse', 'HEAD'])
    await writeFile(join(app, PUBLISH_RECORD_NAME), `${JSON.stringify({ version: 1, app: name, decision: 'manifest-ready', target: options.publishTarget, surface: 'web', commit, createdAt: '2026-01-01T00:00:00.000Z' }, null, 2)}\n`)
    await git(app, ['add', '-A'])
    await git(app, ['commit', '-m', 'Publish: cloudflare (manifest-ready)'])
  }
  return app
}

interface RecordedCall {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
}

/** A runner that records calls, creates the dist on build, and prints a deploy URL. */
function fakeRunner(options: { failInstall?: boolean; failBuild?: boolean; failDeploy?: boolean; skipDist?: boolean } = {}): { runner: CommandRunner; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const runner: CommandRunner = async (command, args, cwd, env) => {
    calls.push({ command, args, cwd, env })
    if (command === 'pnpm' && args[0] === 'install') {
      if (options.failInstall) return { stdout: '', stderr: 'lockfile drift', code: 1 }
      return { stdout: '', stderr: '', code: 0 }
    }
    if (command === 'pnpm' && args[0] === '--filter') {
      if (options.failBuild) return { stdout: '', stderr: 'compile error', code: 2 }
      if (options.skipDist !== true) await mkdir(join(cwd, 'apps', 'web', 'dist'), { recursive: true })
      return { stdout: '', stderr: '', code: 0 }
    }
    if (command === 'npx') {
      if (options.failDeploy) return { stdout: '', stderr: 'wrangler exploded', code: 3 }
      return { stdout: '✨ Deployment complete! Take a peek over at https://my-app.pages.dev ', stderr: '', code: 0 }
    }
    throw new Error(`unexpected command: ${command}`)
  }
  return { runner, calls }
}

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-cloudflare-deploy-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('sanitizeProjectName and detectDeployUrl', () => {
  it('folds names into project slugs and extracts deploy URLs', () => {
    expect(sanitizeProjectName('Mi App_v2!!')).toBe('mi-app-v2')
    expect(sanitizeProjectName('---')).toBe('artifork-app')
    expect(detectDeployUrl('all good: https://a-b.pages.dev/xyz done')).toBe('https://a-b.pages.dev/xyz')
    expect(detectDeployUrl('nothing here')).toBeUndefined()
  })
})

describe('defaultRunner', () => {
  it('resolves successful commands and rejects unresolvable ones', async () => {
    const ok = await defaultRunner('node', ['-e', 'console.log("ok")'], workspace, {})
    expect(ok).toEqual({ stdout: 'ok\n', stderr: '', code: 0 })
    await expect(defaultRunner('definitely-not-a-command-xyz', [], workspace, {})).rejects.toThrow()
  })

  it('resolves failing exit codes as results', async () => {
    const failed = await defaultRunner('node', ['-e', 'process.exit(7)'], workspace, {})
    expect(failed.code).toBe(7)
  })
})

describe('deployToCloudflare', () => {
  it('deploys a complete published app: verify, install, build, wrangler', async () => {
    const app = await completedApp(workspace, 'my-app', { publishTarget: 'cloudflare' })
    const { runner, calls } = fakeRunner()
    const report = await deployToCloudflare({ appPath: app, connection: CONNECTION, run: runner, fetchImpl, apiBase: DEFAULT_API_BASE, signal: new AbortController().signal })
    expect(report).toEqual({ app: 'my-app', project: 'my-app', commit: expect.any(String), url: 'https://my-app.pages.dev' })
    expect(calls.map(call => call.command)).toEqual(['pnpm', 'pnpm', 'npx'])
    expect(calls[0].args).toEqual(['install', '--frozen-lockfile'])
    expect(calls[1].args).toEqual(['--filter', '@deepseek-ai/dsh-web', 'run', 'build'])
    expect(calls[2].args).toEqual(['wrangler', 'pages', 'deploy', join('apps', 'web', 'dist'), '--project-name', 'my-app', '--branch', 'main'])
    expect(calls[2].env.CLOUDFLARE_API_TOKEN).toBe('tok-1')
    expect(calls[2].env.CLOUDFLARE_ACCOUNT_ID).toBe('acc-1')
  })

  it('refuses checkouts that are not factory apps', async () => {
    const bare = join(workspace, 'bare')
    await mkdir(bare, { recursive: true })
    const { runner } = fakeRunner()
    await expect(deployToCloudflare({ appPath: bare, connection: CONNECTION, run: runner, fetchImpl })).rejects.toThrow('not a spawned factory app')
  })

  it('refuses an incomplete application', async () => {
    const app = await completedApp(workspace, 'wip-app', { publishTarget: 'cloudflare' })
    await writeFile(join(app, 'dirty.ts'), 'dirty\n')
    const { runner } = fakeRunner()
    await expect(deployToCloudflare({ appPath: app, connection: CONNECTION, run: runner, fetchImpl })).rejects.toThrow('is not complete (status in-progress)')
  })

  it('refuses an application without a publish decision', async () => {
    const app = await completedApp(workspace, 'unpublished-app')
    const { runner } = fakeRunner()
    await expect(deployToCloudflare({ appPath: app, connection: CONNECTION, run: runner, fetchImpl })).rejects.toThrow('run factory_publish first')
  })

  it('refuses a publish decision for another target', async () => {
    const app = await completedApp(workspace, 'hostinger-app', { publishTarget: 'hostinger' })
    const { runner } = fakeRunner()
    await expect(deployToCloudflare({ appPath: app, connection: CONNECTION, run: runner, fetchImpl })).rejects.toThrow('was published to hostinger')
  })

  it('refuses a headless application', async () => {
    const app = await completedApp(workspace, 'headless-app', { withWeb: false, publishTarget: 'cloudflare' })
    const { runner } = fakeRunner()
    await expect(deployToCloudflare({ appPath: app, connection: CONNECTION, run: runner, fetchImpl })).rejects.toThrow('is a headless app')
  })

  it('reports install, build, missing-dist, and deploy failures', async () => {
    const app = await completedApp(workspace, 'failing-app', { publishTarget: 'cloudflare' })
    await expect(deployToCloudflare({ appPath: app, connection: CONNECTION, run: fakeRunner({ failInstall: true }).runner, fetchImpl }))
      .rejects.toThrow('installing failing-app failed (exit 1)')
    await expect(deployToCloudflare({ appPath: app, connection: CONNECTION, run: fakeRunner({ failBuild: true }).runner, fetchImpl }))
      .rejects.toThrow('building failing-app failed (exit 2)')
    await expect(deployToCloudflare({ appPath: app, connection: CONNECTION, run: fakeRunner({ skipDist: true }).runner, fetchImpl }))
      .rejects.toThrow('produced no web build')
    await expect(deployToCloudflare({ appPath: app, connection: CONNECTION, run: fakeRunner({ failDeploy: true }).runner, fetchImpl }))
      .rejects.toThrow('deploying failing-app failed (exit 3)')
  })

  it('falls back to the global fetch and the default runner before failing on verification', async () => {
    vi.stubGlobal('fetch', async (url: RequestInfo | URL): Promise<Response> => {
      if (String(url).endsWith('/user/tokens/verify')) return envelope({ success: true, errors: [], result: { status: 'disabled' } })
      throw new Error(`unexpected request: ${String(url)}`)
    })
    const app = await completedApp(workspace, 'stubbed-app', { publishTarget: 'cloudflare' })
    await expect(deployToCloudflare({ appPath: app, connection: CONNECTION })).rejects.toThrow('not active')
    vi.unstubAllGlobals()
  })

  it('rethrows publish-record read errors that are not a missing document', async () => {
    const app = await completedApp(workspace, 'blocked-app', { publishTarget: 'cloudflare' })
    await git(app, ['rm', PUBLISH_RECORD_NAME])
    await git(app, ['commit', '-m', 'Remove the publish record'])
    await mkdir(join(app, PUBLISH_RECORD_NAME), { recursive: true })
    const { runner } = fakeRunner()
    await expect(deployToCloudflare({ appPath: app, connection: CONNECTION, run: runner, fetchImpl })).rejects.toThrow()
  })

  it('reports a deployment without a detectable URL', async () => {
    const app = await completedApp(workspace, 'quiet-app', { publishTarget: 'cloudflare' })
    const calls: RecordedCall[] = []
    const runner: CommandRunner = async (command, args, cwd, env) => {
      calls.push({ command, args, cwd, env })
      if (command === 'pnpm' && args[0] === '--filter') await mkdir(join(cwd, 'apps', 'web', 'dist'), { recursive: true })
      return { stdout: 'uploaded', stderr: '', code: 0 }
    }
    const report = await deployToCloudflare({ appPath: app, connection: CONNECTION, run: runner, fetchImpl })
    expect(report).toEqual({ app: 'quiet-app', project: 'quiet-app', commit: expect.any(String) })
    expect(report.url).toBeUndefined()
  })
})
