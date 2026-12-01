import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MUTATION_HOME_NAME } from '@artifork/experimental-factory'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { TOOL_SESSION_NAME, ensureToolSession, readToolSession } from '../src/sessions.ts'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-projects-sessions-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

function cloneFixture(name: string): string {
  return join(workspace, name)
}

function fakeSessions(): { create: ReturnType<typeof vi.fn>; rename: ReturnType<typeof vi.fn> } {
  return {
    create: vi.fn(async () => ({ sessionId: 'sess-1' })),
    rename: vi.fn(async () => undefined),
  }
}

describe('readToolSession', () => {
  it('returns null when no mapping exists and parses an existing one', async () => {
    const clone = cloneFixture('read-none')
    await mkdir(join(clone, MUTATION_HOME_NAME), { recursive: true })
    expect(await readToolSession(clone)).toBeNull()
    const record = { sessionId: 'sess-9', createdAt: '2026-01-01T00:00:00.000Z' }
    await writeFile(join(clone, MUTATION_HOME_NAME, TOOL_SESSION_NAME), `${JSON.stringify(record)}\n`)
    expect(await readToolSession(clone)).toEqual(record)
  })
})

describe('readToolSession errors', () => {
  it('fails loud on a mapping that cannot be read at all', async () => {
    const clone = join(workspace, 'read-sealed')
    await mkdir(join(clone, MUTATION_HOME_NAME), { recursive: true })
    const path = join(clone, MUTATION_HOME_NAME, TOOL_SESSION_NAME)
    await writeFile(path, '{}\n')
    await chmod(path, 0o000)
    try {
      await expect(readToolSession(clone)).rejects.toThrow()
    } finally {
      await chmod(path, 0o644)
    }
  })
})

describe('ensureToolSession', () => {
  it('returns the recorded session without touching the controller', async () => {
    const clone = cloneFixture('reuse')
    await mkdir(join(clone, MUTATION_HOME_NAME), { recursive: true })
    const record = { sessionId: 'sess-kept', createdAt: '2026-01-01T00:00:00.000Z' }
    await writeFile(join(clone, MUTATION_HOME_NAME, TOOL_SESSION_NAME), `${JSON.stringify(record)}\n`)
    const sessions = fakeSessions()
    expect(await ensureToolSession({ clonePath: clone, name: 'widget', cwd: '/srv', sessions })).toEqual(record)
    expect(sessions.create).not.toHaveBeenCalled()
  })

  it('yields undefined when the composition has no session controller', async () => {
    const clone = cloneFixture('no-controller')
    await mkdir(join(clone, MUTATION_HOME_NAME), { recursive: true })
    expect(await ensureToolSession({ clonePath: clone, name: 'widget', cwd: '/srv' })).toBeUndefined()
    expect(await readToolSession(clone)).toBeNull()
  })

  it('creates, titles, and records the session once; a titling failure still records it', async () => {
    for (const renameFails of [false, true]) {
      const clone = cloneFixture(`create-${String(renameFails)}`)
      await mkdir(join(clone, MUTATION_HOME_NAME), { recursive: true })
      const sessions = fakeSessions()
      if (renameFails) sessions.rename.mockRejectedValueOnce(new Error('rename refused'))
      const record = await ensureToolSession({ clonePath: clone, name: 'widget', cwd: '/srv', sessions })
      expect(record).toMatchObject({ sessionId: 'sess-1' })
      expect(sessions.create).toHaveBeenCalledExactlyOnceWith({ cwd: '/srv' })
      expect(sessions.rename).toHaveBeenCalledExactlyOnceWith({ sessionId: 'sess-1', title: 'Tool: widget' })
      const stored = JSON.parse(await readFile(join(clone, MUTATION_HOME_NAME, TOOL_SESSION_NAME), 'utf8')) as { sessionId: string }
      expect(stored.sessionId).toBe('sess-1')
      expect(await ensureToolSession({ clonePath: clone, name: 'widget', cwd: '/srv', sessions })).toEqual(record)
      expect(sessions.create).toHaveBeenCalledExactlyOnceWith({ cwd: '/srv' })
    }
  })
})
