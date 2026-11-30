/**
 * The mother↔clone dialogue store: two JSONL mailboxes inside the clone's
 * git-excluded mutation home. The mother appends instructions to the inbox and
 * reads the clone's reports from the outbox; the clone's loop drains the inbox
 * at each round boundary and appends its bounded reports to the outbox. Plain
 * file IO on one machine — the channel works even while the clone's web
 * server is down, and survives restarts of both sides.
 * @module @deepseek-ai/dsh-experimental-factory-link/link
 */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MUTATION_HOME_NAME } from '@deepseek-ai/dsh-experimental-factory'

/** Clone-relative link directory, inside the git-excluded mutation home. */
export const LINK_DIR_NAME = join(MUTATION_HOME_NAME, 'link')

/** Mother→clone instructions; the loop drains this box every round. */
export const INBOX_NAME = join(LINK_DIR_NAME, 'inbox.jsonl')

/** Clone→mother reports; the mother's console reads this box. */
export const OUTBOX_NAME = join(LINK_DIR_NAME, 'outbox.jsonl')

/** Who wrote a link message. */
export type LinkAuthor = 'mother' | 'clone'

/** Which mailbox a message lives in. */
export type LinkBox = 'inbox' | 'outbox'

/** One dialogue entry: who said what, and when. */
export interface LinkMessage {
  /** The writer's side of the link. */
  readonly from: LinkAuthor
  /** The message body; trimmed, non-empty. */
  readonly text: string
  /** ISO timestamp of the append. */
  readonly at: string
}

/** The mailbox file for one box name. */
function boxFile(box: LinkBox): string {
  return box === 'inbox' ? INBOX_NAME : OUTBOX_NAME
}

/** Validate and shape one outgoing message before it touches disk. */
function shapeMessage(from: LinkAuthor, text: string): LinkMessage {
  const trimmed = text.trim()
  if (trimmed.length === 0) throw new Error(`a link message must not be empty`)
  return { from, text: trimmed, at: new Date().toISOString() }
}

/**
 * Append one message to a mailbox, creating the link directory on demand.
 * @param clonePath - The clone root holding `.mutation-home`.
 * @param box - Which mailbox receives the message.
 * @param from - The writer's side of the link.
 * @param text - The message body; trimmed on write.
 * @param signal - Cancellation signal forwarded to the filesystem calls.
 * @returns The stored message, with its timestamp assigned.
 */
export async function appendLinkMessage(
  clonePath: string, box: LinkBox, from: LinkAuthor, text: string, signal?: AbortSignal,
): Promise<LinkMessage> {
  const message = shapeMessage(from, text)
  const file = join(clonePath, boxFile(box))
  await mkdir(join(clonePath, LINK_DIR_NAME), { recursive: true })
  await writeFile(file, `${JSON.stringify(message)}\n`, { encoding: 'utf8', flag: 'a', signal })
  return message
}

/**
 * Read every message in a mailbox, in write order.
 * A missing mailbox reads as empty; a malformed line fails loud so a corrupt
 * mailbox is never silently half-read.
 * @param clonePath - The clone root holding `.mutation-home`.
 * @param box - Which mailbox to read.
 * @param signal - Cancellation signal forwarded to the filesystem calls.
 * @returns The mailbox contents, oldest first.
 */
export async function readLinkMessages(clonePath: string, box: LinkBox, signal?: AbortSignal): Promise<readonly LinkMessage[]> {
  let text: string
  try {
    text = await readFile(join(clonePath, boxFile(box)), { encoding: 'utf8', signal })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  return text.split('\n').flatMap(line => {
    if (line.trim().length === 0) return []
    const parsed = JSON.parse(line) as { from?: unknown; text?: unknown; at?: unknown }
    if (parsed.from !== 'mother' && parsed.from !== 'clone') {
      throw new Error(`link mailbox ${box} has a message with an invalid author: ${line}`)
    }
    if (typeof parsed.text !== 'string' || typeof parsed.at !== 'string') {
      throw new Error(`link mailbox ${box} has a malformed message: ${line}`)
    }
    return [{ from: parsed.from, text: parsed.text, at: parsed.at }]
  })
}

/**
 * Drain the inbox: read every pending mother instruction and clear the
 * mailbox, so the next round starts with a clean slate. The consumer is the
 * clone's loop; the returned messages become part of the round's guidance.
 * @param clonePath - The clone root holding `.mutation-home`.
 * @param signal - Cancellation signal forwarded to the filesystem calls.
 * @returns The drained instructions, oldest first.
 */
export async function drainInbox(clonePath: string, signal?: AbortSignal): Promise<readonly LinkMessage[]> {
  const messages = await readLinkMessages(clonePath, 'inbox', signal)
  if (messages.length > 0) await rm(join(clonePath, INBOX_NAME), { force: true })
  return messages
}

/**
 * Clear the outbox after the mother's console has shown the reports.
 * @param clonePath - The clone root holding `.mutation-home`.
 */
export async function clearOutbox(clonePath: string): Promise<void> {
  await rm(join(clonePath, OUTBOX_NAME), { force: true })
}
