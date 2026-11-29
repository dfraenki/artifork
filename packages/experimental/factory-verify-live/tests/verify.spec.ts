import { createServer, type Server } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { previewUrl, readVerification, recordVerification, verifyAndRecord, verifyLive } from '../src/verify.ts'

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

let workspace: string
let greenPort: number
let healthPort: number
let brokenPort: number
let emptyPort: number
let htmlOnlyPort: number
let rawPort: number
let servers: Server[] = []

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-verify-live-'))
  const listen = (handler: (request: unknown, response: unknown) => void): Promise<number> =>
    new Promise(resolve => {
      const server = createServer(handler as never)
      servers.push(server)
      server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))
    })
  greenPort = await listen((_req, res) => {
    const r = res as { writeHead: (code: number, headers: Record<string, string>) => void; end: (body: string) => void }
    r.writeHead(200, { 'content-type': 'text/html' })
    r.end('<!doctype html><title>ok</title>')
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
    r.end('<html>with health</html>')
  })
  brokenPort = await listen((_req, res) => {
    const r = res as { writeHead: (code: number, headers: Record<string, string>) => void; end: () => void }
    r.writeHead(500, { 'content-type': 'text/html' })
    r.end()
  })
  emptyPort = await listen((_req, res) => {
    const r = res as { writeHead: (code: number, headers: Record<string, string>) => void; end: () => void }
    r.writeHead(204, { 'content-type': 'text/plain' })
    r.end()
  })
  htmlOnlyPort = await listen((req, res) => {
    const url = (req as { url?: string }).url ?? '/'
    const r = res as { writeHead: (code: number, headers?: Record<string, string>) => void; end: (body?: string) => void }
    if (url === '/api/health') {
      r.writeHead(404, { 'content-type': 'text/plain' })
      r.end('no health here')
      return
    }
    r.writeHead(200, { 'content-type': 'text/html' })
    r.end('<html>surface only</html>')
  })
  rawPort = await listen((_req, res) => {
    const r = res as { writeHead: (code: number, headers?: Record<string, string>) => void; end: (body: string) => void }
    r.writeHead(200)
    r.end('raw body')
  })
})

afterAll(async () => {
  for (const server of servers) server.close()
  servers = []
  await rm(workspace, { recursive: true, force: true })
})

describe('previewUrl', () => {
  it('maps the reserved port to the loopback URL', () => {
    expect(previewUrl(4321)).toBe('http://127.0.0.1:4321/')
  })
})

describe('verifyLive', () => {
  it('refuses checkouts that are not factory apps', async () => {
    const bare = join(workspace, 'bare')
    await mkdir(bare, { recursive: true })
    await expect(verifyLive({ appPath: bare })).rejects.toThrow('not a spawned factory app')
  })

  it('reports red when the preview never answers', async () => {
    const app = await spawnedApp(workspace, 'dark-app', 1)
    const result = await verifyLive({ appPath: app, timeoutMs: 1500 })
    expect(result.ok).toBe(false)
    expect(result.httpStatus).toBe(0)
    expect(result.error).toContain('did not answer')
    expect(result.url).toBe('http://127.0.0.1:1/')
  })

  it('reports green with health and commits evidence end to end', async () => {
    const app = await spawnedApp(workspace, 'green-app', healthPort)
    const report = await verifyAndRecord({ appPath: app })
    expect(report.verification.ok).toBe(true)
    expect(report.verification.httpStatus).toBe(200)
    expect(report.verification.healthStatus).toBe(200)
    expect(report.verification.bodyBytes).toBeGreaterThan(0)
    expect(report.verification.contentType).toContain('text/html')
    expect(report.commit).not.toBeUndefined()
    expect(report.recordPath).toBe(join(app, 'LIVE_VERIFICATION.json'))
    const stored = JSON.parse(await readFile(join(app, 'LIVE_VERIFICATION.json'), 'utf8'))
    expect(stored.ok).toBe(true)
    expect(await readVerification(app)).toEqual(report.verification)
    expect(await git(app, ['log', '-1', '--format=%s'])).toBe('Live verification: preview serves HTTP 200')
  })

  it('reports red for a serving but broken surface and never commits', async () => {
    const app = await spawnedApp(workspace, 'broken-app', brokenPort)
    const result = await verifyLive({ appPath: app })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('HTTP 500')
    await expect(recordVerification(app, result)).rejects.toThrow('red verification is never committed')
    await expect(readVerification(app)).resolves.toBeUndefined()
  })

  it('treats a body-less 2xx as red', async () => {
    const app = await spawnedApp(workspace, 'empty-app', emptyPort)
    const result = await verifyLive({ appPath: app })
    expect(result.ok).toBe(false)
    expect(result.healthStatus).toBe(204)
  })

  it('reports green without a health endpoint when only the surface answers', async () => {
    const app = await spawnedApp(workspace, 'html-only-app', htmlOnlyPort)
    const result = await verifyLive({ appPath: app })
    expect(result.ok).toBe(true)
    expect(result.healthStatus).toBeUndefined()
  })

  it('records no content type and no health status when the surface is raw and health is down', async () => {
    const app = await spawnedApp(workspace, 'raw-app', rawPort)
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/api/health')) throw new Error('health down')
      return fetch(url, init)
    }) as typeof fetch
    const result = await verifyLive({ appPath: app, fetchImpl, signal: new AbortController().signal })
    expect(result.ok).toBe(true)
    expect(result.contentType).toBeUndefined()
    expect(result.bodyBytes).toBe(8)
    expect(result.healthStatus).toBeUndefined()
  })

  it('stringifies non-Error probe failures into the red reason', async () => {
    const app = await spawnedApp(workspace, 'string-app', 0)
    const fetchImpl = (async () => {
      throw 'boom-string'
    }) as unknown as typeof fetch
    const result = await verifyLive({ appPath: app, fetchImpl })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('boom-string')
  })

  it('returns a red report without evidence from verifyAndRecord', async () => {
    const app = await spawnedApp(workspace, 'and-red-app', brokenPort)
    const report = await verifyAndRecord({ appPath: app })
    expect(report.verification.ok).toBe(false)
    expect(report.commit).toBeUndefined()
    expect(report.recordPath).toBeUndefined()
    expect(await readVerification(app)).toBeUndefined()
  })

  it('rethrows read errors that are not a missing record', async () => {
    const app = await spawnedApp(workspace, 'eisdir-app', 0)
    await mkdir(join(app, 'LIVE_VERIFICATION.json'))
    await expect(readVerification(app)).rejects.toThrow()
  })
})
