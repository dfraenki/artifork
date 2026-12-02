/**
 * Model-facing `context_cost` tool: one report of the caller session's
 * context-window occupancy, retained-surface breakdown, and whole-session
 * provider usage, read from whatever token-meter projections this
 * composition registers.
 *
 * @module @artifork/tool-context-cost
 */

import type { Context } from '@artifork/cordis'
import { defineTool } from '@artifork/tools'
import { z as zod } from 'zod'
import { renderContextCost } from './report.ts'
import type { ContextCostReadings } from './report.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'tool-context-cost'

/** Capability services required by the model-facing consumer. */
export const inject = ['tools', 'systemPrompt', 'sessionProjections']

const usageSchema = zod.object({
  uncachedInputTokens: zod.number().int().nonnegative().optional(),
  outputTokens: zod.number().int().nonnegative().optional(),
  cacheReadTokens: zod.number().int().nonnegative().optional(),
  cacheWriteTokens: zod.number().int().nonnegative().optional(),
}).strict()

const pressureSchema = zod.object({
  pressureTokens: zod.number().int().nonnegative().optional(),
  projectedTokens: zod.number().int().nonnegative().optional(),
  contextWindow: zod.number().int().positive().optional(),
}).strict()

const breakdownSchema = zod.object({
  systemTokens: zod.number().int().nonnegative().optional(),
  toolsTokens: zod.number().int().nonnegative().optional(),
  messageTokens: zod.number().int().nonnegative().optional(),
}).strict()

const TEXT_OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

const PROMPT_TEXT =
  'Call context_cost when you suspect the conversation has grown long enough to hurt your own '
  + 'performance, before asking for work that needs a large working set, and after compaction, '
  + 'to see what occupancy remains. Treat the occupancy share as a budget: keep responses and '
  + 'tool outputs lean as it approaches the context window.'

/** Read one meter view from a snapshot's runtime values; absent when the shape does not match. */
function readingOf<T>(values: Record<string, unknown>, key: string, schema: zod.ZodType<T>): T | undefined {
  const value = values[key]
  if (value === undefined) return undefined
  const parsed = schema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

/** Register the `context_cost` tool and its shared model guidance. */
export function apply(ctx: Context): void {
  ctx.systemPrompt.section({
    name: 'tool:context-cost',
    order: ctx.systemPrompt.getSectionOrder('TOOL_CONTEXT_COST'),
    text: PROMPT_TEXT,
  })
  ctx.tools.register(defineTool({
    name: 'context_cost',
    description: 'Report this session’s context-window occupancy, retained-surface breakdown, and whole-session provider token usage.',
    parameters: {},
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (_args, exec) => {
      const agent = exec.agent
      if (agent === undefined) {
        return 'No agent is attached to this call, so there is no session to report context cost for.'
      }
      const session = agent.session
      const snapshot = ctx.sessionProjections.snapshot(session)
      const values = snapshot.values as Record<string, unknown>
      const usage = readingOf(values, 'tokenUsage', usageSchema)
      const pressure = readingOf(values, 'contextPressure', pressureSchema)
      const breakdown = readingOf(values, 'contextBreakdown', breakdownSchema)
      const readings: ContextCostReadings = { usage, pressure, breakdown }
      return renderContextCost(session.id, snapshot.asOfSeq, readings)
    },
  }))
}
