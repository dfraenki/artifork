/**
 * The factory-link web console: when the composition runs the web GUI's
 * `webServer`, the plugin serves `GET /factory/console` (an HTML dialogue per
 * spawned application) and `GET /factory/console.json` (the same view as
 * JSON), plus three POST actions the console form submits: send the clone a
 * message, pause or resume its loop, and write a file inside its checkout.
 * @module @deepseek-ai/dsh-experimental-factory-link/web
 */

import type { IncomingMessage } from 'node:http'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  GOAL_FILE_NAME,
  MUTATION_HOME_NAME,
  PAUSE_FLAG_NAME,
  isPaused,
  loadLoopState,
  parseGoal,
  readSpawnRecord,
} from '@deepseek-ai/dsh-experimental-factory'
import { appendLinkMessage, readLinkMessages, type LinkMessage } from './link.ts'

/** The HTML console page path. */
export const CONSOLE_PAGE_PATH = '/factory/console'

/** The JSON console path. */
export const CONSOLE_JSON_PATH = '/factory/console.json'

/** POST target that appends one mother message to a clone's inbox. */
export const CONSOLE_MESSAGE_PATH = '/factory/console/message'

/** POST target that writes or clears the clone's coach pause flag. */
export const CONSOLE_PAUSE_PATH = '/factory/console/pause'

/** POST target that writes one file inside the clone's checkout. */
export const CONSOLE_FILE_PATH = '/factory/console/file'

/** One spawned application as the console renders it. */
export interface ConsoleAppView {
  /** The app's directory name. */
  readonly name: string
  /** Milestone the loop sits on. */
  readonly milestone: number
  /** Total milestones the goal defines. */
  readonly milestonesTotal: number
  /** Whether the coach pause flag is present. */
  readonly paused: boolean
  /** The app's frozen goal document, rendered read-only. */
  readonly goal: string
  /** The merged mother↔clone dialogue, oldest first. */
  readonly thread: readonly LinkMessage[]
  /** The clone's reserved preview port, when its spawn record carries one. */
  readonly previewPort?: number
  /** Absolute preview URL on the web server's own host, when the origin is known. */
  readonly previewHref?: string
}

/** Everything one console page render needs. */
export interface ConsoleViewModel {
  /** Readable spawned applications, sorted by name. */
  readonly apps: readonly ConsoleAppView[]
  /** ISO timestamp of the scan. */
  readonly generatedAt: string
}

/** Absolute preview URL on the web server's own host; undefined when unparseable. */
export function previewHref(origin: string | undefined, port: number): string | undefined {
  if (origin === undefined) return undefined
  try {
    const url = new URL(origin)
    url.port = String(port)
    return url.origin
  } catch {
    return undefined
  }
}

/** Escape a value for safe interpolation into HTML text and attribute contexts. */
export function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/**
 * Validate a spawned-application name coming from a POST body or tool call:
 * plain filename characters only, and never a directory traversal dot name.
 */
export function assertSafeAppName(name: unknown): string {
  if (typeof name !== 'string') throw new Error('app must be a string')
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name === '.' || name === '..') {
    throw new Error(`app ${JSON.stringify(name)} is not a safe spawned-application name`)
  }
  return name
}

/**
 * Resolve a clone-relative file path the mother may write, refusing anything
 * outside the clone's checkout and the two directories the mother must never
 * touch: the clone's git database and its mutation home (the link channel and
 * loop state live there).
 */
export function resolveCloneFile(clonePath: string, relativePath: string): string {
  if (relativePath.length === 0 || relativePath.startsWith('/')) {
    throw new Error('path must be a non-empty clone-relative path')
  }
  const target = resolve(clonePath, relativePath)
  const rel = relative(clonePath, target)
  if (rel.startsWith('..')) throw new Error(`path ${JSON.stringify(relativePath)} escapes the clone checkout`)
  if (rel.length === 0) throw new Error(`path ${JSON.stringify(relativePath)} must name a file inside the clone`)
  const head = rel.split(/[/\\]/)[0] as string
  if (head === '.git' || head === MUTATION_HOME_NAME) {
    throw new Error(`path ${JSON.stringify(relativePath)} must not touch ${head}`)
  }
  return target
}

/**
 * Write one file inside the clone's checkout on the mother's behalf. The
 * write stays uncommitted; the clone's next green checkpoint commits it as
 * its own work, keeping the mother out of the clone's git history.
 */
export async function writeCloneFile(
  clonePath: string, relativePath: string, content: string, signal?: AbortSignal,
): Promise<string> {
  if (typeof content !== 'string') throw new Error('content must be a string')
  const target = resolveCloneFile(clonePath, relativePath)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content, { encoding: 'utf8', signal })
  return relative(clonePath, target)
}

/**
 * Write or clear the clone's coach pause flag; the loop checks it before the
 * next checkpoint round, so an already-running round finishes first.
 */
export async function setPaused(clonePath: string, paused: boolean, signal?: AbortSignal): Promise<void> {
  if (paused) {
    await mkdir(dirname(join(clonePath, PAUSE_FLAG_NAME)), { recursive: true })
    await writeFile(join(clonePath, PAUSE_FLAG_NAME), 'paused by the factory console\n', { encoding: 'utf8', signal })
  } else {
    await rm(join(clonePath, PAUSE_FLAG_NAME), { force: true })
  }
}

/** Derive the renderable console view: one apps-dir scan plus each clone's dialogue. */
export async function consoleView(appsDir: string, origin?: string, signal?: AbortSignal): Promise<ConsoleViewModel> {
  const dirents = await readdir(appsDir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const apps: ConsoleAppView[] = []
  const readable = dirents.filter(dirent => dirent.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))
  for (const dirent of readable) {
    const clonePath = join(appsDir, dirent.name)
    const spawnRecord = await readSpawnRecord(clonePath, signal)
    if (spawnRecord === null) continue
    const goalMarkdown = await readFile(join(clonePath, GOAL_FILE_NAME), { encoding: 'utf8', signal })
    const goal = parseGoal(goalMarkdown)
    const state = await loadLoopState(clonePath, goal.milestones[0].id)
    const [inbox, outbox, paused] = await Promise.all([
      readLinkMessages(clonePath, 'inbox', signal),
      readLinkMessages(clonePath, 'outbox', signal),
      isPaused(clonePath),
    ])
    const app: {
      -readonly [K in keyof ConsoleAppView]: ConsoleAppView[K]
    } = {
      name: dirent.name,
      milestone: state.currentMilestone,
      milestonesTotal: goal.milestones.length,
      paused,
      goal: goalMarkdown.trim(),
      thread: [...inbox, ...outbox].sort((a, b) => a.at.localeCompare(b.at)),
    }
    const port = spawnRecord.port
    if (port !== undefined) {
      app.previewPort = port
      const href = previewHref(origin, port)
      if (href !== undefined) app.previewHref = href
    }
    apps.push(app)
  }
  return { apps, generatedAt: new Date().toISOString() }
}

/** Render the console view as one self-contained HTML page; every app value is escaped. */
export function renderConsolePage(view: ConsoleViewModel): string {
  const cards = view.apps.map(app => {
    const preview = app.previewHref === undefined
      ? ''
      : ` <a class="preview" href="${escapeHtml(app.previewHref)}">open preview ↗</a>`
    const thread = app.thread.length === 0
      ? '<li class="muted">no messages yet</li>'
      : app.thread.map(message =>
          `<li><span class="who ${message.from}">${escapeHtml(message.from)}</span> <span class="muted">${escapeHtml(message.at)}</span><br>${escapeHtml(message.text)}</li>`)
        .join('')
    const nextPause = app.paused ? 'false' : 'true'
    return [
      '<section class="app">',
      '<h2>',
      `<span class="badge ${app.paused ? 'paused' : 'running'}">${app.paused ? 'paused' : 'running'}</span>`,
      ` ${escapeHtml(app.name)}`,
      ` <span class="muted">M${app.milestone}/${app.milestonesTotal}</span>`,
      preview,
      '</h2>',
      `<details><summary>goal (read-only)</summary><pre>${escapeHtml(app.goal)}</pre></details>`,
      `<h3>Dialogue</h3><ul class="thread">${thread}</ul>`,
      `<form method="post" action="${CONSOLE_MESSAGE_PATH}">`,
      `<input type="hidden" name="app" value="${escapeHtml(app.name)}">`,
      '<textarea name="text" rows="2" placeholder="Tell the clone what to do next…" required></textarea>',
      '<button type="submit">Send message</button>',
      '</form>',
      `<form method="post" action="${CONSOLE_PAUSE_PATH}" class="inline">`,
      `<input type="hidden" name="app" value="${escapeHtml(app.name)}">`,
      `<input type="hidden" name="paused" value="${nextPause}">`,
      `<button type="submit">${app.paused ? 'Resume loop' : 'Pause loop'}</button>`,
      '</form>',
      `<form method="post" action="${CONSOLE_FILE_PATH}" class="stack">`,
      `<input type="hidden" name="app" value="${escapeHtml(app.name)}">`,
      '<input type="text" name="path" placeholder="clone-relative path, e.g. src/main.ts" required>',
      '<textarea name="content" rows="4" placeholder="Full file content the mother writes into the clone (uncommitted)"></textarea>',
      '<button type="submit">Write file</button>',
      '</form>',
      '</section>',
    ].join('\n')
  })
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Artifork console</title>',
    '<style>',
    'body { font-family: system-ui, sans-serif; margin: 2rem auto; max-width: 46rem; padding: 0 1rem; color: inherit; }',
    'h1 { font-size: 1.4rem; } h2 { font-size: 1.1rem; margin-bottom: 0.2rem; } .muted { opacity: 0.65; font-size: 0.9rem; }',
    '.badge { border: 1px solid currentColor; border-radius: 999px; padding: 0.05rem 0.55rem; font-size: 0.75rem; }',
    '.running { opacity: 1; } .paused { opacity: 0.75; }',
    'section.app { border-top: 1px solid color-mix(in srgb, currentColor 20%, transparent); padding: 1rem 0; }',
    'ul.thread { list-style: none; padding: 0; } ul.thread li { padding: 0.4rem 0; border-top: 1px dashed color-mix(in srgb, currentColor 15%, transparent); }',
    '.who { font-weight: 600; } .who.mother { color: darkcyan; } .who.clone { color: darkmagenta; }',
    'form { margin: 0.4rem 0; display: flex; flex-direction: column; gap: 0.4rem; } form.inline { display: inline-flex; flex-direction: row; }',
    'textarea, input[type="text"] { width: 100%; box-sizing: border-box; font: inherit; }',
    'pre { white-space: pre-wrap; }',
    '</style>',
    '</head>',
    '<body>',
    '<h1>Artifork console</h1>',
    '<p class="muted">Talk to your clones, pause or resume their loops, and write files into their checkouts. JSON: <a href="/factory/console.json">/factory/console.json</a></p>',
    view.apps.length === 0
      ? '<p class="muted">The console is empty: no spawned applications under the configured apps directory.</p>'
      : cards.join('\n'),
    `<p class="muted">Generated ${escapeHtml(view.generatedAt)}</p>`,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/** The trust surface consumed here; the browser-side connection package owns the full type. */
interface ConsoleConnection {
  requestRejection(request: { readonly headers: IncomingMessage['headers'] }): 401 | 403 | undefined
}

/** The web server surface consumed here: route registration plus the origin previews link against. */
interface ConsoleWebServer {
  getOrigin(): string
  register(route: { kind: 'exact'; path: string; resource: (request: Request) => Promise<Response> }): () => void
}

/** The error's message, or its string form for thrown non-errors. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** JSON error response the POST handlers return instead of throwing at the HTTP layer. */
function badRequest(message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status: 400,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

/** Parse one JSON-object body, or fail with a readable error the handler turns into a 400. */
async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const parsed: unknown = await request.json()
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('the request body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

function requireString(body: Record<string, unknown>, key: string): string {
  const value = body[key]
  if (typeof value !== 'string') throw new Error(`${key} must be a string`)
  return value
}

/**
 * Run one console POST action: parse the JSON object body, apply the action,
 * and answer JSON — action errors become 400 responses, not server crashes.
 */
async function handlePost(
  request: Request,
  action: (body: Record<string, unknown>) => Promise<Record<string, unknown>>,
): Promise<Response> {
  if (request.method !== 'POST') return badRequest('this route only accepts POST')
  let body: Record<string, unknown>
  try {
    body = await readJsonObject(request)
    const result = await action(body)
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    })
  } catch (error) {
    return badRequest(errorMessage(error))
  }
}

/**
 * Register every console route with the composition's connection fence in
 * front of them; the returned dispose removes all five routes.
 */
export function registerConsoleWeb(ctx: Context, appsDir: string): () => void {
  const webServer = Reflect.get(ctx, 'webServer') as ConsoleWebServer
  const connection = Reflect.get(ctx, 'connection') as ConsoleConnection
  const origin = webServer.getOrigin()
  const fenced = (resource: (request: Request) => Promise<Response>): ((request: Request) => Promise<Response>) =>
    async request => {
      const rejection = connection.requestRejection({ headers: Object.fromEntries(request.headers) })
      return rejection === undefined ? resource(request) : new Response(null, { status: rejection })
    }
  const disposeJson = webServer.register({
    kind: 'exact',
    path: CONSOLE_JSON_PATH,
    resource: fenced(async request => new Response(JSON.stringify(await consoleView(appsDir, origin, request.signal)), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    })),
  })
  const disposePage = webServer.register({
    kind: 'exact',
    path: CONSOLE_PAGE_PATH,
    resource: fenced(async request => new Response(renderConsolePage(await consoleView(appsDir, origin, request.signal)), {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    })),
  })
  const disposeMessage = webServer.register({
    kind: 'exact',
    path: CONSOLE_MESSAGE_PATH,
    resource: request => handlePost(request, async body => {
      const app = assertSafeAppName(body.app)
      const message = await appendLinkMessage(join(appsDir, app), 'inbox', 'mother', requireString(body, 'text'))
      return { ok: true, app, at: message.at }
    }),
  })
  const disposePause = webServer.register({
    kind: 'exact',
    path: CONSOLE_PAUSE_PATH,
    resource: request => handlePost(request, async body => {
      const app = assertSafeAppName(body.app)
      await setPaused(join(appsDir, app), body.paused === true)
      return { ok: true, app, paused: body.paused === true }
    }),
  })
  const disposeFile = webServer.register({
    kind: 'exact',
    path: CONSOLE_FILE_PATH,
    resource: request => handlePost(request, async body => {
      const app = assertSafeAppName(body.app)
      const written = await writeCloneFile(join(appsDir, app), requireString(body, 'path'), requireString(body, 'content'))
      return { ok: true, app, path: written }
    }),
  })
  return () => {
    disposeJson()
    disposePage()
    disposeMessage()
    disposePause()
    disposeFile()
  }
}

