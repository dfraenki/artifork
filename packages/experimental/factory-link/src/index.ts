/**
 * Model-facing mother↔clone link tools: `factory_message_clone` sends the
 * clone a direct instruction through its inbox, `factory_clone_messages`
 * reads the clone's reports back, and `factory_edit_clone_file` writes one
 * file inside the clone's checkout (uncommitted; the clone's next green
 * checkpoint commits it as its own work). Factory-side only: a clone never
 * drives the link with tools — its loop drains the inbox every round.
 * @module @deepseek-ai/dsh-experimental-factory-link
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import { appendLinkMessage, clearOutbox, readLinkMessages, type LinkMessage } from './link.ts'
import { assertSafeAppName, registerConsoleWeb, writeCloneFile } from './web.ts'

export {
  INBOX_NAME,
  LINK_DIR_NAME,
  OUTBOX_NAME,
  appendLinkMessage,
  clearOutbox,
  drainInbox,
  readLinkMessages,
} from './link.ts'
export { assertSafeAppName, consoleView, registerConsoleWeb, resolveCloneFile, setPaused, writeCloneFile } from './web.ts'
export type { ConsoleAppView, ConsoleViewModel } from './web.ts'
export type { LinkAuthor, LinkBox, LinkMessage } from './link.ts'

export const name = 'factory-link'
export const inject = ['tools', 'systemPrompt']

/** Dialogue policy for the mother↔clone link. */
export interface Config {
  /** The factory checkout the link serves; defaults to the process working directory. */
  repositoryPath?: string
  /** Directory whose subdirectories are spawned applications; relative to repositoryPath. */
  appsDir?: string
}

/** Schemastery configuration for the link tools. */
export const Config: z<Config> = z.object({
  repositoryPath: z.string(),
  appsDir: z.string(),
})

interface ResolvedConfig {
  readonly repositoryPath: string
  readonly appsDir: string
}

/** Validate defaults even when a caller invokes apply() without Loader normalization. */
export function resolveConfig(config: Config): ResolvedConfig {
  const repositoryPath = config.repositoryPath?.trim() ?? process.cwd()
  if (repositoryPath.length === 0) throw new Error('factory-link repositoryPath must not be empty')
  const appsDir = (config.appsDir?.trim() ?? 'apps')
  if (appsDir.length === 0) throw new Error('factory-link appsDir must not be empty')
  return { repositoryPath, appsDir: join(repositoryPath, appsDir) }
}

/** Validate factory_message_clone arguments: a safe app name and non-empty text. */
export function parseMessageArgs(args: unknown): { app: string; text: string } {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('factory_message_clone arguments must be an object')
  }
  const record = args as Record<string, unknown>
  const app = assertSafeAppName(record.app)
  const text = record.text
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new Error('factory_message_clone requires a non-empty text string')
  }
  return { app, text }
}

/** Validate factory_clone_messages arguments: a safe app name and an optional clear flag. */
export function parseReadArgs(args: unknown): { app: string; clear: boolean } {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('factory_clone_messages arguments must be an object')
  }
  const record = args as Record<string, unknown>
  const app = assertSafeAppName(record.app)
  const clear = record.clear
  if (clear !== undefined && typeof clear !== 'boolean') {
    throw new Error('factory_clone_messages clear must be a boolean')
  }
  return { app, clear: clear ?? false }
}

/** Validate factory_edit_clone_file arguments: a safe app, clone-relative path, string content. */
export function parseEditArgs(args: unknown): { app: string; path: string; content: string } {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('factory_edit_clone_file arguments must be an object')
  }
  const record = args as Record<string, unknown>
  const app = assertSafeAppName(record.app)
  const path = record.path
  if (typeof path !== 'string' || path.trim().length === 0) {
    throw new Error('factory_edit_clone_file requires a non-empty clone-relative path string')
  }
  const content = record.content
  if (typeof content !== 'string') throw new Error('factory_edit_clone_file requires a content string')
  return { app, path, content }
}

const MESSAGE_OUTPUT_PROPERTIES = {
  app: { type: 'string', description: 'The clone that received the message.' },
  at: { type: 'string', description: 'ISO timestamp the message was appended with.' },
} as const

const READ_OUTPUT_PROPERTIES = {
  app: { type: 'string', description: 'The clone the reports came from.' },
  messages: { type: 'array', description: 'The clone\'s outbox reports, oldest first.' },
  cleared: { type: 'string', description: 'Whether the outbox was cleared after reading.' },
} as const

const EDIT_OUTPUT_PROPERTIES = {
  app: { type: 'string', description: 'The clone whose checkout received the write.' },
  path: { type: 'string', description: 'The clone-relative path that was written.' },
  commitNote: { type: 'string', description: 'What happens to the write next.' },
} as const

function renderThread(app: string, messages: readonly LinkMessage[]): ContentBlock[] {
  if (messages.length === 0) return [{ type: 'text', text: `${app} has no outbox reports yet.` }]
  const lines = messages.map(message => `- [${message.at}] ${message.from}: ${message.text}`)
  return [{ type: 'text', text: `Reports from ${app}:\n${lines.join('\n')}` }]
}

/** Register the factory-side link tools and console; inert inside a clone. */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  if (existsSync(join(resolved.repositoryPath, SPAWN_RECORD_NAME))) return
  ctx.systemPrompt.section({
    name: 'link:policy',
    order: ctx.systemPrompt.getSectionOrder('TOOL_FACTORY_LINK'),
    text: 'The factory_message_clone tool sends a clone a direct instruction through its inbox: its loop reads the inbox at the start of every round and treats each message as your guidance — use it to redirect a running clone, never to change its frozen goal. The factory_clone_messages tool reads the clone\'s outbox reports (clear it once you have absorbed them), and factory_edit_clone_file writes one file into the clone\'s checkout; the write stays uncommitted and the clone\'s next green checkpoint commits it as its own work, so prefer telling the clone what to change and only edit directly for surgical fixes.',
  })
  ctx.tools.register(defineTool({
    name: 'factory_message_clone',
    description: 'Send a spawned clone a direct instruction through its link inbox; its loop reads it at the next round start.',
    parameters: {
      app: { type: 'string', required: true, description: 'The spawned application directory name.' },
      text: { type: 'string', required: true, description: 'The instruction for the clone; never a goal change.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: MESSAGE_OUTPUT_PROPERTIES },
      render: (_args, value) => {
        const typed = value as unknown as { app: string; at: string }
        return [{ type: 'text', text: `Queued for ${typed.app} at ${typed.at}; the clone reads its inbox at the next round start.` }]
      },
    },
    async execute(args, exec) {
      const parsed = parseMessageArgs(args)
      const stored = await appendLinkMessage(join(resolved.appsDir, parsed.app), 'inbox', 'mother', parsed.text, exec.signal)
      return { app: parsed.app, at: stored.at }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'factory_clone_messages',
    description: 'Read a spawned clone\'s outbox reports (its round-by-round account back to you), optionally clearing the box.',
    parameters: {
      app: { type: 'string', required: true, description: 'The spawned application directory name.' },
      clear: { type: 'boolean', description: 'Set to true to clear the outbox after reading.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: READ_OUTPUT_PROPERTIES },
      render: (_args, value) => {
        const typed = value as unknown as { app: string; messages: LinkMessage[] }
        return renderThread(typed.app, typed.messages)
      },
    },
    async execute(args, exec) {
      const parsed = parseReadArgs(args)
      const clonePath = join(resolved.appsDir, parsed.app)
      const messages = await readLinkMessages(clonePath, 'outbox', exec.signal)
      if (parsed.clear && messages.length > 0) await clearOutbox(clonePath)
      return {
        app: parsed.app,
        messages: messages.map(message => ({ ...message })),
        cleared: parsed.clear && messages.length > 0 ? 'cleared' : 'kept',
      }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'factory_edit_clone_file',
    description: 'Write one file inside a spawned clone\'s checkout on the mother\'s behalf; the write stays uncommitted until the clone\'s next green checkpoint.',
    parameters: {
      app: { type: 'string', required: true, description: 'The spawned application directory name.' },
      path: { type: 'string', required: true, description: 'Clone-relative file path; .git and .mutation-home are refused.' },
      content: { type: 'string', required: true, description: 'Full file content to write.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: EDIT_OUTPUT_PROPERTIES },
      render: (_args, value) => {
        const typed = value as unknown as { app: string; path: string }
        return [{ type: 'text', text: `Wrote ${typed.path} inside ${typed.app}; the write stays uncommitted until the clone's next green checkpoint.` }]
      },
    },
    async execute(args, exec) {
      const parsed = parseEditArgs(args)
      const written = await writeCloneFile(join(resolved.appsDir, parsed.app), parsed.path, parsed.content, exec.signal)
      return { app: parsed.app, path: written, commitNote: 'uncommitted until the clone\'s next green checkpoint' }
    },
  }))
  ctx.inject(['webServer', 'connection'], (webCtx) => {
    registerConsoleWeb(webCtx, resolved.appsDir)
  })
}
