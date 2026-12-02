/**
 * Pure keyword-overlap recall over notes: tokenize a query into lowercase
 * words, score each note by matched words weighted by tag hits, and rank.
 * No embeddings, no LLM call — recall is deterministic and free.
 *
 * @module @artifork/memory/recall
 */

import type { NoteRecord } from './domain.ts'

/** Matched a note's tags; worth more than a body hit. */
const TAG_WEIGHT = 3
/** Matched a note's body. */
const TEXT_WEIGHT = 1

/**
 * Tokenize free text into lowercase words of two or more characters.
 * @param input - raw query or note text.
 * @returns the distinct tokens, in first-appearance order.
 */
export function tokenize(input: string): string[] {
  return [...new Set(
    input.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(word => word.length >= 2),
  )]
}

/**
 * Score one note against the query tokens: matched body words plus
 * triple-weighted matched tags. Zero means no overlap.
 * @param tokens - the lowercased query tokens.
 * @param note - the candidate note.
 * @returns the note's overlap score.
 */
export function scoreOf(tokens: readonly string[], note: NoteRecord): number {
  const lowerText = note.text.toLowerCase()
  const tags = note.tags.map(tag => tag.toLowerCase())
  let score = 0
  for (const token of tokens) {
    if (tags.some(tag => tag.includes(token))) score += TAG_WEIGHT
    if (lowerText.includes(token)) score += TEXT_WEIGHT
  }
  return score
}

/**
 * Rank notes by query overlap and keep the strongest hits.
 * @param query - the raw user query.
 * @param notes - all stored notes with their stable ids.
 * @param limit - maximum hits to return.
 * @returns matching entries, best first; ties break by recency.
 */
export function recallNotes(
  query: string,
  notes: ReadonlyArray<{ id: string; note: NoteRecord }>,
  limit: number,
): Array<{ id: string; note: NoteRecord }> {
  const tokens = tokenize(query)
  if (tokens.length === 0) return []
  return notes
    .map(entry => ({ entry, score: scoreOf(tokens, entry.note) }))
    .filter(ranked => ranked.score > 0)
    .sort((a, b) => b.score - a.score || b.entry.note.time - a.entry.note.time)
    .slice(0, limit)
    .map(ranked => ranked.entry)
}
