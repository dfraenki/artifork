import type { Context } from '@deepseek-ai/cordis'
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as verifyLive from '../src/index.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

async function spawnedApp(root: string, name: string, port: number): Promise<string> {
  const app = join(root, name)
  await mkdir(app, { recursive: true })
  await writeFile(join(app, SPAWN_RECORD_NAME), `${JSON.stringify({ version: 1, sourceCommit: 's0', createdAt: '2026-01-01T00:00:00.000Z', goalSha256: 'g', homePath: '.mutation-home', port }, null, 2)}\n`)
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await writeFile(join(app, 'ui.ts'), 'ui\n')
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Mutation: M2 Interface'])
  return app
}

function setup(config: verifyLive.Config = {}): {
  section: ReturnType<typeof vi.fn>
  register: ReturnType<typeof vi.fn>
} {
  const section = vi.fn()
  const getSectionOrder = vi.fn((key: string) => (key === 'TOOL_FACTORY_VERIFY_LIVE' ? 2683 : 0))
  const register = vi.fn()
  const ctx = {
    systemPrompt: { section, getSectionOrder },
    tools: { register },
    inject: vi.fn(),
  } as unknown as Context
  verifyLive.apply(ctx, config)
  return { section, register }
}

function tool(config: verifyLive.Config = {}): {
  execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>>
  render: (args: unknown, value: unknown) => unknown
} {
  const { register } = setup(config)
  const found = register.mock.calls
    .map(call => call[0] as { name: string })
    .find(registered => registered.name === 'factory_verify_live')
  if (found === undefined) throw new Error('tool factory_verify_live was not registered')
  const candidate = found as unknown as {
    execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>>
    output: { render: (args: unknown, value: unknown) => unknown }
  }
  return { execute: candidate.execute, render: candidate.output.render }
}

describe('resolveConfig', () => {
  it('defaults and refuses empties', () => {
    expect(verifyLive.resolveConfig({})).toBe(process.cwd())
    expect(verifyLive.resolveConfig({ repositoryPath: ' /x ' })).toBe('/x')
    expect(() => verifyLive.resolveConfig({ repositoryPath: '  ' })).toThrow('repositoryPath must not be empty')
  })
})

describe('parseVerifyArgs', () => {
  it('validates appPath and the optional timeout', () => {
    expect(verifyLive.parseVerifyArgs({ appPath: '/tmp/app' })).toEqual({ appPath: '/tmp/app' })
    expect(verifyLive.parseVerifyArgs({ appPath: '/tmp/app', timeoutMs: 1000 })).toEqual({ appPath: '/tmp/app', timeoutMs: 1000 })
    expect(() => verifyLive.parseVerifyArgs(null)).toThrow('must be an object')
    expect(() => verifyLive.parseVerifyArgs('nope')).toThrow('must be an object')
    expect(() => verifyLive.parseVerifyArgs({})).toThrow('non-empty appPath string')
    expect(() => verifyLive.parseVerifyArgs({ appPath: 3 })).toThrow('non-empty appPath string')
    expect(() => verifyLive.parseVerifyArgs({ appPath: '/a', timeoutMs: 0 })).toThrow('positive number')
    expect(() => verifyLive.parseVerifyArgs({ appPath: '/a', timeoutMs: 'soon' })).toThrow('positive number')
  })
})

describe('renderVerification', () => {
  it('renders green with evidence and red with the error', () => {
    const green = verifyLive.renderVerification({
      verification: {
        version: 1, app: 'a', url: 'http://127.0.0.1:1/', checkedAt: '2026-01-01T00:00:00.000Z',
        httpStatus: 200, bodyBytes: 10, healthStatus: 200, durationMs: 5, ok: true,
      },
      recordPath: '/a/LIVE_VERIFICATION.json',
      commit: 'abcdef1234567890',
    })
    expect(String(green[0].text)).toContain('GREEN: a serves HTTP 200 at http://127.0.0.1:1/ in 5ms (health 200)')
    expect(String(green[0].text)).toContain('Evidence committed at abcdef123456')
    const red = verifyLive.renderVerification({
      verification: {
        version: 1, app: 'a', url: 'http://127.0.0.1:1/', checkedAt: '2026-01-01T00:00:00.000Z',
        httpStatus: 0, durationMs: 5, ok: false, error: 'the preview never answered',
      },
    })
    expect(String(red[0].text)).toContain('RED: the preview never answered')
    expect(String(red[0].text)).not.toContain('Evidence')
  })
})

describe('apply', () => {
  it('registers the policy and the tool in a factory checkout', () => {
    const { section, register } = setup({ repositoryPath: '/factory' })
    expect(section).toHaveBeenCalledWith(expect.objectContaining({ name: 'verify-live:policy', order: 2683 }))
    expect(register).toHaveBeenCalledTimes(1)
    expect(tool({ repositoryPath: '/factory' }).execute).toBeTypeOf('function')
  })

  it('registers nothing inside a spawned clone', async () => {
    const clone = join('/tmp', `verify-live-clone-${Date.now()}`)
    await mkdir(clone, { recursive: true })
    await writeFile(join(clone, 'MUTATION_SPAWN.json'), '{}\n')
    const { section, register } = setup({ repositoryPath: clone })
    expect(section).not.toHaveBeenCalled()
    expect(register).not.toHaveBeenCalled()
  })

  it('rejects malformed arguments before probing', async () => {
    const subject = tool({ repositoryPath: '/tmp' })
    await expect(subject.execute(null, { signal: new AbortController().signal })).rejects.toThrow()
    await expect(subject.execute({}, { signal: new AbortController().signal })).rejects.toThrow('missing required property')
  })
})

describe('tool execution against real previews', () => {
  let workspace: string
  let healthPort: number
  let brokenPort: number
  let servers: Server[] = []

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-verify-live-tool-'))
    const listen = (handler: (request: unknown, response: unknown) => void): Promise<number> =>
      new Promise(resolve => {
        const server = createServer(handler as never)
        servers.push(server)
        server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))
      })
    healthPort = await listen((req, res) => {
      const url = (req as { url?: string }).url ?? '/'
      const r = res as { writeHead: (code: number, headers?: Record<string, string>) => void; end: (body: string) => void }
      if (url === '/api/health') {
        r.writeHead(200, { 'content-type': 'application/json' })
        r.end('{"ok":true}')
        return
      }
      r.writeHead(200, { 'content-type': 'text/html' })
      r.end('<html>serving</html>')
    })
    brokenPort = await listen((_req, res) => {
      const r = res as { writeHead: (code: number, headers?: Record<string, string>) => void; end: () => void }
      r.writeHead(500, { 'content-type': 'text/html' })
      r.end()
    })
  })

  afterAll(async () => {
    for (const server of servers) server.close()
    servers = []
    await rm(workspace, { recursive: true, force: true })
  })

  it('commits green evidence through the tool path', async () => {
    const app = await spawnedApp(workspace, 'tool-green-app', healthPort)
    const subject = tool({ repositoryPath: workspace })
    const value = await subject.execute({ appPath: app, timeoutMs: 2000 }, { signal: new AbortController().signal })
    expect(value.ok).toBe(true)
    expect(value.httpStatus).toBe(200)
    expect(value.healthStatus).toBe(200)
    expect(value.commit).not.toBeUndefined()
    const text = String((subject.render({}, value) as { text: string }[])[0].text)
    expect(text).toContain('GREEN: tool-green-app serves HTTP 200')
    expect(text).toContain('Evidence committed at')
  })

  it('reports a red probe through the tool path without evidence', async () => {
    const app = await spawnedApp(workspace, 'tool-broken-app', brokenPort)
    const subject = tool({ repositoryPath: workspace })
    const value = await subject.execute({ appPath: app }, { signal: new AbortController().signal })
    expect(value.ok).toBe(false)
    expect(value.error).toContain('HTTP 500')
    expect(value.commit).toBeUndefined()
    const text = String((subject.render({}, value) as { text: string }[])[0].text)
    expect(text).toContain('RED:')
    expect(text).not.toContain('Evidence')
  })

  it('renders green without a health note when the app exposes no health endpoint', () => {
    const subject = tool({ repositoryPath: '/tmp' })
    const text = String((subject.render({}, {
      version: 1, app: 'a', url: 'http://127.0.0.1:1/', checkedAt: '2026-01-01T00:00:00.000Z',
      httpStatus: 200, bodyBytes: 10, durationMs: 5, ok: true,
    }) as { text: string }[])[0].text)
    expect(text).toContain('GREEN: a serves HTTP 200')
    expect(text).not.toContain('health')
  })
})
