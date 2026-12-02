/**
 * The memory domain declaration: one `per-record` table of notes, each its
 * own disposable document, so one bad record can never block the whole
 * store. Zod validates every record at the durable boundary.
 *
 * @module @artifork/memory/domain
 */

import { defineDomain, domainTable } from '@artifork/storage-domain'
import { z } from 'zod'

/** One durable note: free text, optional tags, write time, originating session. */
export interface MemoryNote {
  readonly text: string
  readonly tags: readonly string[]
  readonly time: number
  readonly session?: string | undefined
}

const noteSchema = z.object({
  text: z.string().min(1),
  tags: z.array(z.string().min(1)).max(32),
  time: z.number().int().nonnegative(),
  session: z.string().min(1).optional(),
}).strict()

/** The validated record shape stored in the `notes` table. */
export type NoteRecord = z.infer<typeof noteSchema>


/**
 * The domain spec: name `memory`, version 1, one per-record `notes` table.
 * Older formats do not exist yet, so no compatible versions are listed.
 */
export const memoryDomainSpec = defineDomain({
  name: 'memory',
  version: 1,
  layout: 'per-record',
  tables: {
    notes: domainTable(noteSchema),
  },
})
