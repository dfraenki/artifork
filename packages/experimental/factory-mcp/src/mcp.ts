/**
 * The Artifork MCP surface: every spawned application exposed through one
 * Model Context Protocol server. The model mirrors the factory's shape \u2014
 * Artifork holds projects, each project is one factory of clones, and every
 * clone is a usable tool: besides the management verbs, the registry exposes
 * one `clone_<app>` capability tool per clone that sends the clone a task and
 * returns its report. A project scope pins the server to one project's
 * clones; an app scope pins it to a single clone. Tools reuse the
 * factory-link channel (inbox, outbox, file writes, pause flag), so external
 * MCP clients drive exactly what the console and the mother's tools drive.
 * @module @deepseek-ai/dsh-experimental-factory-mcp/mcp
 */

import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { GOAL_FILE_NAME, isPaused, readSpawnRecord } from '@deepseek-ai/dsh-experimental-factory'
import {
  appendLinkMessage,
  assertSafeAppName,
  clearOutbox,
  consoleView,
  readLinkMessages,
  setPaused,
  writeCloneFile,
  type LinkMessage,
} from '@deepseek-ai/dsh-experimental-factory-link'

/** The clone's workspace root every resource URI nests under. */
export const RESOURCE_ROOT = 'artifork://apps'

/** How long one capability-tool call sleeps between outbox polls. */
const REPLY_POLL_MS = 25

/** The default budget one capability-tool call spends waiting for the clone's report. */
const DEFAULT_REPLY_TIMEOUT_MS = 90_000

/** The maximum goal text embedded in one capability-tool description. */
const GOAL_DESCRIPTION_LIMIT = 300

/** One MCP tool: JSON-Schema input, plain-text output, loud failures. */
export interface McpTool {
  /** The tool name external clients call. */
  readonly name: string
  /** What the tool does, shown to the model driving the external client. */
  readonly description: string
  /** JSON Schema for the tool arguments. */
  readonly inputSchema: Record<string, unknown>
  /** Run the tool; a thrown error becomes an `isError` tool result. */
  readonly run: (args: Record<string, unknown>, signal: AbortSignal) => Promise<string>
}

/** One MCP resource: a read-only document on the resource root. */
export interface McpResource {
  /** The resource URI, e.g. `artifork://apps/piano/goal`. */
  readonly uri: string
  /** Human-readable name. */
  readonly name: string
  /** What the resource holds. */
  readonly description: string
  /** The MIME type the content is served as. */
  readonly mimeType: string
}

/** Everything one MCP endpoint serves; lists are read fresh on every call. */
export interface McpRegistry {
  /** Static server identity reported at initialize. */
  readonly serverInfo: { readonly name: string; readonly version: string }
  /** The tools available right now, including one capability tool per visible clone. */
  readonly tools: (signal: AbortSignal) => Promise<readonly McpTool[]>
  /** The resources available right now. */
  readonly resources: (signal: AbortSignal) => Promise<readonly McpResource[]>
  /** Read one resource URI into its text content. */
  readonly readResource: (uri: string, signal: AbortSignal) => Promise<{ uri: string; mimeType: string; text: string }>
}

/** The resolved scope of one MCP server instance. */
export interface McpScope {
  /** The apps directory the registry scans. */
  readonly appsDir: string
  /** A pinned app name when the server is scoped to one clone. */
  readonly app?: string
  /** A pinned project name when the server is scoped to one project's clones. */
  readonly project?: string
}

/** One scanned clone: the facts the capability plane needs. */
export interface CloneFact {
  /** The clone's app directory name. */
  readonly name: string
  /** The project (factory) the clone belongs to; a lone clone is its own project. */
  readonly project: string
  /** The clone's full frozen goal document. */
  readonly goal: string
  /** Whether the coach pause flag is present. */
  readonly paused: boolean
  /** The clone's reserved preview port, when its record carries one. */
  readonly port?: number
}

/** Scan the apps directory; only subdirectories holding a spawn record count as clones. */
export async function scanClones(appsDir: string, signal: AbortSignal): Promise<readonly CloneFact[]> {
  const dirents = await readdir(appsDir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const clones: CloneFact[] = []
  for (const dirent of dirents.filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const clonePath = join(appsDir, dirent.name)
    const record = await readSpawnRecord(clonePath, signal)
    if (record === null) continue
    const goal = await readFile(join(clonePath, GOAL_FILE_NAME), { encoding: 'utf8', signal }).catch(() => null)
    if (goal === null) continue
    clones.push({
      name: dirent.name,
      project: record.project ?? dirent.name,
      goal: goal.trim(),
      paused: await isPaused(clonePath),
      ...(record.port === undefined ? {} : { port: record.port }),
    })
  }
  return clones
}

/** The clone path for an app argument, respecting the scope pin. */
export function resolveApp(scope: McpScope, args: Record<string, unknown>): string {
  if (scope.app !== undefined) {
    const requested = args.app
    if (requested !== undefined && requested !== scope.app) {
      throw new Error(`this MCP server is scoped to the app ${JSON.stringify(scope.app)}; ${JSON.stringify(requested)} is outside it`)
    }
    return scope.app
  }
  return assertSafeAppName(args.app)
}

/** The app names this scope may touch, or null when the whole factory is visible. */
async function visibleApps(scope: McpScope, signal: AbortSignal): Promise<readonly string[] | null> {
  if (scope.app !== undefined) return [scope.app]
  if (scope.project === undefined) return null
  return (await scanClones(scope.appsDir, signal)).filter(clone => clone.project === scope.project).map(clone => clone.name)
}

/** Fail when a scoped server is asked about an app outside its project or app pin. */
async function assertVisibleApp(scope: McpScope, app: string, signal: AbortSignal): Promise<void> {
  const visible = await visibleApps(scope, signal)
  if (visible !== null && !visible.includes(app)) {
    throw new Error(
      `this MCP server is scoped to ${scope.app !== undefined ? 'the app' : 'the project'} ` +
      `${JSON.stringify(scope.app ?? scope.project)}; ${JSON.stringify(app)} is outside it`,
    )
  }
}

function requireText(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${key} must be a non-empty string`)
  return value
}

/** The last messages of a thread, oldest first, rendered as chat lines. */
function renderThread(thread: readonly LinkMessage[], limit: number): string {
  if (thread.length === 0) return 'no messages yet'
  return thread.slice(-limit).map(message => `- [${message.at}] ${message.from}: ${message.text}`).join('\n')
}

/** Build the app-parameter schema entries shared by the scoped tools. */
function appProperty(required: boolean): Record<string, unknown> {
  return {
    type: 'string',
    description: required ? 'The spawned application directory name.' : 'Optional; defaults to the app this server is scoped to.',
  }
}

/** The status, thread, and goal resources for every visible clone, read fresh. */
async function listResources(scope: McpScope, signal: AbortSignal): Promise<readonly McpResource[]> {
  const view = await consoleView(scope.appsDir, undefined, signal)
  const visible = await visibleApps(scope, signal)
  const resources: McpResource[] = []
  for (const app of view.apps) {
    if (visible !== null && !visible.includes(app.name)) continue
    const base = `${RESOURCE_ROOT}/${app.name}`
    resources.push(
      { uri: `${base}/status`, name: `${app.name} status`, description: `Milestone, pause state, and preview port for ${app.name}.`, mimeType: 'application/json' },
      { uri: `${base}/thread`, name: `${app.name} dialogue`, description: `The merged mother\u2194clone thread for ${app.name}.`, mimeType: 'text/markdown' },
      { uri: `${base}/goal`, name: `${app.name} goal`, description: `The frozen mutation goal of ${app.name}.`, mimeType: 'text/markdown' },
    )
  }
  return resources
}

/** Read one resource URI; unknown apps and out-of-scope apps fail loud. */
async function readResource(scope: McpScope, uri: string, signal: AbortSignal): Promise<{ uri: string; mimeType: string; text: string }> {
  const pattern = /^artifork:\/\/apps\/([^/]+)\/(goal|thread|status)$/
  const match = pattern.exec(uri)
  if (match === null) throw new Error(`unknown resource URI ${JSON.stringify(uri)}; resources live under ${RESOURCE_ROOT}/<app>/{goal,thread,status}`)
  const app = match[1] as string
  await assertVisibleApp(scope, app, signal)
  const view = await consoleView(scope.appsDir, undefined, signal)
  const entry = view.apps.find(candidate => candidate.name === app)
  if (entry === undefined) throw new Error(`no spawned app named ${JSON.stringify(app)}`)
  if (match[2] === 'goal') return { uri, mimeType: 'text/markdown', text: entry.goal }
  if (match[2] === 'thread') {
    return { uri, mimeType: 'text/markdown', text: renderThread(entry.thread, 200) }
  }
  return {
    uri,
    mimeType: 'application/json',
    text: JSON.stringify({
      app: entry.name,
      milestone: entry.milestone,
      milestonesTotal: entry.milestonesTotal,
      paused: entry.paused,
      ...(entry.previewPort === undefined ? {} : { previewPort: entry.previewPort }),
    }, undefined, 2),
  }
}

/** MCP tool names only allow letters, digits, underscores, and dashes. */
export function capabilityName(app: string): string {
  return app.replace(/[^A-Za-z0-9_-]/g, '_')
}

/** The goal text embedded in one capability-tool description, trimmed to the limit. */
export function goalDescription(goal: string): string {
  return goal.length > GOAL_DESCRIPTION_LIMIT ? `${goal.slice(0, GOAL_DESCRIPTION_LIMIT)}\u2026` : goal
}

/**
 * Wait for the clone's next outbox report after `afterAt`, polling until the
 * timeout budget runs out; null means the timeout elapsed with no report.
 */
export async function waitForReply(clonePath: string, afterAt: string, timeoutMs: number, signal: AbortSignal): Promise<string | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, REPLY_POLL_MS))
    const messages = await readLinkMessages(clonePath, 'outbox', signal)
    const fresh = messages.filter(message => message.at > afterAt)
    if (fresh.length > 0) return fresh.map(entry => entry.text).join('\n')
  }
  return null
}

/** Run one capability tool: queue the task, then wait for the clone's report. */
async function runCapability(clone: CloneFact, appsDir: string, args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
  const message = requireText(args, 'message')
  if (args.wait !== undefined && typeof args.wait !== 'boolean') throw new Error('wait must be a boolean')
  const timeoutMs = args.timeoutMs === undefined ? DEFAULT_REPLY_TIMEOUT_MS : args.timeoutMs
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('timeoutMs must be a positive number of milliseconds')
  }
  const clonePath = join(appsDir, clone.name)
  const before = await readLinkMessages(clonePath, 'outbox', signal)
  const last = before.at(-1)
  const lastAt = last === undefined ? '' : last.at
  const sent = await appendLinkMessage(clonePath, 'inbox', 'mother', message, signal)
  if (args.wait === false) {
    return `Queued for ${clone.name} at ${sent.at}; the clone reads its inbox at the next round start; read its report with artifork_clone_messages.`
  }
  const reply = await waitForReply(clonePath, lastAt, timeoutMs, signal)
  if (reply === null) {
    return `Queued for ${clone.name} at ${sent.at}; no report within ${timeoutMs}ms \u2014 the clone may still be working; poll artifork_clone_messages.`
  }
  return `[${clone.name} reports]\n${reply}`
}

/** One capability tool per clone: send the clone a task, get its report back. */
function capabilityTools(scope: McpScope, clones: readonly CloneFact[]): readonly McpTool[] {
  const used = new Map<string, string>()
  return clones.map(clone => {
    const name = `clone_${capabilityName(clone.name)}`
    const collision = used.get(name)
    if (collision !== undefined) {
      throw new Error(`capability tool name collision: ${JSON.stringify(collision)} and ${JSON.stringify(clone.name)} both map to ${JSON.stringify(name)}`)
    }
    used.set(name, clone.name)
    return {
      name,
      description: `Clone tool for ${clone.name} (project ${clone.project}). Goal: ${goalDescription(clone.goal)}`,
      inputSchema: {
        type: 'object',
        properties: {
          message: { type: 'string', description: 'The task or instruction for this clone; the frozen goal never changes through this tool.' },
          wait: { type: 'boolean', description: "Wait for the clone's next outbox report and return it (default true)." },
          timeoutMs: { type: 'number', description: 'How long to wait for the report, in milliseconds (default 90000).' },
        },
        required: ['message'],
        additionalProperties: false,
      },
      run: (args: Record<string, unknown>, signal: AbortSignal) => runCapability(clone, scope.appsDir, args, signal),
    } satisfies McpTool
  })
}

/** Build the factory tools for one scope: management verbs, then one capability tool per visible clone. */
export async function buildTools(scope: McpScope, signal: AbortSignal): Promise<readonly McpTool[]> {
  const clones = await scanClones(scope.appsDir, signal)
  const visible = await visibleApps(scope, signal)
  const capabilityClones = visible === null ? clones : clones.filter(clone => visible.includes(clone.name))
  const target = async (args: Record<string, unknown>, runSignal: AbortSignal): Promise<{ app: string; clonePath: string }> => {
    const app = resolveApp(scope, args)
    await assertVisibleApp(scope, app, runSignal)
    return { app, clonePath: join(scope.appsDir, app) }
  }
  const schemas = {
    app: appProperty(scope.app === undefined),
    text: { type: 'string', description: 'The instruction for the clone; never a goal change.' },
    clear: { type: 'boolean', description: 'Set to true to clear the outbox after reading.' },
    path: { type: 'string', description: 'Clone-relative file path; .git and .mutation-home are refused.' },
    content: { type: 'string', description: 'Full file content to write.' },
    paused: { type: 'boolean', description: 'True pauses the loop at the next round boundary; false resumes it.' },
  }
  const tools: McpTool[] = [
    {
      name: 'artifork_apps',
      description: 'List every spawned application: milestone progress, pause state, and preview port.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async run(_args, runSignal) {
        const view = await consoleView(scope.appsDir, undefined, runSignal)
        const listing = view.apps.filter(app => visible === null || visible.includes(app.name))
        if (listing.length === 0) return 'The factory has no spawned applications yet.'
        return listing.map(app =>
          `- ${app.name}: M${app.milestone}/${app.milestonesTotal}, ${app.paused ? 'paused' : 'running'}${app.previewPort === undefined ? '' : `, preview port ${app.previewPort}`}`).join('\n')
      },
    },
    {
      name: 'artifork_projects',
      description: 'List the factory\u2019s projects: each project is one factory of clones, and every clone is also exposed as its own tool.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async run(_args, _runSignal) {
        if (capabilityClones.length === 0) return 'The factory has no spawned clones yet; spawn one with the factory spawn tool first.'
        const projects = new Map<string, string[]>()
        for (const clone of capabilityClones) {
          const members = projects.get(clone.project)
          if (members === undefined) projects.set(clone.project, [clone.name])
          else members.push(clone.name)
        }
        return [...projects]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([project, members]) => `- ${project}: ${members.length} clone${members.length === 1 ? '' : 's'} (${members.join(', ')})`)
          .join('\n')
      },
    },
    {
      name: 'artifork_clone_status',
      description: 'Report one spawned application: milestone, pause state, preview, and its recent dialogue.',
      inputSchema: { type: 'object', properties: { app: schemas.app }, required: scope.app === undefined ? ['app'] : [], additionalProperties: false },
      async run(args, runSignal) {
        const { app } = await target(args, runSignal)
        const entry = (await consoleView(scope.appsDir, undefined, runSignal)).apps.find(candidate => candidate.name === app)
        if (entry === undefined) throw new Error(`no spawned app named ${JSON.stringify(app)}`)
        return [
          `${app}: M${entry.milestone}/${entry.milestonesTotal}, ${entry.paused ? 'paused' : 'running'}${entry.previewPort === undefined ? '' : `, preview port ${entry.previewPort}`}`,
          `Dialogue:\n${renderThread(entry.thread, 20)}`,
        ].join('\n')
      },
    },
    {
      name: 'artifork_message_clone',
      description: 'Send a spawned clone a direct instruction through its inbox; its loop reads it at the next round start.',
      inputSchema: { type: 'object', properties: { app: schemas.app, text: schemas.text }, required: scope.app === undefined ? ['app', 'text'] : ['text'], additionalProperties: false },
      async run(args, runSignal) {
        const { clonePath } = await target(args, runSignal)
        const message = await appendLinkMessage(clonePath, 'inbox', 'mother', requireText(args, 'text'), runSignal)
        return `Queued for ${resolveApp(scope, args)} at ${message.at}; the clone reads its inbox at the next round start.`
      },
    },
    {
      name: 'artifork_clone_messages',
      description: 'Read a spawned clone\'s outbox reports, optionally clearing the box after reading.',
      inputSchema: { type: 'object', properties: { app: schemas.app, clear: schemas.clear }, required: scope.app === undefined ? ['app'] : [], additionalProperties: false },
      async run(args, runSignal) {
        const { clonePath } = await target(args, runSignal)
        const messages = await readLinkMessages(clonePath, 'outbox', runSignal)
        if (args.clear === true && messages.length > 0) await clearOutbox(clonePath)
        return renderThread(messages, 200)
      },
    },
    {
      name: 'artifork_edit_clone_file',
      description: 'Write one file inside a spawned clone\'s checkout; the write stays uncommitted until the clone\'s next green checkpoint.',
      inputSchema: { type: 'object', properties: { app: schemas.app, path: schemas.path, content: schemas.content }, required: scope.app === undefined ? ['app', 'path', 'content'] : ['path', 'content'], additionalProperties: false },
      async run(args, runSignal) {
        const { clonePath } = await target(args, runSignal)
        const written = await writeCloneFile(clonePath, requireText(args, 'path'), requireText(args, 'content'), runSignal)
        return `Wrote ${written}; it stays uncommitted until the clone's next green checkpoint.`
      },
    },
    {
      name: 'artifork_pause_clone',
      description: 'Pause or resume a spawned clone\'s mutation loop; a running round finishes first.',
      inputSchema: { type: 'object', properties: { app: schemas.app, paused: schemas.paused }, required: scope.app === undefined ? ['app', 'paused'] : ['paused'], additionalProperties: false },
      async run(args, runSignal) {
        if (typeof args.paused !== 'boolean') throw new Error('paused must be a boolean')
        const { clonePath } = await target(args, runSignal)
        await setPaused(clonePath, args.paused, runSignal)
        return `${resolveApp(scope, args)} is now ${args.paused ? 'paused' : 'running'}; a round already in flight finishes first.`
      },
    },
  ]
  return [...tools, ...capabilityTools(scope, capabilityClones)]
}

/** Build the full registry for one scope: tools, resources, and reads. */
export function buildRegistry(scope: McpScope, serverInfo: { name: string; version: string }): McpRegistry {
  return {
    serverInfo,
    tools: signal => buildTools(scope, signal),
    resources: signal => listResources(scope, signal),
    readResource: (uri, signal) => readResource(scope, uri, signal),
  }
}
