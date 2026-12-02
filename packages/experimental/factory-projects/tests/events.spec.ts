import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, MUTATION_HOME_NAME, PAUSE_FLAG_NAME, SPAWN_RECORD_NAME, sendMotherMessage } from '@artifork/experimental-factory'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createToolEventStream, swallowWatcherError, type ToolSnapshot } from '../src/events.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n- M2: Tests\n- M3: Ship\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-projects-events-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

/** Create a spawned-tool fixture with the goal committed as the spawn baseline. */
async function toolFixture(name: string): Promise<string> {
  const app = join(workspace, name)
  await mkdir(join(app, MUTATION_HOME_NAME), { recursive: true })
  const record = {
    version: 1,
    sourceCommit: 'a'.repeat(40),
    createdAt: '2026-01-01T00:00:00.000Z',
    goalSha256: 'b'.repeat(64),
    homePath: '.mutation-home',
    port: 34567,
  }
  await writeFile(join(app, SPAWN_RECORD_NAME), `${JSON.stringify(record, null, 2)}\n`)
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Spawn mutation baseline'])
  return app
}

interface SseEvent {
  readonly event: string
  readonly data?: string
}

interface StreamHandle {
  readonly reader: ReadableStreamDefaultReader<Uint8Array>
  readonly buffer: { text: string }
  readonly abort: () => void
}

function openStream(clonePath: string, options?: { keepaliveMs?: number; debounceMs?: number }): StreamHandle {
  const controller = new AbortController()
  const reader = createToolEventStream(clonePath, controller.signal, options).getReader()
  return { reader, buffer: { text: '' }, abort: () => controller.abort() }
}

async function nextEvent(handle: StreamHandle): Promise<SseEvent> {
  for (;;) {
    const boundary = handle.buffer.text.indexOf('\n\n')
    if (boundary !== -1) {
      const block = handle.buffer.text.slice(0, boundary)
      handle.buffer.text = handle.buffer.text.slice(boundary + 2)
      const eventMatch = /^event: (.+)$/m.exec(block)
      const dataMatch = /^data: (.+)$/m.exec(block)
      return { event: eventMatch === null ? 'ping' : eventMatch[1]!, data: dataMatch?.[1] }
    }
    const { value, done } = await handle.reader.read()
    if (done) throw new Error('stream ended before the next event')
    handle.buffer.text += new TextDecoder().decode(value)
  }
}

async function nextSnapshot(handle: StreamHandle): Promise<ToolSnapshot> {
  for (;;) {
    const event = await nextEvent(handle)
    if (event.event !== 'snapshot') continue
    expect(event.data).toBeDefined()
    return JSON.parse(event.data!) as ToolSnapshot
  }
}

async function expectNoSnapshot(handle: StreamHandle, ms: number): Promise<void> {
  const deadline = Date.now() + ms
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return
    const outcome = await Promise.race([
      nextEvent(handle),
      new Promise<'quiet'>(resolve => setTimeout(() => resolve('quiet'), remaining)),
    ])
    if (outcome === 'quiet') return
    expect(outcome.event).not.toBe('snapshot')
  }
}

describe('createToolEventStream', () => {
  it('swallows watcher errors without throwing', () => {
    expect(() => swallowWatcherError()).not.toThrow()
  })
  it('pushes an initial snapshot with the mission model and empty mailboxes', async () => {
    const clone = await toolFixture('initial')
    const handle = openStream(clone, { keepaliveMs: 5000 })
    try {
      const snapshot = await nextSnapshot(handle)
      expect(snapshot.mission.milestones.map(milestone => milestone.id)).toEqual([1, 2, 3])
      expect(snapshot.mission.milestones[0]?.status).toBe('current')
      expect(snapshot.mission.paused).toBe(false)
      expect(snapshot.inbox).toEqual([])
      expect(snapshot.outbox).toEqual([])
    } finally {
      handle.abort()
    }
  })

  it('pushes a fresh snapshot when relay traffic lands', async () => {
    const clone = await toolFixture('traffic')
    const handle = openStream(clone, { keepaliveMs: 5000, debounceMs: 20 })
    try {
      await nextSnapshot(handle)
      const sent = await sendMotherMessage(clone, 'hello clone')
      const snapshot = await nextSnapshot(handle)
      expect(snapshot.inbox).toHaveLength(1)
      expect(snapshot.inbox[0]?.seq).toBe(sent.seq)
      expect(snapshot.inbox[0]?.text).toBe('hello clone')
    } finally {
      handle.abort()
    }
  })

  it('coalesces rapid changes into one debounced snapshot', async () => {
    const clone = await toolFixture('coalesce')
    const handle = openStream(clone, { keepaliveMs: 5000, debounceMs: 1000 })
    try {
      await nextSnapshot(handle)
      await sendMotherMessage(clone, 'first')
      await sendMotherMessage(clone, 'second')
      const snapshot = await nextSnapshot(handle)
      expect(snapshot.inbox).toHaveLength(2)
      await expectNoSnapshot(handle, 400)
    } finally {
      handle.abort()
    }
  })

  it('closes cleanly on abort and survives later file changes', async () => {
    const clone = await toolFixture('abort')
    const handle = openStream(clone, { keepaliveMs: 5000, debounceMs: 20 })
    handle.abort()
    expect(await handle.reader.read()).toMatchObject({ done: true })
    await sendMotherMessage(clone, 'after close')
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(await handle.reader.read()).toMatchObject({ done: true })
  })

  it('degrades to keepalive snapshots when nothing can be watched', async () => {
    const clone = await toolFixture('bare')
    await rm(join(clone, MUTATION_HOME_NAME), { recursive: true, force: true })
    const handle = openStream(clone, { keepaliveMs: 30 })
    try {
      await nextSnapshot(handle)
      const second = await nextSnapshot(handle)
      expect(second.mission.paused).toBe(false)
      expect(second.inbox).toEqual([])
    } finally {
      handle.abort()
    }
  })

  it('stays open and swallows snapshot derivation failures', async () => {
    const clone = await toolFixture('broken-git')
    await rm(join(clone, '.git'), { recursive: true, force: true })
    const handle = openStream(clone, { keepaliveMs: 30 })
    await expectNoSnapshot(handle, 150)
    handle.abort()
    expect(await handle.reader.read()).toMatchObject({ done: true })
  })

  it('attaches the coach watcher late and streams pause flips', async () => {
    const clone = await toolFixture('late-coaches')
    const handle = openStream(clone, { keepaliveMs: 30, debounceMs: 20 })
    try {
      await nextSnapshot(handle)
      await mkdir(join(clone, '.coaches'), { recursive: true })
      await writeFile(join(clone, PAUSE_FLAG_NAME), 'human check\n')
      await new Promise(resolve => setTimeout(resolve, 100))
      await writeFile(join(clone, PAUSE_FLAG_NAME), 'human recheck\n')
      const snapshot = await nextSnapshot(handle)
      expect(snapshot.mission.paused).toBe(true)
      expect(snapshot.mission.pauseReason).toBe('human recheck')
    } finally {
      handle.abort()
    }
  })
})
