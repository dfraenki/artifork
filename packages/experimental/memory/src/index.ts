/**
 * Cross-session model-facing memory: four `memory_*` tools over a
 * profile-scoped `memory` domain of per-record notes, with deterministic
 * keyword-overlap recall. Without a profile or the domain storage service
 * every tool answers explicitly instead of throwing.
 *
 * @module @artifork/memory
 */

import type { Context } from '@artifork/cordis'
import { defineTool } from '@artifork/tools'
import { MemoryStore, DEFAULT_LIMIT, MAX_LIMIT } from './store.ts'
import { renderForget, renderList, renderSaved, renderSearch } from './report.ts'
import type { NoteRecord } from './domain.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'memory'

/** Capability services required by the memory consumer. */
export const inject = ['tools', 'systemPrompt']

const TEXT_OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

const PROMPT_TEXT =
  'Cross-session memory is available through the memory_save, memory_search, memory_list, and '
  + 'memory_forget tools: memory_save records a durable fact worth carrying beyond this conversation '
  + '(user preferences, project decisions, environment quirks) with short topic tags; memory_search '
  + 'recalls notes by keyword overlap before acting on anything that earlier conversations may have '
  + 'settled; memory_list shows the most recent notes; memory_forget removes one note by id. Notes '
  + 'persist across sessions for this profile, so prefer saving the durable fact over repeating it.'

/** Clamp a caller-supplied limit into the accepted range. */
function clampLimit(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) return DEFAULT_LIMIT
  return Math.min(value, MAX_LIMIT)
}

/** Register the memory tools and their shared model guidance. */
export function apply(ctx: Context): void {
  const store = new MemoryStore(ctx)
  ctx.systemPrompt.section({
    name: 'tool:memory',
    order: ctx.systemPrompt.getSectionOrder('TOOL_MEMORY'),
    text: PROMPT_TEXT,
  })
  ctx.tools.register(defineTool({
    name: 'memory_save',
    description: 'Save one durable cross-session memory note (fact, preference, decision, or environment quirk) for this profile.',
    parameters: {
      text: { type: 'string', required: true, description: 'The note text, self-contained and durable.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Optional short topic tags to weight recall.' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => false,
    execute: async (args: { text: string; tags?: string[] }, exec) => {
      const agent = exec.agent
      const sessionId = agent === undefined ? undefined : agent.session.id
      const time = Date.now()
      const outcome = await store.save(args.text, args.tags ?? [], sessionId, time)
      if (!outcome.ok) return outcome.reason
      const note: NoteRecord = { text: args.text, tags: args.tags ?? [], time }
      if (sessionId !== undefined) note.session = sessionId
      return renderSaved(outcome.value, note)
    },
  }))
  ctx.tools.register(defineTool({
    name: 'memory_search',
    description: 'Search stored cross-session memory notes by keyword overlap; best matches first.',
    parameters: {
      query: { type: 'string', required: true, description: 'Free-text query over note text and tags.' },
      limit: { type: 'integer', description: 'Maximum notes to return (default 20, hard cap 200).' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (args: { query: string; limit?: number }) => {
      const outcome = await store.search(args.query, clampLimit(args.limit))
      if (!outcome.ok) return outcome.reason
      return renderSearch(args.query, outcome.value)
    },
  }))
  ctx.tools.register(defineTool({
    name: 'memory_list',
    description: 'List the most recent stored cross-session memory notes for this profile.',
    parameters: {
      limit: { type: 'integer', description: 'Maximum notes to return (default 20, hard cap 200).' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (args: { limit?: number }) => {
      const outcome = await store.list(clampLimit(args.limit))
      if (!outcome.ok) return outcome.reason
      return renderList(outcome.value)
    },
  }))
  ctx.tools.register(defineTool({
    name: 'memory_forget',
    description: 'Delete one stored cross-session memory note by its id.',
    parameters: {
      id: { type: 'string', required: true, description: 'The note id to delete, as reported by memory_save, memory_search, or memory_list.' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => false,
    execute: async (args: { id: string }) => {
      const outcome = await store.forget(args.id)
      if (!outcome.ok) return outcome.reason
      return renderForget(args.id, outcome.value)
    },
  }))
}
