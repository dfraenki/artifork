/**
 * The scheduled mutation tick: derive which spawned tools are actively
 * mutating right now, and compose the ordinary mother-to-clone relay message
 * the scheduler drops into their inboxes on every tick. Pure derivation over
 * the catalog scan; no state of its own.
 * @module @artifork/experimental-factory-schedule/tick
 */

import { scanApps, type CatalogEntry } from '@artifork/experimental-factory-catalog'

/** One actively mutating tool the scheduler wakes with a tick. */
export interface TickTarget {
  /** The tool's spawned directory name. */
  readonly name: string
  /** Absolute path of the tool's clone checkout; the tick's relay destination. */
  readonly appPath: string
  /** Milestone the loop sits on. */
  readonly milestone: number
  /** Total milestones the goal defines. */
  readonly milestonesTotal: number
}

/** Derive the tick's targets: every tool the catalog reports as in-progress. */
export async function tickTargets(appsDir: string, signal?: AbortSignal): Promise<readonly TickTarget[]> {
  const report = await scanApps(appsDir, signal)
  return report.entries
    .filter((entry: CatalogEntry) => entry.status === 'in-progress')
    .map((entry: CatalogEntry) => ({
      name: entry.name,
      appPath: entry.appPath,
      milestone: entry.milestone,
      milestonesTotal: entry.milestonesTotal,
    }))
}

/** Compose the scheduled tick: an ordinary mother-to-clone steering message. */
export function tickMessage(target: TickTarget): string {
  return [
    `SCHEDULED MUTATION TICK for ${target.name}: the factory's scheduler woke you on its interval.`,
    `You are on M${String(target.milestone)}/${String(target.milestonesTotal)}.`,
    'Read any pending mother steering first, then continue your mutation: run the next checkpoint rounds (mutation_run) toward the current milestone.',
    'Nothing is wrong — this is the scheduled cadence, not an alert.',
  ].join(' ')
}
