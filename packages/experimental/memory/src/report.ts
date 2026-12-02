/**
 * Pure rendering of memory tool answers: deterministic text for saved,
 * searched, listed, and forgotten notes, free of cordis, tools, and
 * storage imports.
 *
 * @module @artifork/memory/report
 */

import type { NoteRecord } from './domain.ts'

/** One recalled or listed note with its stable id. */
export interface NoteHit {
  readonly id: string
  readonly note: NoteRecord
}

/** Render one note line: id, time, tags, then text. */
export function renderNoteLine(id: string, note: NoteRecord): string {
  const tags = note.tags.length > 0 ? ` [${note.tags.join(', ')}]` : ''
  return `- ${id} (${new Date(note.time).toISOString()})${tags}: ${note.text}`
}

/** Render a save confirmation. */
export function renderSaved(id: string, note: NoteRecord): string {
  return `Saved memory ${id}: ${note.text}`
}

/** Render a search answer, naming an empty result explicitly. */
export function renderSearch(query: string, hits: readonly NoteHit[]): string {
  if (hits.length === 0) return `No memory notes match "${query}".`
  return `Memory notes matching "${query}" (best first):\n${hits.map(hit => renderNoteLine(hit.id, hit.note)).join('\n')}`
}

/** Render a list answer, naming an empty store explicitly. */
export function renderList(hits: readonly NoteHit[]): string {
  if (hits.length === 0) return 'No memory notes are stored yet for this profile.'
  return `Most recent memory notes:\n${hits.map(hit => renderNoteLine(hit.id, hit.note)).join('\n')}`
}

/** Render a forget answer; a missing id is an explicit result, not an error. */
export function renderForget(id: string, existed: boolean): string {
  return existed ? `Forgot memory ${id}.` : `No memory note with id ${id} exists.`
}
