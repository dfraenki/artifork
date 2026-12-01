import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  INBOX_NAME,
  LINK_DIR_NAME,
  OUTBOX_NAME,
  appendLinkMessage,
  clearOutbox,
  drainInbox,
  readLinkMessages,
} from '../src/link.ts'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-link-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('link constants', () => {
  it('places both mailboxes inside the git-excluded mutation home', () => {
    expect(LINK_DIR_NAME).toBe(join('.mutation-home', 'link'))
    expect(INBOX_NAME).toBe(join('.mutation-home', 'link', 'inbox.jsonl'))
    expect(OUTBOX_NAME).toBe(join('.mutation-home', 'link', 'outbox.jsonl'))
  })
})

describe('appendLinkMessage', () => {
  it('trims the text, timestamps the message, and creates the link directory on demand', async () => {
    const clone = join(workspace, 'append')
    const stored = await appendLinkMessage(clone, 'inbox', 'mother', '  focus M2 first  ')
    expect(stored).toMatchObject({ from: 'mother', text: 'focus M2 first' })
    expect(stored.at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    const second = await appendLinkMessage(clone, 'outbox', 'clone', 'M2 green, report follows')
    expect(second.from).toBe('clone')
    const raw = await readFile(join(clone, INBOX_NAME), 'utf8')
    expect(JSON.parse(raw)).toEqual(stored)
    expect((await readFile(join(clone, OUTBOX_NAME), 'utf8')).trim().length).toBeGreaterThan(0)
  })

  it('refuses an empty or blank message', async () => {
    const clone = join(workspace, 'append-empty')
    await expect(appendLinkMessage(clone, 'inbox', 'mother', '   ')).rejects.toThrow('must not be empty')
    await expect(readLinkMessages(clone, 'inbox')).resolves.toEqual([])
  })
})

describe('readLinkMessages', () => {
  it('reads both boxes oldest first and skips blank lines', async () => {
    const clone = join(workspace, 'read')
    await appendLinkMessage(clone, 'inbox', 'mother', 'first')
    await appendLinkMessage(clone, 'inbox', 'mother', 'second')
    await mkdir(join(clone, LINK_DIR_NAME), { recursive: true })
    await writeFile(join(clone, INBOX_NAME), '\n' + `${JSON.stringify({ from: 'mother', text: 'third', at: '2026-01-01T00:00:00.000Z' })}\n\n`, { encoding: 'utf8', flag: 'a' })
    const messages = await readLinkMessages(clone, 'inbox')
    expect(messages.map(message => message.text)).toEqual(['first', 'second', 'third'])
    expect(await readLinkMessages(clone, 'outbox')).toEqual([])
  })

  it('reads an empty box as empty and fails loud on malformed lines', async () => {
    const clone = join(workspace, 'read-malformed')
    await mkdir(join(clone, LINK_DIR_NAME), { recursive: true })
    await expect(readLinkMessages(clone, 'outbox')).resolves.toEqual([])
    await writeFile(join(clone, OUTBOX_NAME), 'not json\n', 'utf8')
    await expect(readLinkMessages(clone, 'outbox')).rejects.toThrow()
    await writeFile(join(clone, OUTBOX_NAME), `${JSON.stringify({ from: 'ghost', text: 'x', at: 't' })}\n`, 'utf8')
    await expect(readLinkMessages(clone, 'outbox')).rejects.toThrow('invalid author')
    await writeFile(join(clone, OUTBOX_NAME), `${JSON.stringify({ from: 'clone', at: 't' })}\n`, 'utf8')
    await expect(readLinkMessages(clone, 'outbox')).rejects.toThrow('malformed message')
    await writeFile(join(clone, OUTBOX_NAME), `${JSON.stringify({ from: 'clone', text: 'x' })}\n`, 'utf8')
    await expect(readLinkMessages(clone, 'outbox')).rejects.toThrow('malformed message')
  })

  it('rethrows read errors that are not a missing mailbox', async () => {
    const clone = join(workspace, 'read-eisdir')
    await mkdir(join(clone, INBOX_NAME), { recursive: true })
    await expect(readLinkMessages(clone, 'inbox')).rejects.toThrow()
  })
})

describe('drainInbox', () => {
  it('returns the instructions and clears the mailbox only when it held messages', async () => {
    const clone = join(workspace, 'drain')
    await appendLinkMessage(clone, 'inbox', 'mother', 'redirect to M3')
    await expect(drainInbox(clone)).resolves.toHaveLength(1)
    await expect(drainInbox(clone)).resolves.toEqual([])
    await expect(readLinkMessages(clone, 'inbox')).resolves.toEqual([])
  })
})

describe('clearOutbox', () => {
  it('removes the outbox without failing when it is absent', async () => {
    const clone = join(workspace, 'clear')
    await expect(clearOutbox(clone)).resolves.toBeUndefined()
    await appendLinkMessage(clone, 'outbox', 'clone', 'done')
    await clearOutbox(clone)
    await expect(readLinkMessages(clone, 'outbox')).resolves.toEqual([])
  })
})
