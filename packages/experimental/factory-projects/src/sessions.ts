/**
 * Each tool's dedicated mother session. A tool's workshop chat is not the
 * mother's last-used conversation: it is one specific mother session created
 * for that tool, titled after it, and recorded inside the clone's private
 * `.mutation-home` (git-excluded), so the workshop's embedded GUI deep-links
 * there (`/?session=<id>`) and every later open lands on the same session.
 * @module @artifork/experimental-factory-projects/sessions
 */

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MUTATION_HOME_NAME } from '@artifork/experimental-factory'

/** The clone-private file recording the tool's dedicated mother session. */
export const TOOL_SESSION_NAME = 'tool-session.json'

/** The mother session one tool's workshop chat opens. */
export interface ToolSessionRecord {
  /** The dedicated mother session's identity. */
  readonly sessionId: string
  /** ISO timestamp of the creation. */
  readonly createdAt: string
}

/** The host session-controller surface this package consumes. */
export interface SessionsController {
  /** Create one mother session in the named directory. */
  create(request: { cwd?: string }): Promise<{ sessionId: string }>
  /** Title one session after its tool. */
  rename(request: { sessionId: string; title: string }): Promise<unknown>
}

/** Read the tool's recorded session, or null when none exists yet. */
export async function readToolSession(clonePath: string, signal?: AbortSignal): Promise<ToolSessionRecord | null> {
  const raw = await readFile(join(clonePath, MUTATION_HOME_NAME, TOOL_SESSION_NAME), { encoding: 'utf8', signal }).catch(
    (error: unknown): string | null => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    },
  )
  return raw === null ? null : (JSON.parse(raw) as ToolSessionRecord)
}

/**
 * Return the tool's dedicated mother session, creating and titling it once.
 * The mapping lives inside the clone's git-excluded home, so the clone's git
 * status stays clean. A composition without a session controller (no web
 * session capability) yields undefined and the workshop falls back to the
 * plain GUI.
 */
export async function ensureToolSession(options: {
  readonly clonePath: string
  readonly name: string
  readonly cwd: string
  readonly sessions?: SessionsController
  readonly signal?: AbortSignal
}): Promise<ToolSessionRecord | undefined> {
  const { clonePath, name, cwd, signal } = options
  const existing = await readToolSession(clonePath, signal)
  if (existing !== null) return existing
  const sessions = options.sessions
  if (sessions === undefined) return undefined
  const { sessionId } = await sessions.create({ cwd })
  try {
    await sessions.rename({ sessionId, title: `Tool: ${name}` })
  } catch {
    // The session exists and is usable even when titling fails.
  }
  const record: ToolSessionRecord = { sessionId, createdAt: new Date().toISOString() }
  await writeFile(join(clonePath, MUTATION_HOME_NAME, TOOL_SESSION_NAME), `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', signal })
  return record
}
