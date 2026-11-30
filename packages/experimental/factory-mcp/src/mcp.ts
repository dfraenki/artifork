/**
 * The Artifork MCP surface: every spawned application exposed through one
 * Model Context Protocol server. The factory-complete scope lists the apps
 * and parameterizes every tool by app name; a single-app scope pins the tools
 * to one clone. Tools reuse the factory-link channel (inbox, outbox, file
 * writes, pause flag), so external MCP clients drive exactly what the
 * console and the mother's tools drive.
 * @module @deepseek-ai/dsh-experimental-factory-mcp/mcp
 */

import { join } from 'node:path'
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
  /** The tools available right now. */
  readonly tools: () => readonly McpTool[]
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

/** The status, thread, and goal resources for every spawned app, read fresh. */
async function listResources(scope: McpScope, signal: AbortSignal): Promise<readonly McpResource[]> {
  const view = await consoleView(scope.appsDir, undefined, signal)
  const resources: McpResource[] = []
  for (const app of view.apps) {
    const base = `${RESOURCE_ROOT}/${app.name}`
    resources.push(
      { uri: `${base}/status`, name: `${app.name} status`, description: `Milestone, pause state, and preview port for ${app.name}.`, mimeType: 'application/json' },
      { uri: `${base}/thread`, name: `${app.name} dialogue`, description: `The merged mother↔clone thread for ${app.name}.`, mimeType: 'text/markdown' },
      { uri: `${base}/goal`, name: `${app.name} goal`, description: `The frozen mutation goal of ${app.name}.`, mimeType: 'text/markdown' },
    )
  }
  return resources
}

/** Read one resource URI; unknown apps and unknown document kinds fail loud. */
async function readResource(scope: McpScope, uri: string, signal: AbortSignal): Promise<{ uri: string; mimeType: string; text: string }> {
  const pattern = /^artifork:\/\/apps\/([^/]+)\/(goal|thread|status)$/
  const match = pattern.exec(uri)
  if (match === null) throw new Error(`unknown resource URI ${JSON.stringify(uri)}; resources live under ${RESOURCE_ROOT}/<app>/{goal,thread,status}`)
  const app = match[1] as string
  if (scope.app !== undefined && app !== scope.app) {
    throw new Error(`this MCP server is scoped to the app ${JSON.stringify(scope.app)}; ${JSON.stringify(app)} is outside it`)
  }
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

/** Build the six factory tools for one scope, over the factory-link channel. */
export function buildTools(scope: McpScope): readonly McpTool[] {
  const clonePath = (args: Record<string, unknown>): string => join(scope.appsDir, resolveApp(scope, args))
  const schemas = {
    app: appProperty(scope.app === undefined),
    text: { type: 'string', description: 'The instruction for the clone; never a goal change.' },
    clear: { type: 'boolean', description: 'Set to true to clear the outbox after reading.' },
    path: { type: 'string', description: 'Clone-relative file path; .git and .mutation-home are refused.' },
    content: { type: 'string', description: 'Full file content to write.' },
    paused: { type: 'boolean', description: 'True pauses the loop at the next round boundary; false resumes it.' },
  }
  return [
    {
      name: 'artifork_apps',
      description: 'List every spawned application: milestone progress, pause state, and preview port.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async run(_args, signal) {
        const view = await consoleView(scope.appsDir, undefined, signal)
        if (view.apps.length === 0) return 'The factory has no spawned applications yet.'
        return view.apps.map(app =>
          `- ${app.name}: M${app.milestone}/${app.milestonesTotal}, ${app.paused ? 'paused' : 'running'}${app.previewPort === undefined ? '' : `, preview port ${app.previewPort}`}`).join('\n')
      },
    },
    {
      name: 'artifork_clone_status',
      description: 'Report one spawned application: milestone, pause state, preview, and its recent dialogue.',
      inputSchema: { type: 'object', properties: { app: schemas.app }, required: scope.app === undefined ? ['app'] : [], additionalProperties: false },
      async run(args, signal) {
        const app = resolveApp(scope, args)
        const entry = (await consoleView(scope.appsDir, undefined, signal)).apps.find(candidate => candidate.name === app)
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
      async run(args, signal) {
        const message = await appendLinkMessage(clonePath(args), 'inbox', 'mother', requireText(args, 'text'), signal)
        return `Queued for ${resolveApp(scope, args)} at ${message.at}; the clone reads its inbox at the next round start.`
      },
    },
    {
      name: 'artifork_clone_messages',
      description: 'Read a spawned clone\'s outbox reports, optionally clearing the box after reading.',
      inputSchema: { type: 'object', properties: { app: schemas.app, clear: schemas.clear }, required: scope.app === undefined ? ['app'] : [], additionalProperties: false },
      async run(args, signal) {
        const path = clonePath(args)
        const messages = await readLinkMessages(path, 'outbox', signal)
        if (args.clear === true && messages.length > 0) await clearOutbox(path)
        return renderThread(messages, 200)
      },
    },
    {
      name: 'artifork_edit_clone_file',
      description: 'Write one file inside a spawned clone\'s checkout; the write stays uncommitted until the clone\'s next green checkpoint.',
      inputSchema: { type: 'object', properties: { app: schemas.app, path: schemas.path, content: schemas.content }, required: scope.app === undefined ? ['app', 'path', 'content'] : ['path', 'content'], additionalProperties: false },
      async run(args, signal) {
        const written = await writeCloneFile(clonePath(args), requireText(args, 'path'), requireText(args, 'content'), signal)
        return `Wrote ${written}; it stays uncommitted until the clone's next green checkpoint.`
      },
    },
    {
      name: 'artifork_pause_clone',
      description: 'Pause or resume a spawned clone\'s mutation loop; a running round finishes first.',
      inputSchema: { type: 'object', properties: { app: schemas.app, paused: schemas.paused }, required: scope.app === undefined ? ['app', 'paused'] : ['paused'], additionalProperties: false },
      async run(args, signal) {
        if (typeof args.paused !== 'boolean') throw new Error('paused must be a boolean')
        await setPaused(clonePath(args), args.paused, signal)
        return `${resolveApp(scope, args)} is now ${args.paused ? 'paused' : 'running'}; a round already in flight finishes first.`
      },
    },
  ]
}

/** Build the full registry for one scope: tools, resources, and reads. */
export function buildRegistry(scope: McpScope, serverInfo: { name: string; version: string }): McpRegistry {
  const tools = buildTools(scope)
  return {
    serverInfo,
    tools: () => tools,
    resources: signal => listResources(scope, signal),
    readResource: (uri, signal) => readResource(scope, uri, signal),
  }
}
