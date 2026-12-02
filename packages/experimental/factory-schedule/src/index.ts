/**
 * Model-facing factory scheduler plugin: on a configured interval it drops a
 * scheduled mutation tick into every in-progress clone's relay inbox — an
 * ordinary mother-to-clone message the clone's loop consumes like any other
 * steering — and tells the model the cadence exists. Off by default: the
 * scheduler runs only when the human sets an interval.
 * @module @artifork/experimental-factory-schedule
 */

import { join } from 'node:path'
import type { Context } from '@artifork/cordis'
import z from '@artifork/schemastery'
import type {} from '@artifork/system-prompt'
import { startScheduler, type SchedulerHandle } from './scheduler.ts'

export { tickMessage, tickTargets, type TickTarget } from './tick.ts'
export { sweep, startScheduler, type SchedulerHandle, type SchedulerOptions, type TickSender } from './scheduler.ts'

export const name = 'factory-schedule'
export const inject = ['systemPrompt'] as const

/** Deployment policy for the scheduled mutation ticks. */
export interface Config {
  /** The factory checkout whose apps directory the scheduler sweeps; defaults to the process working directory. */
  repositoryPath?: string
  /** Directory whose subdirectories are spawned tools; relative to repositoryPath. */
  appsDir?: string
  /** Minutes between scheduled mutation ticks; 0 (the default) disables the scheduler. */
  intervalMinutes?: number
}

/** Schemastery configuration for the factory scheduler. */
export const Config: z<Config> = z.object({
  repositoryPath: z.string(),
  appsDir: z.string(),
  intervalMinutes: z.natural().default(0),
})

interface ResolvedConfig {
  readonly repositoryPath: string
  readonly appsDir: string
  readonly intervalMinutes: number
}

/** Validate defaults even when a caller invokes apply() without Loader normalization. */
export function resolveConfig(config: Config): ResolvedConfig {
  const repositoryPath = config.repositoryPath?.trim() ?? process.cwd()
  if (repositoryPath.length === 0) throw new Error('factory-schedule repositoryPath must not be empty')
  const appsDir = config.appsDir?.trim() ?? 'apps'
  if (appsDir.length === 0) throw new Error('factory-schedule appsDir must not be empty')
  return { repositoryPath, appsDir: join(repositoryPath, appsDir), intervalMinutes: config.intervalMinutes ?? 0 }
}

/** Start the interval scheduler (when configured) and point the model at the cadence. */
export function apply(ctx: Context, config: Config): () => void {
  const resolved = resolveConfig(config)
  ctx.systemPrompt.section({
    name: 'factory:schedule',
    order: ctx.systemPrompt.getSectionOrder('TOOL_SPAWN') + 1,
    text: 'The factory scheduler may run with a configured interval: on every tick it writes an ordinary scheduled mutation tick message into each in-progress tool\'s relay inbox, so the tools keep mutating without a human awake. When a tool\'s inbox carries such a tick, treat it as the standing cadence: read any pending steering and continue the mutation rounds.',
  })
  let handle: SchedulerHandle | undefined
  if (resolved.intervalMinutes > 0) {
    handle = startScheduler({ appsDir: resolved.appsDir, intervalMs: resolved.intervalMinutes * 60_000 })
  }
  return () => {
    handle?.stop()
    handle = undefined
  }
}
