import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  FILE_MAX_BYTES,
  INBOX_DIR_NAME,
  MAX_MESSAGE_CHARS,
  OUTBOX_DIR_NAME,
  RELAY_DIR_NAME,
  drainCloneReplies,
  drainMotherMessages,
  inspectSibling,
  markMessage,
  peekRelay,
  safeSiblingFilePath,
  sendCloneReply,
  sendMotherMessage,
  validateMessageText,
  type RelayMessage,
} from '../src/relay.ts'
import { GOAL_FILE_NAME, MUTATION_HOME_NAME, SPAWN_RECORD_NAME } from '../src/spawn.ts'

const GOAL = '## Milestones\n\n- M1: Engine\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-relay-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function toolFixture(name: string): Promise<string> {
  const tool = join(workspace, name)
  await mkdir(tool, { recursive: true })
  return tool
}

async function spawnedFixture(name: string): Promise<string> {
  const tool = await toolFixture(name)
  await mkdir(join(tool, MUTATION_HOME_NAME), { recursive: true })
  await writeFile(join(tool, SPAWN_RECORD_NAME), `${JSON.stringify({ version: 1, project: 'suite', port: 34567 }, null, 2)}\n`)
  await writeFile(join(tool, GOAL_FILE_NAME), GOAL)
  await writeFile(join(tool, MUTATION_HOME_NAME, 'loop-state.json'), `${JSON.stringify({ version: 1, currentMilestone: 2, attempts: 1, lastGreenCommit: 'c'.repeat(40) }, null, 2)}\n`)
  return tool
}

describe('validateMessageText', () => {
  it('accepts a non-empty body and rejects empties and oversized bodies', () => {
    expect(validateMessageText(' steer toward M2 ')).toBe(' steer toward M2 ')
    expect(() => validateMessageText('   ')).toThrow('must not be empty')
    expect(() => validateMessageText('x'.repeat(MAX_MESSAGE_CHARS + 1))).toThrow('exceeds 8000 characters')
  })
})

describe('peekRelay', () => {
  it('sees an untouched tool as two empty mailboxes', async () => {
    const tool = await toolFixture('peek-empty')
    await expect(peekRelay(tool, undefined)).resolves.toEqual({ inbox: [], outbox: [] })
  })

  it('sees pending traffic in both directions without consuming it', async () => {
    const tool = await toolFixture('peek-both')
    await sendMotherMessage(tool, 'hello clone', undefined)
    await sendCloneReply(tool, 'hello mother', undefined)
    const peek = await peekRelay(tool, undefined)
    expect(peek.inbox.map(message => message.text)).toEqual(['hello clone'])
    expect(peek.outbox.map(message => message.text)).toEqual(['hello mother'])
    // a second look is identical: peeking is not the acknowledgment
    await expect(peekRelay(tool, undefined)).resolves.toEqual(peek)
    // and the drain still gets everything afterwards
    await expect(drainMotherMessages(tool, undefined)).resolves.toEqual(peek.inbox)
    const after = await peekRelay(tool, undefined)
    expect(after.inbox).toEqual([])
    expect(after.outbox.map(message => message.text)).toEqual(['hello mother'])
  })

  it('lists valid messages around malformed debris without deleting anything', async () => {
    const tool = await toolFixture('peek-malformed')
    await mkdir(join(tool, INBOX_DIR_NAME), { recursive: true })
    await writeFile(join(tool, INBOX_DIR_NAME, '000001.json'), '{not json')
    await sendMotherMessage(tool, 'valid after the debris', undefined)
    const peek = await peekRelay(tool, undefined)
    expect(peek.inbox.map(message => message.text)).toEqual(['valid after the debris'])
    // peek never cleans: the malformed file stays on disk for the drain to bury
    await expect(readFile(join(tool, INBOX_DIR_NAME, '000001.json'), { encoding: 'utf8' })).resolves.toBe('{not json')
    await drainMotherMessages(tool, undefined)
    await expect(readdir(join(tool, INBOX_DIR_NAME))).resolves.toEqual([])
  })
})

describe('markMessage', () => {
  it('marks each direction distinctly', () => {
    const base = { seq: 3, createdAt: '2026-01-01T00:00:00.000Z', text: 'hello' }
    expect(markMessage({ ...base, from: 'mother' })).toContain('[MOTHER \u2192 CLONE]')
    expect(markMessage({ ...base, from: 'clone' })).toContain('[CLONE \u2192 MOTHER]')
    expect(markMessage({ ...base, from: 'mother' })).toContain('seq 3')
    expect(markMessage({ ...base, from: 'mother' })).toContain('hello')
  })
})

describe('the relay channel', () => {
  it('delivers mother messages into the inbox with increasing sequences and drains them oldest first', async () => {
    const tool = await toolFixture('relayed')
    const signal = new AbortController().signal
    const first = await sendMotherMessage(tool, 'first message', signal)
    const second = await sendMotherMessage(tool, 'second message', signal)
    expect(first.seq).toBe(1)
    expect(first.from).toBe('mother')
    expect(second.seq).toBe(2)
    expect(second.from).toBe('mother')
    expect(first.createdAt.length).toBeGreaterThan(0)
    const drained = await drainMotherMessages(tool, signal)
    expect(drained.map(message => message.text)).toEqual(['first message', 'second message'])
    expect(drained[0]?.from).toBe('mother')
    // draining consumes: a second read is empty
    await expect(drainMotherMessages(tool, undefined)).resolves.toEqual([])
  })

  it('delivers clone replies into the outbox and drains them independently', async () => {
    const tool = await toolFixture('replying')
    await sendCloneReply(tool, 'M1 is green', undefined)
    await sendCloneReply(tool, 'starting M2', undefined)
    const replies = await drainCloneReplies(tool, undefined)
    expect(replies.map(message => message.text)).toEqual(['M1 is green', 'starting M2'])
    expect(replies[0]?.from).toBe('clone')
    await expect(drainCloneReplies(tool, undefined)).resolves.toEqual([])
  })

  it('never lets stray non-numeric entries break the sequence', async () => {
    const tool = await toolFixture('sequenced')
    await mkdir(join(tool, INBOX_DIR_NAME), { recursive: true })
    await writeFile(join(tool, INBOX_DIR_NAME, 'notes.txt'), 'not a message')
    const sent = await sendMotherMessage(tool, 'one', undefined)
    expect(sent.seq).toBe(1)
    await drainMotherMessages(tool, undefined)
    // draining consumes everything, so a fresh wave starts at seq 1 again
    const next = await sendMotherMessage(tool, 'two', undefined)
    expect(next.seq).toBe(1)
  })

  it('treats an absent relay directory as an empty drain', async () => {
    const tool = await toolFixture('untouched')
    await expect(drainMotherMessages(tool, undefined)).resolves.toEqual([])
    await expect(drainCloneReplies(tool, undefined)).resolves.toEqual([])
  })

  it('removes malformed message files instead of failing the drain', async () => {
    const tool = await toolFixture('malformed')
    await mkdir(join(tool, INBOX_DIR_NAME), { recursive: true })
    await writeFile(join(tool, INBOX_DIR_NAME, '000001.json'), '{not json')
    await writeFile(join(tool, INBOX_DIR_NAME, '000002.json'), `${JSON.stringify({ seq: 2, from: 'ghost', createdAt: 'x', text: 'bad sender' })}\n`)
    await sendMotherMessage(tool, 'valid after the debris', undefined)
    const drained = await drainMotherMessages(tool, undefined)
    expect(drained.map(message => message.seq)).toEqual([3])
    await expect(drainMotherMessages(tool, undefined)).resolves.toEqual([])
  })

  it('propagates read errors that are not absent directories', async () => {
    const tool = await toolFixture('sealed')
    await mkdir(join(tool, INBOX_DIR_NAME), { recursive: true })
    await writeFile(join(tool, INBOX_DIR_NAME, '000001.json'), `${JSON.stringify({ seq: 1, from: 'mother', createdAt: 'x', text: 'sealed' })}\n`)
    await chmod(join(tool, INBOX_DIR_NAME, '000001.json'), 0o000)
    try {
      await expect(drainMotherMessages(tool, undefined)).rejects.toThrow()
    } finally {
      await chmod(join(tool, INBOX_DIR_NAME, '000001.json'), 0o644)
    }
  })
})

describe('safeSiblingFilePath', () => {
  it('accepts clone-relative paths and refuses every escape', () => {
    expect(safeSiblingFilePath('src/index.ts')).toBe(join('src', 'index.ts'))
    expect(safeSiblingFilePath('README.md')).toBe('README.md')
    expect(safeSiblingFilePath('')).toBeUndefined()
    expect(safeSiblingFilePath('/etc/passwd')).toBeUndefined()
    expect(safeSiblingFilePath('\\windows')).toBeUndefined()
    expect(safeSiblingFilePath('C:/windows')).toBeUndefined()
    expect(safeSiblingFilePath('a/../b')).toBeUndefined()
    expect(safeSiblingFilePath('a\\..\\b')).toBeUndefined()
    expect(safeSiblingFilePath('null\0byte')).toBeUndefined()
    expect(safeSiblingFilePath('x'.repeat(513))).toBeUndefined()
  })
})

describe('inspectSibling', () => {
  it('refuses unsafe tool names', async () => {
    await expect(inspectSibling(workspace, '../escape')).rejects.toThrow('safe spawned-application name')
    await expect(inspectSibling(workspace, '.')).rejects.toThrow('safe spawned-application name')
    await expect(inspectSibling(workspace, '..')).rejects.toThrow('safe spawned-application name')
    await expect(inspectSibling(workspace, 'bad/name')).rejects.toThrow('safe spawned-application name')
  })

  it('reports a directory without a spawn record as not spawned', async () => {
    await toolFixture('plain-dir')
    const report = await inspectSibling(workspace, 'plain-dir')
    expect(report).toEqual({ tool: 'plain-dir', spawned: false })
  })

  it('propagates unreadable outbox directories', async () => {
    const tool = await toolFixture('sealed-outbox')
    await mkdir(join(tool, OUTBOX_DIR_NAME), { recursive: true })
    await chmod(join(tool, OUTBOX_DIR_NAME), 0o000)
    try {
      await expect(drainCloneReplies(tool, undefined)).rejects.toThrow()
    } finally {
      await chmod(join(tool, OUTBOX_DIR_NAME), 0o755)
    }
  })

  it('propagates read errors that are not absent records', async () => {
    const tool = await toolFixture('sealed-record')
    await writeFile(join(tool, SPAWN_RECORD_NAME), '{}\n')
    await chmod(join(tool, SPAWN_RECORD_NAME), 0o000)
    try {
      await expect(inspectSibling(workspace, 'sealed-record')).rejects.toThrow()
    } finally {
      await chmod(join(tool, SPAWN_RECORD_NAME), 0o644)
    }
  })

  it('reports spawn facts, parsed goal, and loop snapshot for a spawned sibling', async () => {
    await spawnedFixture('sibling-a')
    const report = await inspectSibling(workspace, 'sibling-a')
    expect(report.spawned).toBe(true)
    expect(report.project).toBe('suite')
    expect(report.port).toBe(34567)
    expect(report.goal?.milestones).toEqual([{ id: 1, title: 'Engine' }])
    expect(report.goal?.criteria).toEqual([{ milestone: 1, command: 'echo core > core.ts', description: 'builds' }])
    expect(report.loop).toEqual({ currentMilestone: 2, attempts: 1, lastGreenCommit: 'c'.repeat(40) })
    expect(report.file).toBeUndefined()
  })

  it('reads one requested sibling file as text', async () => {
    const tool = await spawnedFixture('sibling-b')
    await writeFile(join(tool, 'hello.txt'), 'hello from the sibling')
    const report = await inspectSibling(workspace, 'sibling-b', { path: 'hello.txt' })
    expect(report.file).toEqual({ path: 'hello.txt', content: 'hello from the sibling' })
  })

  it('refuses to read outside the sibling root or into missing files', async () => {
    await spawnedFixture('sibling-c')
    await expect(inspectSibling(workspace, 'sibling-c', { path: '../escape.txt' })).rejects.toThrow('must be clone-relative')
    await expect(inspectSibling(workspace, 'sibling-c', { path: 'missing.txt' })).rejects.toThrow('no file at')
  })

  it('propagates unreadable sibling files', async () => {
    const tool = await spawnedFixture('sibling-sealed-file')
    await writeFile(join(tool, 'sealed.txt'), 'secret')
    await chmod(join(tool, 'sealed.txt'), 0o000)
    try {
      await expect(inspectSibling(workspace, 'sibling-sealed-file', { path: 'sealed.txt' })).rejects.toThrow()
    } finally {
      await chmod(join(tool, 'sealed.txt'), 0o644)
    }
  })

  it('propagates unreadable sibling directories', async () => {
    const tool = await spawnedFixture('sibling-sealed-dir')
    await mkdir(join(tool, 'sealed-dir'), { recursive: true })
    await chmod(join(tool, 'sealed-dir'), 0o000)
    try {
      await expect(inspectSibling(workspace, 'sibling-sealed-dir', { path: 'sealed-dir/x.txt' })).rejects.toThrow()
    } finally {
      await chmod(join(tool, 'sealed-dir'), 0o755)
    }
  })

  it('refuses binary and oversized sibling files', async () => {
    const tool = await spawnedFixture('sibling-d')
    await writeFile(join(tool, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02]))
    await expect(inspectSibling(workspace, 'sibling-d', { path: 'blob.bin' })).rejects.toThrow('binary')
    await writeFile(join(tool, 'big.txt'), 'x'.repeat(FILE_MAX_BYTES + 1))
    await expect(inspectSibling(workspace, 'sibling-d', { path: 'big.txt' })).rejects.toThrow('exceeds')
  })

  it('keeps the spawn facts when the goal or the loop state is unusable', async () => {
    const tool = await toolFixture('sibling-e')
    await mkdir(join(tool, MUTATION_HOME_NAME), { recursive: true })
    await writeFile(join(tool, SPAWN_RECORD_NAME), '{}\n')
    await writeFile(join(tool, GOAL_FILE_NAME), 'no machine-readable sections\n')
    await writeFile(join(tool, MUTATION_HOME_NAME, 'loop-state.json'), '{"attempts": 2}\n')
    const report = await inspectSibling(workspace, 'sibling-e')
    expect(report.spawned).toBe(true)
    expect(report.goal).toBeUndefined()
    expect(report.loop).toBeUndefined()
    await writeFile(join(tool, MUTATION_HOME_NAME, 'loop-state.json'), `${JSON.stringify({ version: 1, currentMilestone: 3, lastGreenCommit: 'd'.repeat(40) })}\n`)
    const withoutAttempts = await inspectSibling(workspace, 'sibling-e')
    expect(withoutAttempts.loop).toEqual({ currentMilestone: 3, attempts: 0, lastGreenCommit: 'd'.repeat(40) })
  })
})

describe('message file persistence', () => {
  it('stores each message as readable JSON with a matching filename', async () => {
    const tool = await toolFixture('files')
    const sent = await sendMotherMessage(tool, 'persisted', undefined)
    const raw = await readFile(join(tool, RELAY_DIR_NAME, 'inbox', `00000${String(sent.seq)}.json`), 'utf8')
    const parsed = JSON.parse(raw) as RelayMessage
    expect(parsed.text).toBe('persisted')
    expect(parsed.from).toBe('mother')
  })
})
