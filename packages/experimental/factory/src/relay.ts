/**
 * The marked mother-to-clone message relay plus read-only sibling analysis.
 * Every message is a JSON file under the clone's git-excluded mutation home:
 * `inbox/` carries mother-to-clone messages, `outbox/` carries clone-to-mother
 * replies; reading a side consumes it, so delivery doubles as acknowledgment.
 * Sibling inspection only ever reads: changing a sibling tool is the mother's
 * job, done through that tool's own workshop chat. Pure mechanics — no model
 * judgment here.
 * @module @artifork/experimental-factory/relay
 */

import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseGoal } from './goal.ts'
import { GOAL_FILE_NAME, MUTATION_HOME_NAME, SPAWN_RECORD_NAME } from './spawn.ts'

/** Clone-relative root of the relay channel. */
export const RELAY_DIR_NAME = join(MUTATION_HOME_NAME, 'relay')

/** Clone-relative directory of mother-to-clone messages. */
export const INBOX_DIR_NAME = join(RELAY_DIR_NAME, 'inbox')

/** Clone-relative directory of clone-to-mother replies. */
export const OUTBOX_DIR_NAME = join(RELAY_DIR_NAME, 'outbox')

/** Hard character cap for one relay message body. */
export const MAX_MESSAGE_CHARS = 8000

/** Hard byte cap for one sibling file the inspector returns. */
export const FILE_MAX_BYTES = 512 * 1024

/** Who sent a relay message; the marker the receiving side sees. */
export type RelaySender = 'mother' | 'clone'

/** One persisted relay message. */
export interface RelayMessage {
  /** Monotonic per-direction sequence assigned on save. */
  readonly seq: number
  /** Who sent it. */
  readonly from: RelaySender
  /** ISO timestamp of the write. */
  readonly createdAt: string
  /** The message body. */
  readonly text: string
}

/** The marked text form the receiving agent sees. */
export function markMessage(message: RelayMessage): string {
  const marker = message.from === 'mother' ? '[MOTHER \u2192 CLONE]' : '[CLONE \u2192 MOTHER]'
  return `${marker} (seq ${String(message.seq)}, ${message.createdAt})\n${message.text}`
}

/** Validate a message body; throws with the specific rule violated. */
export function validateMessageText(text: string): string {
  if (text.trim().length === 0) throw new Error('relay message text must not be empty')
  if (text.length > MAX_MESSAGE_CHARS) throw new Error(`relay message text exceeds ${String(MAX_MESSAGE_CHARS)} characters`)
  return text
}

/** Zero-padded six-digit sequence file stem. */
function stem(seq: number): string {
  return `${String(seq).padStart(6, '0')}.json`
}

/** Next sequence for a direction: one past the highest existing file, or 1. The caller creates the directory first. */
async function nextSeq(dir: string): Promise<number> {
  const names = await readdir(dir)
  return names.reduce((acc, name) => Math.max(acc, Number.parseInt(name, 10) || 0), 0) + 1
}

/** Persist one marked message in the given direction; returns the stored record. */
async function send(clonePath: string, dir: string, from: RelaySender, text: string, signal?: AbortSignal): Promise<RelayMessage> {
  const body = validateMessageText(text)
  const full = join(clonePath, dir)
  await mkdir(full, { recursive: true })
  const seq = await nextSeq(full)
  const message: RelayMessage = { seq, from, createdAt: new Date().toISOString(), text: body }
  await writeFile(join(full, stem(seq)), `${JSON.stringify(message, undefined, 2)}\n`, { encoding: 'utf8', signal })
  return message
}

/** Parse one relay message file's text; undefined when it is malformed. */
function parseMessageFile(raw: string): RelayMessage | undefined {
  try {
    const parsed = JSON.parse(raw) as RelayMessage
    if (typeof parsed.seq !== 'number' || (parsed.from !== 'mother' && parsed.from !== 'clone') || typeof parsed.text !== 'string') {
      return undefined
    }
    return { seq: parsed.seq, from: parsed.from, createdAt: parsed.createdAt, text: parsed.text }
  } catch {
    return undefined
  }
}

/** One listed message plus the file name it came from, so consumers delete what they read. */
interface ListedMessage {
  readonly name: string
  readonly message: RelayMessage
}

/** List one direction's messages oldest first without consuming; malformed files are named for the caller to clean. */
async function listMessages(dir: string, signal?: AbortSignal): Promise<{ found: readonly ListedMessage[]; malformed: string[] }> {
  const names = (await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as string[]
    throw error
  })).sort()
  const found: ListedMessage[] = []
  const malformed: string[] = []
  for (const name of names) {
    const raw = await readFile(join(dir, name), { encoding: 'utf8', ...(signal === undefined ? {} : { signal }) })
    const parsed = parseMessageFile(raw)
    if (parsed === undefined) {
      malformed.push(name)
      continue
    }
    found.push({ name, message: parsed })
  }
  return { found, malformed }
}

/** Read and consume every message in the given direction, oldest first. */
async function drain(clonePath: string, dir: string, signal?: AbortSignal): Promise<RelayMessage[]> {
  const full = join(clonePath, dir)
  const { found, malformed } = await listMessages(full, signal)
  for (const name of [...found.map(entry => entry.name), ...malformed]) {
    await rm(join(full, name), { force: true })
  }
  return found.map(entry => entry.message)
}

/** The mother sends one marked message into a tool's inbox. */
export function sendMotherMessage(clonePath: string, text: string, signal?: AbortSignal): Promise<RelayMessage> {
  return send(clonePath, INBOX_DIR_NAME, 'mother', text, signal)
}

/** The mother reads and consumes every reply the clone left in its outbox. */
export function drainCloneReplies(clonePath: string, signal?: AbortSignal): Promise<RelayMessage[]> {
  return drain(clonePath, OUTBOX_DIR_NAME, signal)
}

/** The clone reads and consumes every message the mother left in its inbox. */
export function drainMotherMessages(clonePath: string, signal?: AbortSignal): Promise<RelayMessage[]> {
  return drain(clonePath, INBOX_DIR_NAME, signal)
}

/** The clone leaves one marked reply in its outbox for the mother. */
export function sendCloneReply(clonePath: string, text: string, signal?: AbortSignal): Promise<RelayMessage> {
  return send(clonePath, OUTBOX_DIR_NAME, 'clone', text, signal)
}

/** What a non-consuming relay look reports: both directions' pending messages. */
export interface RelayPeek {
  /** Pending mother-to-clone messages, oldest first; still waiting for the clone. */
  readonly inbox: readonly RelayMessage[]
  /** Pending clone-to-mother replies, oldest first; still waiting for the mother. */
  readonly outbox: readonly RelayMessage[]
}

/**
 * Look at both relay mailboxes without consuming anything — the read-only view
 * behind the workshop's relay panel. Drain (not peek) is the acknowledgment.
 */
export async function peekRelay(clonePath: string, signal?: AbortSignal): Promise<RelayPeek> {
  const inbox = await listMessages(join(clonePath, INBOX_DIR_NAME), signal)
  const outbox = await listMessages(join(clonePath, OUTBOX_DIR_NAME), signal)
  return { inbox: inbox.found.map(entry => entry.message), outbox: outbox.found.map(entry => entry.message) }
}

/** The read-only facts the sibling inspector reports about one spawned tool. */
export interface SiblingReport {
  /** The sibling's spawned-application name. */
  readonly tool: string
  /** Whether the sibling carries a spawn record (false means not a tool). */
  readonly spawned: boolean
  /** Project the sibling belongs to, when its spawn record declares one. */
  readonly project?: string
  /** Reserved preview port from the spawn record, when present. */
  readonly port?: number
  /** Milestones and acceptance criteria parsed from the sibling's goal. */
  readonly goal?: {
    readonly milestones: readonly { readonly id: number; readonly title: string }[]
    readonly criteria: readonly { readonly milestone: number; readonly command: string; readonly description: string }[]
  }
  /** Current loop state snapshot, when the sibling has started its loop. */
  readonly loop?: {
    readonly currentMilestone: number
    readonly attempts: number
    readonly lastGreenCommit: string
  }
  /** One file's content when a path was requested. */
  readonly file?: {
    readonly path: string
    readonly content: string
  }
}

/** Reject every unsafe sibling file path: absolute, `..` escapes, null bytes. */
export function safeSiblingFilePath(path: string): string | undefined {
  if (path.length === 0 || path.length > 512) return undefined
  if (path.includes('\0')) return undefined
  if (path.startsWith('/') || path.startsWith('\\')) return undefined
  if (/^[A-Za-z]:/.test(path)) return undefined
  const parts = path.split(/[\\/]/)
  if (parts.some(part => part === '..')) return undefined
  return join(...parts)
}

/** Read one sibling file as text; undefined when it does not exist, throws on binaries and oversized files. */
async function readSiblingFile(siblingPath: string, relative: string): Promise<string> {
  const safe = safeSiblingFilePath(relative)
  if (safe === undefined) throw new Error('sibling file path must be clone-relative and may not escape the sibling root')
  const full = join(siblingPath, safe)
  const info = await stat(full).then(
    found => found,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    },
  )
  if (info === undefined) throw new Error(`the sibling has no file at ${safe}`)
  if (info.size > FILE_MAX_BYTES) throw new Error(`sibling file exceeds ${String(FILE_MAX_BYTES)} bytes; read it in slices through a smaller path`)
  const buffer = await readFile(full)
  if (buffer.includes(0)) throw new Error('sibling file looks binary; the inspector returns text only')
  return buffer.toString('utf8')
}

/**
 * Build the read-only report about one sibling tool: spawn facts, parsed goal,
 * loop snapshot, and optionally one file's text. Never writes to the sibling;
 * modification requests travel back through the relay to the mother.
 */
export async function inspectSibling(toolsDir: string, tool: string, options?: {
  readonly path?: string
  readonly signal?: AbortSignal
}): Promise<SiblingReport> {
  if (!/^[A-Za-z0-9._-]+$/.test(tool) || tool === '.' || tool === '..') {
    throw new Error('sibling tool name must be a safe spawned-application name ([A-Za-z0-9._-], not "." or "..")')
  }
  const siblingPath = join(toolsDir, tool)
  const signal = options?.signal
  const report: { tool: string; spawned: boolean; project?: string; port?: number; goal?: SiblingReport['goal']; loop?: SiblingReport['loop']; file?: SiblingReport['file'] } = {
    tool,
    spawned: true,
  }
  let rawRecord: string
  try {
    rawRecord = await readFile(join(siblingPath, SPAWN_RECORD_NAME), { encoding: 'utf8', signal })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { tool, spawned: false }
    }
    throw error
  }
  const record = JSON.parse(rawRecord) as { project?: string; port?: number }
  if (typeof record.project === 'string') report.project = record.project
  if (typeof record.port === 'number') report.port = record.port
  try {
    const goalMarkdown = await readFile(join(siblingPath, GOAL_FILE_NAME), { encoding: 'utf8', signal })
    const goal = parseGoal(goalMarkdown)
    report.goal = {
      milestones: goal.milestones.map(milestone => ({ id: milestone.id, title: milestone.title })),
      criteria: goal.criteria.map(criterion => ({ milestone: criterion.milestone, command: criterion.command, description: criterion.description })),
    }
  } catch {
    // A sibling without a parsable goal still reports its spawn facts.
  }
  try {
    const raw = await readFile(join(siblingPath, MUTATION_HOME_NAME, 'loop-state.json'), { encoding: 'utf8', signal })
    const state = JSON.parse(raw) as { currentMilestone?: number; attempts?: number; lastGreenCommit?: string }
    if (typeof state.currentMilestone === 'number' && typeof state.lastGreenCommit === 'string') {
      report.loop = {
        currentMilestone: state.currentMilestone,
        attempts: typeof state.attempts === 'number' ? state.attempts : 0,
        lastGreenCommit: state.lastGreenCommit,
      }
    }
  } catch {
    // A sibling whose loop never started simply reports no loop snapshot.
  }
  if (options?.path !== undefined) {
    const content = await readSiblingFile(siblingPath, options.path)
    report.file = { path: options.path, content }
  }
  return report as SiblingReport
}
