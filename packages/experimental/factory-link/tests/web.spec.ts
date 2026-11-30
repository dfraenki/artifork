import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import {
  GOAL_FILE_NAME,
  MUTATION_HOME_NAME,
  PAUSE_FLAG_NAME,
  SPAWN_RECORD_NAME,
} from '@deepseek-ai/dsh-experimental-factory'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { appendLinkMessage } from '../src/link.ts'
import {
  CONSOLE_FILE_PATH,
  CONSOLE_JSON_PATH,
  CONSOLE_MESSAGE_PATH,
  CONSOLE_PAGE_PATH,
  CONSOLE_PAUSE_PATH,
  assertSafeAppName,
  consoleView,
  escapeHtml,
  errorMessage,
  previewHref,
  registerConsoleWeb,
  renderConsolePage,
  resolveCloneFile,
  setPaused,
  writeCloneFile,
} from '../src/web.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-link-web-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

/** Create a spawned-app fixture with the goal committed as the spawn baseline. */
async function appFixture(root: string, name: string, spawnRecord = '{}\n'): Promise<string> {
  const app = join(root, name)
  await mkdir(app, { recursive: true })
  await writeFile(join(app, SPAWN_RECORD_NAME), spawnRecord)
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Spawn mutation baseline'])
  return app
}

describe('previewHref', () => {
  it('swaps the port onto the web server origin and refuses unparseable origins', () => {
    expect(previewHref('http://localhost:8080/', 34567)).toBe('http://localhost:34567')
    expect(previewHref(undefined, 34567)).toBeUndefined()
    expect(previewHref('::::', 34567)).toBeUndefined()
  })
})

describe('escapeHtml', () => {
  it('escapes every HTML-significant character', () => {
    expect(escapeHtml('<script>"x"&amp;</script>')).toBe('&lt;script&gt;&quot;x&quot;&amp;amp;&lt;/script&gt;')
  })
})

describe('errorMessage', () => {
  it('reads an Error message and stringifies anything else', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom')
    expect(errorMessage('raw')).toBe('raw')
  })
})

describe('assertSafeAppName', () => {
  it('accepts plain names and refuses traversal and junk', () => {
    expect(assertSafeAppName('my-app_1.0')).toBe('my-app_1.0')
    expect(() => assertSafeAppName(42)).toThrow('app must be a string')
    expect(() => assertSafeAppName('..')).toThrow('not a safe spawned-application name')
    expect(() => assertSafeAppName('.')).toThrow('not a safe spawned-application name')
    expect(() => assertSafeAppName('a/b')).toThrow('not a safe spawned-application name')
    expect(() => assertSafeAppName('a b')).toThrow('not a safe spawned-application name')
    expect(() => assertSafeAppName('')).toThrow('not a safe spawned-application name')
  })
})

describe('resolveCloneFile', () => {
  it('resolves clone-relative paths and refuses escapes and protected roots', () => {
    const clone = join(workspace, 'resolve-clone')
    expect(resolveCloneFile(clone, 'src/main.ts')).toBe(join(clone, 'src/main.ts'))
    expect(resolveCloneFile(clone, 'nested/../ok.ts')).toBe(join(clone, 'ok.ts'))
    expect(() => resolveCloneFile(clone, '')).toThrow('non-empty clone-relative path')
    expect(() => resolveCloneFile(clone, '/etc/passwd')).toThrow('non-empty clone-relative path')
    expect(() => resolveCloneFile(clone, '../outside')).toThrow('escapes the clone checkout')
    expect(() => resolveCloneFile(clone, '.')).toThrow('must name a file inside the clone')
    expect(() => resolveCloneFile(clone, '.git/config')).toThrow('must not touch .git')
    expect(() => resolveCloneFile(clone, join(MUTATION_HOME_NAME, 'link/inbox.jsonl'))).toThrow('must not touch')
  })
})

describe('writeCloneFile', () => {
  it('writes the file, creates parent directories, and reports the clone-relative path', async () => {
    const clone = join(workspace, 'write-clone')
    await mkdir(clone, { recursive: true })
    await expect(writeCloneFile(clone, 'deep/dir/file.ts', 'export {}')).resolves.toBe(join('deep/dir/file.ts'))
    await expect(readFile(join(clone, 'deep/dir/file.ts'), 'utf8')).resolves.toBe('export {}')
    await expect(writeCloneFile(clone, 'file.ts', 42 as unknown as string)).rejects.toThrow('content must be a string')
  })
})

describe('setPaused', () => {
  it('writes and clears the coach pause flag', async () => {
    const clone = join(workspace, 'pause-clone')
    await mkdir(clone, { recursive: true })
    await setPaused(clone, true)
    await expect(readFile(join(clone, PAUSE_FLAG_NAME), 'utf8')).resolves.toContain('paused by the factory console')
    await setPaused(clone, false)
    await expect(setPaused(clone, false)).resolves.toBeUndefined()
  })
})

describe('consoleView', () => {
  it('returns an empty view for a missing apps directory', async () => {
    const view = await consoleView(join(workspace, 'missing'))
    expect(view.apps).toEqual([])
  })

  it('fails on an apps directory that is not a directory', async () => {
    const filePath = join(workspace, 'not-a-dir')
    await writeFile(filePath, 'x', 'utf8')
    await expect(consoleView(filePath)).rejects.toThrow()
  })

  it('skips directories without a spawn record', async () => {
    const root = join(workspace, 'skip-root')
    await mkdir(join(root, 'plain-dir'), { recursive: true })
    const view = await consoleView(root)
    expect(view.apps).toEqual([])
  })

  it('carries the milestone, pause state, goal, thread, and preview link', async () => {
    const app = await appFixture(workspace, 'web-live', JSON.stringify({
      version: 1, sourceCommit: 'a'.repeat(40), createdAt: '2026-01-01T00:00:00.000Z',
      goalSha256: 'b'.repeat(64), homePath: '.mutation-home', port: 34567,
    }, null, 2))
    await appendLinkMessage(app, 'inbox', 'mother', 'focus M2')
    await appendLinkMessage(app, 'outbox', 'clone', 'M1 green')
    await setPaused(app, true)
    const view = await consoleView(workspace, 'http://localhost:8080')
    const entry = view.apps.find(item => item.name === 'web-live')
    expect(entry).toMatchObject({
      milestone: 1, milestonesTotal: 2, paused: true, previewPort: 34567,
      previewHref: 'http://localhost:34567', goal: GOAL.trim(),
    })
    expect(entry?.thread.map(message => message.text)).toEqual(['focus M2', 'M1 green'])
    await setPaused(app, false)
  })

  it('omits the preview link without an origin and without a spawn port', async () => {
    await appFixture(workspace, 'web-quiet')
    const view = await consoleView(workspace)
    const entry = view.apps.find(item => item.name === 'web-quiet')
    expect(entry?.previewPort).toBeUndefined()
    expect(entry?.previewHref).toBeUndefined()
    expect(entry?.paused).toBe(false)
    const withPort = await appFixture(workspace, 'web-port-only', JSON.stringify({
      version: 1, sourceCommit: 'a'.repeat(40), createdAt: '2026-01-01T00:00:00.000Z',
      goalSha256: 'b'.repeat(64), homePath: '.mutation-home', port: 34568,
    }, null, 2))
    const ported = await consoleView(workspace).then(view => view.apps.find(item => item.name === 'web-port-only'))
    expect(ported?.previewPort).toBe(34568)
    expect(ported?.previewHref).toBeUndefined()
    await rm(withPort, { recursive: true, force: true })
  })
})

describe('renderConsolePage', () => {
  it('renders every app card, dialogue, and form', async () => {
    const app = await appFixture(workspace, 'web-render', JSON.stringify({
      version: 1, sourceCommit: 'a'.repeat(40), createdAt: '2026-01-01T00:00:00.000Z',
      goalSha256: 'b'.repeat(64), homePath: '.mutation-home', port: 34569,
    }, null, 2))
    await setPaused(app, true)
    const view = await consoleView(workspace, 'http://localhost:8080')
    const html = renderConsolePage(view)
    expect(html).toContain('<title>Artifork console</title>')
    expect(html).toContain('web-render')
    expect(html).toContain(CONSOLE_MESSAGE_PATH)
    expect(html).toContain(CONSOLE_PAUSE_PATH)
    expect(html).toContain(CONSOLE_FILE_PATH)
    expect(html).toContain('Resume loop')
    expect(html).toContain('open preview ↗')
    expect(html).toContain('M2: Interface')
    await setPaused(app, false)
    const running = renderConsolePage(await consoleView(workspace, 'http://localhost:8080'))
    expect(running).toContain('Pause loop')
  })

  it('renders the empty state and a thread-less app', async () => {
    const html = renderConsolePage({ apps: [], generatedAt: '2026-01-01T00:00:00.000Z' })
    expect(html).toContain('The console is empty')
    const quiet = renderConsolePage(await consoleView(workspace))
    expect(quiet).toContain('no messages yet')
  })
})

interface RegisteredRoute {
  kind: 'exact'
  path: string
  resource: (request: Request) => Promise<Response>
}

interface FakeWeb {
  origin: string
  routes: Map<string, RegisteredRoute>
  disposed: number
}

function fakeWebServer(origin = 'http://localhost:8080'): { web: FakeWeb; service: unknown } {
  const web: FakeWeb = { origin, routes: new Map(), disposed: 0 }
  const service = {
    getOrigin: () => web.origin,
    register: (route: RegisteredRoute) => {
      web.routes.set(route.path, route)
      return () => {
        web.disposed += 1
        web.routes.delete(route.path)
      }
    },
  }
  return { web, service }
}

function fakeCtx(service: unknown, rejection: 401 | 403 | undefined = undefined): Context {
  return { webServer: service, connection: { requestRejection: () => rejection } } as unknown as Context
}

function route(web: FakeWeb, path: string): RegisteredRoute {
  const found = web.routes.get(path)
  if (found === undefined) throw new Error(`route ${path} was not registered`)
  return found
}

function jsonRequest(path: string, body: unknown, method = 'POST'): Request {
  if (method === 'GET') return new Request(`http://localhost:8080${path}`, { method })
  return new Request(`http://localhost:8080${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

describe('registerConsoleWeb', () => {
  it('registers all five routes behind the connection fence and disposes them together', async () => {
    const { web, service } = fakeWebServer()
    const ctx = fakeCtx(service)
    const dispose = registerConsoleWeb(ctx, workspace)
    for (const path of [CONSOLE_JSON_PATH, CONSOLE_PAGE_PATH, CONSOLE_MESSAGE_PATH, CONSOLE_PAUSE_PATH, CONSOLE_FILE_PATH]) {
      expect(web.routes.has(path)).toBe(true)
    }
    dispose()
    expect(web.disposed).toBe(5)
    expect(web.routes.size).toBe(0)
  })

  it('serves the JSON and HTML views', async () => {
    const { web, service } = fakeWebServer()
    registerConsoleWeb(fakeCtx(service), workspace)
    const json = await route(web, CONSOLE_JSON_PATH).resource(new Request('http://localhost:8080/factory/console.json'))
    expect(json.status).toBe(200)
    const view = await json.json() as { apps: unknown[] }
    expect(Array.isArray(view.apps)).toBe(true)
    const page = await route(web, CONSOLE_PAGE_PATH).resource(new Request('http://localhost:8080/factory/console'))
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('Artifork console')
  })

  it('rejects unauthenticated requests with the connection status', async () => {
    const { web, service } = fakeWebServer()
    registerConsoleWeb(fakeCtx(service, 401), workspace)
    for (const path of [CONSOLE_JSON_PATH, CONSOLE_PAGE_PATH]) {
      const response = await route(web, path).resource(new Request(`http://localhost:8080${path}`))
      expect(response.status).toBe(401)
    }
  })

  it('queues a message through POST and answers 400 for junk', async () => {
    const { web, service } = fakeWebServer()
    registerConsoleWeb(fakeCtx(service), workspace)
    const handler = route(web, CONSOLE_MESSAGE_PATH).resource
    const ok = await handler(jsonRequest(CONSOLE_MESSAGE_PATH, { app: 'web-live', text: 'hello clone' }))
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({ ok: true, app: 'web-live' })
    await expect(readFile(join(workspace, 'web-live', MUTATION_HOME_NAME, 'link', 'inbox.jsonl'), 'utf8'))
      .resolves.toContain('hello clone')
    const notPost = await handler(jsonRequest(CONSOLE_MESSAGE_PATH, {}, 'GET'))
    expect(notPost.status).toBe(400)
    expect(((await notPost.json()) as { error: string }).error).toBe('this route only accepts POST')
    const badJson = await handler(new Request('http://localhost:8080/x', { method: 'POST', body: 'not json' }))
    expect(badJson.status).toBe(400)
    const notObject = await handler(jsonRequest(CONSOLE_MESSAGE_PATH, [1, 2]))
    expect(notObject.status).toBe(400)
    const badApp = await handler(jsonRequest(CONSOLE_MESSAGE_PATH, { app: '../escape', text: 'x' }))
    expect(badApp.status).toBe(400)
    const noText = await handler(jsonRequest(CONSOLE_MESSAGE_PATH, { app: 'web-live' }))
    expect(noText.status).toBe(400)
  })

  it('pauses and resumes through POST and answers 400 for a bad app', async () => {
    const { web, service } = fakeWebServer()
    registerConsoleWeb(fakeCtx(service), workspace)
    const handler = route(web, CONSOLE_PAUSE_PATH).resource
    const pause = await handler(jsonRequest(CONSOLE_PAUSE_PATH, { app: 'web-live', paused: true }))
    expect(await pause.json()).toMatchObject({ ok: true, paused: true })
    await expect(readFile(join(workspace, 'web-live', PAUSE_FLAG_NAME), 'utf8')).resolves.toBeTruthy()
    const resume = await handler(jsonRequest(CONSOLE_PAUSE_PATH, { app: 'web-live', paused: false }))
    expect(await resume.json()).toMatchObject({ ok: true, paused: false })
    const badApp = await handler(jsonRequest(CONSOLE_PAUSE_PATH, { app: '.', paused: true }))
    expect(badApp.status).toBe(400)
  })

  it('writes files through POST and refuses escapes and junk', async () => {
    const { web, service } = fakeWebServer()
    registerConsoleWeb(fakeCtx(service), workspace)
    const handler = route(web, CONSOLE_FILE_PATH).resource
    const ok = await handler(jsonRequest(CONSOLE_FILE_PATH, { app: 'web-live', path: 'notes.md', content: '# notes' }))
    expect(await ok.json()).toMatchObject({ ok: true, path: join('notes.md') })
    await expect(readFile(join(workspace, 'web-live', 'notes.md'), 'utf8')).resolves.toBe('# notes')
    const escape = await handler(jsonRequest(CONSOLE_FILE_PATH, { app: 'web-live', path: '../outside', content: 'x' }))
    expect(escape.status).toBe(400)
    const gitPath = await handler(jsonRequest(CONSOLE_FILE_PATH, { app: 'web-live', path: '.git/config', content: 'x' }))
    expect(gitPath.status).toBe(400)
    const noPath = await handler(jsonRequest(CONSOLE_FILE_PATH, { app: 'web-live', content: 'x' }))
    expect(noPath.status).toBe(400)
  })
})
