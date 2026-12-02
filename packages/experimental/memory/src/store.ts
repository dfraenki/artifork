/**
 * The profile-backed memory store: every operation opens the `memory`
 * domain fresh under the profile lock, reads or writes, and closes, so
 * concurrent harness processes share one consistent store. Without a
 * profile (no `profileContext.dir` or no `storageDomain` service) every
 * operation degrades to an explicit answer instead of throwing.
 *
 * @module @artifork/memory/store
 */

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Context } from '@artifork/cordis'
import { withFileLock } from '@artifork/atomic-write'
import type { KvTable } from '@artifork/storage-domain'
import type {} from '@artifork/app-boot'
import type { NoteRecord } from './domain.ts'
import { memoryDomainSpec } from './domain.ts'
import { recallNotes } from './recall.ts'

/** Default cap for list and search answers. */
export const DEFAULT_LIMIT = 20

/** Hard cap so one call can never flood the model's context. */
export const MAX_LIMIT = 200

/** What a memory operation answered. */
export type MemoryOutcome<T> = { ok: true; value: T } | { ok: false; reason: string }

/**
 * Profile-backed note storage. One instance per plugin apply; methods are
 * internally serialized by the file lock, so concurrent tool calls are safe.
 */
export class MemoryStore {
  private readonly directory: string | undefined

  /**
   * @param ctx - provider context with the optional profile and domain
   * storage services.
   */
  constructor(private readonly ctx: Context) {
    this.directory = ctx.get('profileContext')?.dir
  }

  /** Whether this composition can persist notes across restarts. */
  get persistent(): boolean {
    return this.directory !== undefined && this.ctx.get('storageDomain') !== undefined
  }

  /** Why the store cannot persist, for the tools' explicit degraded answer. */
  get unavailableReason(): string {
    if (this.directory === undefined) {
      return 'Memory persistence requires a profile (no profileContext.dir is set in this composition), so notes cannot be stored.'
    }
    return 'Memory persistence requires the storageDomain service, which is not mounted in this composition, so notes cannot be stored.'
  }

  /**
   * Save one note.
   * @param text - the note's free text.
   * @param tags - optional topic tags.
   * @param sessionId - originating session id, when known.
   * @param now - write time (epoch ms).
   * @returns the new note's id, or the degraded reason.
   */
  save(text: string, tags: readonly string[], sessionId: string | undefined, now: number): Promise<MemoryOutcome<string>> {
    return this.operate(async notes => {
      const id = `note-${randomUUID()}`
      const record: NoteRecord = { text, tags: [...tags], time: now }
      if (sessionId !== undefined) record.session = sessionId
      await notes.put(id, record)
      return { ok: true as const, value: id }
    })
  }

  /**
   * Keyword-overlap search over every stored note.
   * @param query - raw query text.
   * @param limit - maximum hits.
   * @returns matching notes with their ids, best first, or the degraded reason.
   */
  search(query: string, limit: number): Promise<MemoryOutcome<Array<{ id: string; note: NoteRecord }>>> {
    return this.operate(table => {
      const notes = [...table.entries()].map(([id, note]) => ({ id, note }))
      return Promise.resolve({ ok: true as const, value: recallNotes(query, notes, limit) })
    })
  }

  /**
   * The most recent notes.
   * @param limit - maximum notes.
   * @returns notes with their ids, newest first, or the degraded reason.
   */
  list(limit: number): Promise<MemoryOutcome<Array<{ id: string; note: NoteRecord }>>> {
    return this.operate(table => {
      const notes = [...table.entries()]
        .map(([id, note]) => ({ id, note }))
        .sort((a, b) => b.note.time - a.note.time)
        .slice(0, limit)
      return Promise.resolve({ ok: true as const, value: notes })
    })
  }

  /**
   * Delete one note by id.
   * @param id - the note's id.
   * @returns whether the note existed, or the degraded reason.
   */
  forget(id: string): Promise<MemoryOutcome<boolean>> {
    return this.operate(table => table.delete(id).then(existed => ({ ok: true as const, value: existed })))
  }

  private async operate<T>(operation: (notes: KvTable<string, NoteRecord>) => Promise<MemoryOutcome<T>>): Promise<MemoryOutcome<T>> {
    const storage = this.ctx.get('storageDomain')
    if (this.directory === undefined || storage === undefined) {
      return { ok: false, reason: this.unavailableReason }
    }
    return withFileLock(join(this.directory, 'memory-notes'), async () => {
      const domain = await storage.open(memoryDomainSpec)
      try {
        return await operation(domain.table('notes'))
      } finally {
        await domain.close()
      }
    }).catch(error => ({ ok: false as const, reason: `Memory storage failed: ${error instanceof Error ? error.message : String(error)}` }))
  }
}
